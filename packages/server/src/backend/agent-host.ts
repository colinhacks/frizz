// The server's side of the agent host (agent-host-daemon.ts): find the one running for this build of Frizz,
// or start it, and ask it to run a thread's agent. claude-broker-host.ts and acp-host.ts both start their
// sessions through here; everything after that goes over the session's own socket and record.
import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveDetachedDaemonEntry } from "../detached-daemons.ts"
import { frizzRoots } from "../frizz-paths.ts"
import type { AcpAgentConfig } from "./acp-daemon.ts"
import type { ClaudeBrokerConfig } from "./claude-agent-broker.ts"
import { privateIpcPath } from "./ipc-path.ts"
import { LOGIN_PROBE_MS, MACOS_SERVICE_PROBE, probeLoginSession } from "./login-session.ts"
import { daemonEnvironment } from "./worker-env.ts"

export interface AgentHostConfig {
  socketPath: string
  logPath: string
  /** How long an empty host stays. Absent ⇒ LINGER_MS. */
  lingerMs?: number
  /** What the host runs to learn whether its login session is gone. Absent ⇒ macOS's own on a Mac, none elsewhere. */
  loginProbe?: readonly string[]
}

export type HostedSessionStart =
  | { kind: "claude"; config: ClaudeBrokerConfig & { recordPath: string; generation: string } }
  | { kind: "acp"; config: AcpAgentConfig }
/** `by`: when the asker stops waiting. A host that only gets to it later refuses: the thread may be running
 *  somewhere else by then, and two sessions never write one transcript. */
export type AgentHostStart = {
  t: "start"
  by: number
  /** The asker's own login session works, so a host without one is to leave the thread to a new host. */
  loggedIn?: boolean
} & HostedSessionStart

export interface AgentHostOptions {
  /** Override the host's entry file (tests). Defaults to the bundled/sibling agent-host-daemon. */
  entry?: string
  timeoutMs?: number
  /** Override what each side runs to learn whether its login session is gone (tests). */
  loginProbe?: { server: readonly string[]; host: readonly string[] }
}

// WHICH HOST SERVES WHICH FRIZZ. The host's socket is named by everything that decides what code it runs and
// where it keeps things, so a Frizz only ever meets a host that is its own:
//  - the entry file, by path and content, so an update starts a new host and the old one empties;
//  - the Node that runs it, and the few variables the host itself reads. It keeps the ones it was started with;
//  - Frizz's own directories, so a sandboxed Frizz never puts a thread in the real one's host;
//  - in a source checkout, this server process: the entry there is one file of many, and an edit to any of
//    them has to reach the next thread after a restart, as it always has.
const HOST_ENVIRONMENT = ["NODE_OPTIONS", "FRIZZ_LAZY_MCP_OFF", "FRIZZ_PLUGIN_SYNC_OFF"]
const serverRun = randomUUID()
const entryKeys = new Map<string, string>()
// How many hosts started from an entry have stopped answering. This server's next
// threads go to a host beside the silent one, whose own threads stay where they are: without it one stuck
// process would refuse every thread on the machine until somebody found it and killed it.
const silent = new Map<string, number>()

/**
 * What the host is started with: what it needs to run and to find its files, and nothing else of the server's. It
 * outlives that server and serves the ones after it, so a key or a proxy it had kept would be one the person has
 * since changed. Each thread's agent gets the environment its own start brought, whole (claude-agent-broker.ts).
 */
const HOST_NEEDS = /^(?:PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TEMP|TMP|TZ|LANG|LC_\w+|XDG_\w+|NODE_OPTIONS|FRIZZ_\w+|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PATHEXT|USERNAME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES.*|COMMONPROGRAMFILES.*)$/iu
const hostEnvironment = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(daemonEnvironment()).filter(([key]) => HOST_NEEDS.test(key)))

function entryKey(entry: string): string {
  if (entry.endsWith(".ts")) return `${entry}\0${serverRun}`
  const { mtimeMs, size } = statSync(entry)
  const version = `${entry}\0${mtimeMs}\0${size}`
  let key = entryKeys.get(version)
  if (!key) entryKeys.set(version, key = createHash("sha256").update(entry).update("\0").update(readFileSync(entry)).digest("hex"))
  return key
}

export function agentHostSocketPath(entry: string): string {
  const roots = frizzRoots()
  const identity = [entryKey(entry), process.execPath, roots.data, roots.cache, ...HOST_ENVIRONMENT.map((name) => process.env[name] ?? ""), String(silent.get(entry) ?? 0)]
  return privateIpcPath(`frizz-agents-${createHash("sha256").update(identity.join("\0")).digest("hex").slice(0, 16)}`)
}

/** The host answered, and the answer was that this session could not start. */
class SessionStartError extends Error {}
/** The host took the request and never answered. */
class SilentHostError extends SessionStartError {}
/** The host is cut off from the login session and has let go of its socket. */
class CutOffHostError extends SessionStartError {}
/** Nothing is listening on the host's socket. */
const isAbsent = (error: unknown): boolean => ["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException).code ?? "")

/** One request to the host at `socketPath`. Rejects with the connection's own error when nothing is there. */
function ask(socketPath: string, line: string, timeoutMs: number): Promise<object> {
  return new Promise((resolve, reject) => {
    const sock = connect(socketPath)
    let buffer = ""
    let settled = false
    const settle = (outcome: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      sock.destroy()
      outcome()
    }
    // One more look at the socket first: a server whose own event loop stood still finds this timer due before
    // it has read an answer that is already there.
    const timer = setTimeout(() => setImmediate(() => settle(() => reject(new SilentHostError("the agent host did not answer in time")))), timeoutMs)
    sock.setEncoding("utf8")
    sock.once("connect", () => { sock.write(line) })
    sock.on("data", (chunk: string) => {
      buffer += chunk
      const end = buffer.indexOf("\n")
      if (end < 0) return
      settle(() => {
        const answer = JSON.parse(buffer.slice(0, end)) as { t: string; record?: object; error?: string }
        if (answer.t === "started" && answer.record) resolve(answer.record)
        else if (answer.t === "cut-off") reject(new CutOffHostError("the agent host lost its login session"))
        else reject(new SessionStartError(answer.error ?? "the agent host refused the session"))
      })
    })
    sock.once("error", (error) => settle(() => reject(error)))
    sock.once("close", () => settle(() => reject(new SessionStartError("the agent host exited before the session became ready"))))
  })
}

/** Is a host listening there? */
function listening(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect(socketPath)
    sock.once("connect", () => { sock.destroy(); resolve(true) })
    sock.once("error", () => resolve(false))
  })
}

/** Start the host and wait until it listens. Shared by every session that finds none (`launching`). */
async function launch(entry: string, socketPath: string, timeoutMs: number, loginProbe?: readonly string[]): Promise<void> {
  // A source checkout's host serves this server process alone (entryKey), so an empty one is soon of no use to
  // anybody, and its log belongs with nobody's data: a test run starts one for every file.
  const source = entry.endsWith(".ts")
  const dir = source ? join(tmpdir(), "frizz-agent-host") : join(frizzRoots().data, "agent-host")
  mkdirSync(dir, { recursive: true })
  const config: AgentHostConfig = { socketPath, logPath: join(dir, "host.log"), ...(source ? { lingerMs: 5_000 } : {}), ...(loginProbe ? { loginProbe } : {}) }
  const child = spawn(process.execPath, [entry], {
    // Never a project's folder: it outlives any one project, and a folder something runs in cannot be
    // unmounted, nor on Windows renamed or deleted.
    cwd: dir,
    env: { ...hostEnvironment(), FRIZZ_AGENT_HOST: JSON.stringify(config) },
    detached: true,
    stdio: "ignore",
    // A detached process owns no console on Windows; keep it from ever being handed a visible one.
    windowsHide: true,
  })
  child.unref()
  let gone: string | undefined
  child.once("error", (error) => { gone = error.message })
  child.once("exit", (code, signal) => { gone = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}` })
  const deadline = Date.now() + timeoutMs
  for (;;) {
    // Asked before `gone` is read: a host that lost the path to another one exits, and the other one serves.
    if (await listening(socketPath)) break
    if (gone) throw new Error(`the agent host exited before it became ready (${gone})`)
    if (Date.now() > deadline) throw new Error("the agent host did not become ready")
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  // The child lives as long as the host does, and its listeners would hold what they close over.
  child.removeAllListeners()
}

const launching = new Map<string, Promise<void>>()

/**
 * Run a session in the agent host, starting the host if there is none. Resolves with the session's record
 * once it is on disk and its socket is listening.
 */
export async function startHostedSession(session: HostedSessionStart, options: AgentHostOptions = {}): Promise<object> {
  const entry = realpathSync(options.entry ?? resolveDetachedDaemonEntry(import.meta.url, "agent-host-daemon"))
  const timeoutMs = options.timeoutMs ?? 30_000
  // A Mac's question alone: nowhere else does a process that outlives its login session lose anything by it.
  const serverProbe = options.loginProbe?.server ?? (process.platform === "darwin" ? MACOS_SERVICE_PROBE : undefined)
  // A server that is cut off itself can only start hosts that are too, so it takes the one it has.
  let loggedIn = serverProbe !== undefined && await probeLoginSession(LOGIN_PROBE_MS, serverProbe) === true
  // Asked again when nothing is there: a host exits when it is empty, and one can go between the two.
  for (let attempt = 0; ; attempt++) {
    const socketPath = agentHostSocketPath(entry)
    try {
      const request: AgentHostStart = { t: "start", by: Date.now() + timeoutMs, loggedIn, ...session }
      return await ask(socketPath, `${JSON.stringify(request)}\n`, timeoutMs)
    } catch (error) {
      if (error instanceof SilentHostError && socketPath === agentHostSocketPath(entry)) silent.set(entry, (silent.get(entry) ?? 0) + 1)
      if (attempt === 3) throw error
      // Its socket is gone by now. Asked again first: another thread may have a new host there already. Whatever
      // is there next was started from this login session, so it is not asked about its own.
      if (error instanceof CutOffHostError) { loggedIn = false; continue }
      if (!isAbsent(error)) throw error
    }
    let launched = launching.get(socketPath)
    if (!launched) {
      launched = launch(entry, socketPath, timeoutMs, options.loginProbe?.host).finally(() => launching.delete(socketPath))
      launching.set(socketPath, launched)
    }
    await launched
  }
}

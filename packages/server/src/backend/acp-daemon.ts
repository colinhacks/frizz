// The relay in front of one ACP thread's agent. It owns the agent child (`opencode acp`,
// `gemini --acp`, …) and serves its JSON-RPC over a local socket, so the agent OUTLIVES the disposable
// frizz runtime that spawned it — which is what lets an in-flight ACP turn, and every sub-agent the
// agent runs inside its own process, survive a Frizz restart or crash. It buys an ACP thread the same
// immunity a Codex thread gets from the app-server daemon (codex-app-server-daemon.ts) and a Claude
// thread from its session broker (claude-agent-broker.ts), beside which it runs in the agent host
// (agent-host-daemon.ts), the one detached process that holds every thread's session.
//
// NOTHING HERE MAY SPEAK FOR THE PROCESS IT RUNS IN, because other threads' sessions run in it too: no
// `process.exit`, no signal handler, and no `process.pid` where "this session" is meant. Until 2026-12-22
// each thread's relay was a process of its own, and comments below still call it "the daemon".
//
// Before this existed the agent was an ordinary stdio child of the runtime: every restart closed its
// stdin and the agent exited with it (the protocol's own teardown), taking the running turn and its
// sub-agents along — the one documented gap between ACP and the other two transports until 2026-09-24.
//
// What the daemon does on the wire, so a RESTARTED bridge can carry on as if nothing happened:
//   - client REQUEST ids are rewritten into the daemon's own id space, so a new client that restarts
//     its counter at 1 can never collide with an id the dead client left in flight; responses are
//     mapped back onto whichever client id currently owns them;
//   - the first `initialize` passes through and its response is CACHED — a reattaching client sends
//     its own `initialize` and is answered from the cache, because ACP initializes a connection once;
//   - the ACP session id is remembered from `session/new`'s result (or the params of `session/load`
//     and `session/resume`) and reported in the hello, so the reattaching client adopts the session
//     instead of opening another;
//   - every request still OUTSTANDING (above all a `session/prompt` — the turn) is listed in the hello
//     with its daemon id, and the client re-owns it with an `adopt` control frame naming its new id;
//   - while nobody is attached (the restart window) every child→client line is QUEUED, so the turn's
//     `session/update` stream, its final response and any `session/request_permission` the agent
//     raised meanwhile are replayed, in order, the moment the next runtime attaches.
//
// Started by forkDaemon() in acp-host.ts, through the agent host. Its only interface is the socket and the
// on-disk record file.
import { spawn } from "node:child_process"
import { createServer, type Socket } from "node:net"
import { readFileSync, unlinkSync } from "node:fs"
import { StringDecoder } from "node:string_decoder"
import { createRelay } from "./daemon-relay.ts"
import type { HostedSession, SessionHost } from "./agent-host-daemon.ts"
import { socketPathOwnership } from "./socket-ownership.ts"
import { exactProcessStart } from "./daemon-identity.ts"
import { writeDaemonRecord } from "./daemon-record.ts"

export interface AcpAgentConfig {
  threadSlug: string
  sessionId: string
  socketPath: string
  recordPath: string
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  generation: string
  /** Test seam only; production leaves this undefined and gets REACHABILITY_CHECK_MS. */
  reachabilityCheckMs?: number
  /** Test seam only; production leaves this undefined and gets IDLE_EXIT_MS. */
  idleExitMs?: number
}

// Same caps and reasoning as the codex daemon: a detached client must not make the daemon grow without
// bound, but dropping traffic silently would lose exactly the frames this daemon exists to preserve.
const MAX_QUEUED_LINES = 20_000
const MAX_QUEUED_BYTES = 64 * 1024 * 1024
const MAX_LINE_BYTES = 8 * 1024 * 1024
// A daemon whose frizz never comes back must not live forever. Reattach happens within seconds of a
// real restart, so anything still unattached after this is genuinely abandoned.
const IDLE_EXIT_MS = 6 * 60 * 60 * 1000
const REACHABILITY_CHECK_MS = 30_000
const REACHABILITY_STRIKES = 2
/** How long an agent asked to end is given before it is killed. */
const AGENT_EXIT_MS = 5_000

/** Split a byte stream into complete JSONL lines. Over-long lines are dropped, never truncated into
 *  a half-message that would desync the peer's parser. */
function lineReader(onLine: (line: string) => void, onOverflow: () => void): (chunk: Buffer | string) => void {
  const decoder = new StringDecoder("utf8")
  let buffer = ""
  let overflowed = false
  return (chunk) => {
    buffer += decoder.write(typeof chunk === "string" ? Buffer.from(chunk) : chunk)
    for (;;) {
      const index = buffer.indexOf("\n")
      if (index < 0) break
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (overflowed) { overflowed = false; continue }
      if (Buffer.byteLength(line) > MAX_LINE_BYTES) { onOverflow(); continue }
      const trimmed = line.trim()
      if (trimmed) onLine(trimmed)
    }
    if (Buffer.byteLength(buffer) > MAX_LINE_BYTES) {
      buffer = ""
      if (!overflowed) onOverflow()
      overflowed = true
    }
  }
}

export function runAcpAgent(config: AcpAgentConfig, host: SessionHost): HostedSession {
  if (!config.socketPath || !config.recordPath || !config.command || !config.generation || !config.sessionId) {
    throw new Error("acp agent config is incomplete")
  }
  const child = spawn(config.command, config.args, {
    cwd: config.cwd,
    env: config.env,
    stdio: ["pipe", "pipe", "pipe"],
    // The agent host is forked `detached`, which on Windows is DETACHED_PROCESS: it owns NO console, and a
    // console-subsystem agent started without CREATE_NO_WINDOW would get a fresh visible one.
    windowsHide: true,
  }) as ReturnType<typeof spawn> & { stdin: NodeJS.WritableStream; stdout: NodeJS.ReadableStream; stderr: NodeJS.ReadableStream }

  // The runtime attached to this daemon, and what the agent says while none is (daemon-relay.ts).
  const relay = createRelay({ maxLines: MAX_QUEUED_LINES, maxBytes: MAX_QUEUED_BYTES, evict: "newest", budget: host.backlog, onDetach: () => armIdleExit() })
  let idleTimer: NodeJS.Timeout | null = null
  let over = false
  // Whether the socket PATH still leads to the socket this session bound (socket-ownership.ts). Each run of a
  // session binds a path of its own (acpDaemonSocketPath), so nothing replaces the file, but a $TMPDIR
  // cleaner may delete it. "Ours" until listen.
  let socketPathIsOurs: () => boolean = () => true
  let reachability: NodeJS.Timeout | undefined
  let markReady!: (record: object) => void
  let failReady!: (error: Error) => void
  const ready = new Promise<object>((resolve, reject) => { markReady = resolve; failReady = reject })
  ready.catch(() => { /* the host reports it */ })
  let markEnded!: () => void
  const ended = new Promise<void>((resolve) => { markEnded = resolve })

  /** The generation the record file currently names, or null when there is no readable record. */
  const recordOwner = (): string | null => {
    try {
      const value = JSON.parse(readFileSync(config.recordPath, "utf8")) as { generation?: unknown }
      return typeof value.generation === "string" ? value.generation : null
    } catch {
      return null
    }
  }

  // The record's path is DERIVED from (stateDir, sessionId), so a successor owns the very same file. Only ever
  // remove what is still ours. The socket's path is this run's own, and closing the server unlinks it.
  const cleanup = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    clearInterval(reachability)
    if (recordOwner() === config.generation) { try { unlinkSync(config.recordPath) } catch {} }
    try { server.close() } catch {}
    try { relay.attached()?.destroy() } catch {}
    relay.close()
  }

  // Why this daemon — and the agent + every turn inside it — is about to end. The bridge only ever SEES
  // a socket close; the breadcrumb, keyed by generation, is the only record of the real cause.
  const writeExitBreadcrumb = (reason: string, detail?: string): void => {
    try {
      writeDaemonRecord(`${config.recordPath}.exit`, JSON.stringify({
        threadSlug: config.threadSlug,
        sessionId: config.sessionId,
        generation: config.generation,
        daemonPid: child.pid ?? null,
        childPid: child.pid ?? null,
        reason,
        // The message and stack of a crash (see `crash`). `reason` stays a short word a reader can match.
        ...(detail ? { detail } : {}),
        at: new Date().toISOString(),
      }))
    } catch {}
  }
  /** End the session: say why, let go of everything, and see its agent out. */
  const die = (reason: string, detail?: string): Promise<void> => {
    if (over) return ended
    over = true
    writeExitBreadcrumb(reason, detail)
    cleanup()
    failReady(new Error(`the agent ended before it became ready (${reason}${detail ? `: ${detail}` : ""})`))
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) markEnded()
    else {
      child.once("exit", () => markEnded())
      try { child.kill("SIGTERM") } catch {}
      setTimeout(() => { try { child.kill("SIGKILL") } catch {} }, AGENT_EXIT_MS).unref()
    }
    return ended
  }

  const armIdleExit = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    if (over) return
    idleTimer = setTimeout(() => { void die("idle-timeout") }, config.idleExitMs ?? IDLE_EXIT_MS)
    idleTimer.unref?.()
  }

  // ---- self-collection (see codex-app-server-daemon.ts for the full reasoning) ------------------
  // Discoverable only through the record file AND the socket path it names; a daemon whose record
  // vanished or names a successor, or whose socket file is gone, can never be attached to again.
  // Gated on being UNATTACHED, so the restart window — record and socket untouched — is invisible to
  // it, and two strikes so one unlucky stat cannot end a turn.
  let unreachableStrikes = 0
  const checkReachable = (): void => {
    if (relay.attached()) { unreachableStrikes = 0; return }
    const recorded = recordOwner() === config.generation
    if (recorded && socketPathIsOurs()) { unreachableStrikes = 0; return }
    if (++unreachableStrikes < REACHABILITY_STRIKES) return
    void die(recorded ? "self-collected-socket-lost" : "self-collected-record-reassigned")
  }

  // ---- child -> client ----------------------------------------------------------------------------
  const toClient = (line: string): void => { relay.send(line) }
  const control = (payload: Record<string, unknown>): string => JSON.stringify({ frizz: 1, ...payload })

  // ---- id bookkeeping -----------------------------------------------------------------------------
  // daemon id -> the client id that currently owns the request (rewritten by `adopt` after a restart),
  // plus the method so the hello can tell a reattaching client what is still in flight.
  const pendingFromClient = new Map<number, { clientId: string | number; method: string; params?: unknown }>()
  let nextDaemonId = 1_000_000 // start well clear of any client's id space
  let initializeResult: unknown = null
  let initializeDaemonId: number | null = null
  let acpSessionId: string | null = null

  const toChild = (message: unknown): void => {
    try { child.stdin.write(`${JSON.stringify(message)}\n`) } catch {}
  }

  const readChildLine = (line: string): void => {
    let message: Record<string, unknown>
    try { message = JSON.parse(line) as Record<string, unknown> } catch { toClient(line); return }
    // A RESPONSE to a client request: map it back onto the id the client actually used, and remember
    // what the handshake and the session opener answered.
    if (message.id !== undefined && message.method === undefined && typeof message.id === "number") {
      const owner = pendingFromClient.get(message.id)
      if (owner !== undefined) {
        pendingFromClient.delete(message.id)
        if (message.id === initializeDaemonId && message.error === undefined) initializeResult = message.result ?? null
        if (owner.method === "session/new" && message.error === undefined) {
          const result = message.result as { sessionId?: unknown } | undefined
          if (typeof result?.sessionId === "string") acpSessionId = result.sessionId
        }
        if ((owner.method === "session/load" || owner.method === "session/resume") && message.error === undefined) {
          const params = owner.params as { sessionId?: unknown } | undefined
          if (typeof params?.sessionId === "string") acpSessionId = params.sessionId
        }
        toClient(JSON.stringify({ ...message, id: owner.clientId }))
        return
      }
    }
    // A request from the agent (session/request_permission): remembered until a client answers it, so a
    // client that died holding the card can be replaced by one that gets the request again (below).
    if (message.id !== undefined && message.method !== undefined) pendingFromChild.set(String(message.id), line)
    toClient(line)
  }

  // Agent-initiated requests nobody has answered yet, by the agent's own id. A permission request
  // delivered to a client that then died (a restart with a card open) would otherwise wait forever:
  // the daemon only replays what it QUEUED while detached, and this one was delivered. On attach, any
  // entry that is not already in the queue is sent again, so the new runtime raises the card afresh.
  // The queue itself says which: a flag set beside it went stale the moment a line could queue with a
  // client still set (one that is no longer `writable`), and sent that request twice.
  const pendingFromChild = new Map<string, string>()

  // ---- client -> child ----------------------------------------------------------------------------
  const readClientLine = (line: string): void => {
    let message: Record<string, unknown>
    try { message = JSON.parse(line) as Record<string, unknown> } catch { return }
    if (message.frizz === 1) {
      // `adopt`: a reattached client takes ownership of a request the dead client left in flight.
      const adopt = message.adopt as { daemonId?: unknown; clientId?: unknown } | undefined
      if (adopt && typeof adopt.daemonId === "number" && (typeof adopt.clientId === "number" || typeof adopt.clientId === "string")) {
        const owner = pendingFromClient.get(adopt.daemonId)
        if (owner) owner.clientId = adopt.clientId
      }
      return
    }
    if (message.method === "initialize" && initializeResult !== null) {
      // The agent is already initialized; answer the reattaching client from the cache.
      if (message.id !== undefined) toClient(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: initializeResult }))
      return
    }
    if (message.id !== undefined && message.method !== undefined) {
      const daemonId = nextDaemonId++
      pendingFromClient.set(daemonId, { clientId: message.id as string | number, method: String(message.method), params: message.params })
      if (message.method === "initialize" && initializeDaemonId === null) initializeDaemonId = daemonId
      toChild({ ...message, id: daemonId })
      return
    }
    // A RESPONSE to an agent-initiated request (a permission answer), or a notification
    // (session/cancel): ids here are the agent's own and pass through untouched.
    if (message.id !== undefined && message.method === undefined) pendingFromChild.delete(String(message.id))
    toChild(message)
  }

  const writeRecord = (): object => {
    const processStart = exactProcessStart(child.pid!)
    const record = {
      threadSlug: config.threadSlug,
      sessionId: config.sessionId,
      generation: config.generation,
      // The process that IS this thread: its agent. Ending it ends this session and no other. The process
      // this runs in is shared, and named only so its death can be seen (BrokerRecord says the same).
      daemonPid: child.pid!,
      hostPid: host.hostPid,
      ...(processStart ? { processStart } : {}),
      childPid: child.pid,
      // How the agent was launched. A setting that is a launch flag (Antigravity's bypass) is read from
      // here by a runtime that reattaches, since the thread's own setting may have moved on since.
      args: config.args,
      socketPath: config.socketPath,
      createdAt: new Date().toISOString(),
    }
    writeDaemonRecord(config.recordPath, JSON.stringify(record))
    return record
  }

  const server = createServer(host.guard((sock: Socket) => {
    // One client at a time: a new frizz generation supersedes the old one's socket outright.
    const superseded = relay.attached()
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
    sock.setNoDelay(true)
    // The hello, then everything the agent said while nobody was listening, in order, before live
    // traffic; then any agent request an earlier client took delivery of and never answered.
    relay.attach(sock, [control({
      hello: 1,
      generation: config.generation,
      childPid: child.pid,
      droppedWhileDetached: relay.dropped(),
      initialize: initializeResult,
      acpSessionId,
      outstanding: [...pendingFromClient].map(([daemonId, owner]) => ({ daemonId, method: owner.method })),
    })], (flushed) => [...pendingFromChild.values()].filter((line) => !flushed.includes(line)))
    try { superseded?.destroy() } catch {}
    sock.on("data", host.guard(lineReader((line) => {
      if (!sock.destroyed) readClientLine(line)
    }, () => sock.destroy())))
  }))

  const startListening = (): void => {
    server.on("error", (error) => { void die("socket-listen-error", error.message) })
    server.listen(config.socketPath, () => {
      // No process: the spawn failed, and its `error` event is about to say so.
      if (over || child.pid === undefined) return
      socketPathIsOurs = socketPathOwnership(config.socketPath)
      const record = writeRecord()
      armIdleExit()
      reachability = setInterval(checkReachable, config.reachabilityCheckMs ?? REACHABILITY_CHECK_MS)
      reachability.unref?.()
      markReady(record)
    })
  }

  child.stdout.on("data", lineReader(readChildLine, () => {
    // Losing a frame must not look like a lossless stream: detach without killing the agent, and let
    // the next hello report the drop.
    relay.detach(1)?.destroy()
  }))
  // stderr is the agent's only debugging channel. Forward it to an attached client as a control frame
  // (the client's adapter presents it as the process's stderr); while detached it is discarded.
  child.stderr.on("data", (chunk: Buffer | string) => {
    for (const line of String(chunk).split("\n")) {
      if (line.trim()) relay.sendIfAttached(control({ stderr: line.slice(0, 2_000) }))
    }
  })
  child.on("exit", (code, signal) => { void die(signal ? `agent-killed-${signal}` : `agent-exited-code-${code ?? "null"}`) })
  // Also what a failed `kill` reports, on an agent that did start.
  child.on("error", (error) => { if (child.pid === undefined) void die("agent-spawn-error", error.message) })
  // A pipe to an agent that is gone: the exit is what reports it, and an unhandled one of these would be an
  // error of the whole process.
  for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe.on("error", () => {})

  // Unlike the codex daemon there is no handshake of the daemon's own: the ACP `initialize` carries the
  // bridge's client capabilities, so the first client sends it and the daemon caches the answer.
  startListening()

  return {
    ready,
    ended,
    end: die,
    abandon(reason, detail) {
      if (over) return
      over = true
      writeExitBreadcrumb(reason, detail)
      if (recordOwner() === config.generation) { try { unlinkSync(config.recordPath) } catch {} }
      try { child.kill("SIGTERM") } catch {}
    },
  }
}

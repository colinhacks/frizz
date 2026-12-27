import { spawn, type ChildProcess } from "node:child_process"
import { resolveCodexExecutable } from "./codex-executable.ts"
// The SAME handshake identity the dispatch path uses, so the app-server sees one consistent client.
import { CLIENT_INFO, CLIENT_CAPABILITIES } from "./codex-app-server.ts"

// ONE SHORT-LIVED `codex app-server`, for a read that belongs to no thread: the quota chip's
// `account/rateLimits/read` (codex-quota.ts) and the picker's `model/list` (codex-models-live.ts). Spawn,
// initialize → initialized, the caller's requests, SIGKILL — ~0.7-0.9s measured end to end for the quota
// read. Deliberately a fresh process rather than the project's dispatch daemon: that daemon is per-project
// and only exists while threads run, whereas both readers are asked whether or not anything is dispatched.
//
// DELIBERATELY BARE — no codexAppServerArgv here. These are short-lived reads, not workers: mounting
// frizz's MCP server would make every read fork a frizz-MCP process for tools nothing in this path can
// call, and drag in whatever servers the operator's own codex config mounts alongside it.

export type CodexAppServerRequest = (method: string, params: object) => Promise<unknown>

export interface CodexAppServerOnceOptions {
  codexHome: string
  codexBin: string
  timeoutMs: number
}

/** Hand `use` a request function on a fresh, initialized app-server, and kill it once `use` settles.
 *  Resolves `use`'s value, or undefined on a missing binary, a spawn failure, an early exit, an error
 *  reply, or the deadline (which bounds the whole exchange). Never rejects. */
export function withCodexAppServer<T>(
  { codexHome, codexBin, timeoutMs }: CodexAppServerOnceOptions,
  use: (request: CodexAppServerRequest) => Promise<T | undefined>,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      // Resolved inside the try: on Windows a bare `codex` never reaches an npm-installed CLI (see
      // codex-executable.ts), and the quota read came back unavailable for an installed Codex whenever
      // the runtime pin had fallen back to PATH (Windows audit 2026-09-11, finding 8). A miss throws,
      // which lands in the catch below exactly as a spawn failure always has.
      const codex = resolveCodexExecutable(codexBin)
      child = spawn(codex.file, [...codex.args, "app-server"], {
        stdio: ["pipe", "pipe", "ignore"],
        env: { ...process.env, CODEX_HOME: codexHome },
        // No console window for codex.exe (Windows audit 2026-09-11, finding 4).
        windowsHide: true,
      })
    } catch {
      resolve(undefined)
      return
    }

    const pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>()
    let nextId = 1
    let settled = false
    const finish = (value: T | undefined) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const waiter of pending.values()) waiter.reject(new Error("the app-server closed"))
      pending.clear()
      try {
        child.kill("SIGKILL")
      } catch {
        /* already gone */
      }
      resolve(value)
    }
    const timer = setTimeout(() => finish(undefined), timeoutMs)

    const send = (msg: object) => {
      try {
        child.stdin?.write(JSON.stringify(msg) + "\n")
      } catch {
        finish(undefined)
      }
    }
    const request: CodexAppServerRequest = (method, params) => new Promise((res, rej) => {
      if (settled) {
        rej(new Error("the app-server closed"))
        return
      }
      const id = nextId++
      pending.set(id, { resolve: res, reject: rej })
      send({ jsonrpc: "2.0", id, method, params })
    })

    child.on("error", () => finish(undefined))
    child.on("exit", () => finish(undefined))
    // A write into a child that has stopped reading fails on the STREAM, a tick after `write` returned:
    // the `try` in `send` never sees the EPIPE, and an 'error' nobody listens for is an uncaught
    // exception, which exits the server (2026-10-11, a disposable stack taken down mid-run).
    child.stdin?.on("error", () => finish(undefined))

    // Line-framed JSON-RPC on stdout. Notifications are ignored; only replies to our own ids matter.
    let buf = ""
    child.stdout?.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8")
      // A stuck/garbage stream must not grow without bound.
      if (buf.length > 4 * 1024 * 1024) buf = buf.slice(-64 * 1024)
      let nl: number
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        if (!line.trim()) continue
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(line) as Record<string, unknown>
        } catch {
          continue
        }
        const waiter = typeof msg.id === "number" ? pending.get(msg.id) : undefined
        if (!waiter) continue
        pending.delete(msg.id as number)
        if (msg.error !== undefined) waiter.reject(new Error(`app-server error: ${JSON.stringify(msg.error)}`))
        else waiter.resolve(msg.result)
      }
    })

    request("initialize", { clientInfo: CLIENT_INFO, capabilities: CLIENT_CAPABILITIES })
      .then(() => {
        // The app-server requires the `initialized` notification before it will serve anything else.
        send({ jsonrpc: "2.0", method: "initialized" })
        return use(request)
      })
      .then((value) => finish(value), () => finish(undefined))
  })
}

import { execFile } from "node:child_process"

// This reads a local launchd service, not DNS configuration or an Internet endpoint. Offline/VPN
// changes must not invalidate a listener. Run it THROUGH Codex: a newly restarted Frizz can be healthy
// while the detached app-server still has the previous login session's dead bootstrap context.
export const MACOS_SERVICE_PROBE = ["/bin/launchctl", "print", "system/com.apple.configd"]
// Both bounds are patience, not a health threshold. launchctl answers in milliseconds, and a dead login
// session fails it just as fast (exit 141), so a slow answer means a busy Mac. At 3s and 4s this check
// refused seven sends on one overloaded machine by 2026-12-18, and no launchctl result was behind any.
export const MACOS_SERVICE_PROBE_TIMEOUT_MS = 25_000
export const MACOS_SERVICE_PROBE_REPLY_MS = 30_000
// What Codex's command/exec reports for a command it killed at its own timeoutMs.
const EXEC_TIMED_OUT = 124

export interface ExecutionHealthConnection {
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>
}

export function probeHostMacOSServices(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(MACOS_SERVICE_PROBE[0]!, MACOS_SERVICE_PROBE.slice(1), {
      timeout: MACOS_SERVICE_PROBE_TIMEOUT_MS,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024,
    }, (error) => resolve(!error))
  })
}

/** Codex never said whether its login session works. `message` is what the operator reads beside the
 *  unsent words; `detail` names the process for the log. */
export class CodexUnresponsiveError extends Error {
  readonly detail: string
  constructor(reason: string, scope: string) {
    super("Codex isn't responding, so nothing was sent. Your Mac may be overloaded. Try again in a minute.")
    this.name = "CodexUnresponsiveError"
    this.detail = `Codex's macOS service probe got no answer (${reason}; ${scope}). No new work was sent.`
  }
}

export class CodexExecutionHealth {
  private readonly checking = new WeakMap<ExecutionHealthConnection, Promise<void>>()

  constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly hostProbe: () => Promise<boolean> = probeHostMacOSServices,
  ) {}

  check(connection: ExecutionHealthConnection, scope: string): Promise<void> {
    if (this.platform !== "darwin") return Promise.resolve()
    const pending = this.checking.get(connection)
    if (pending) return pending
    // Share concurrent probes, but never cache success across admissions: the login session can
    // disappear without the transport disconnecting. Failure never kills or replaces the backend.
    const check = this.probe(connection, scope)
    this.checking.set(connection, check)
    void check.finally(() => this.checking.delete(connection)).catch(() => undefined)
    return check
  }

  private async probe(connection: ExecutionHealthConnection, scope: string): Promise<void> {
    const request = () => connection.request("command/exec", {
      command: MACOS_SERVICE_PROBE,
      cwd: "/",
      timeoutMs: MACOS_SERVICE_PROBE_TIMEOUT_MS,
      sandboxPolicy: { type: "dangerFullAccess" },
    }, MACOS_SERVICE_PROBE_REPLY_MS)
    // An RPC error is an answer, so it is worth asking once more. Silence is not: a second request only
    // queues behind the first and throws away the reply that was on its way. Either way this retries the
    // read alone, inside the shared check, never a turn or a steer.
    const code = (error: unknown) => (error as { code?: unknown } | null)?.code
    let raw: unknown
    try {
      raw = await request().catch((error: unknown) => {
        if (typeof code(error) !== "number") throw error
        return request()
      })
    } catch (error) {
      // A provider error message can include request data. Only report the numeric RPC code.
      throw new CodexUnresponsiveError(typeof code(error) === "number" ? `RPC error ${code(error)}` : "no reply", scope)
    }
    const result = raw as { exitCode?: unknown; stdout?: unknown } | null
    if (result?.exitCode === 0 && typeof result.stdout === "string" && result.stdout.includes("system/com.apple.configd = {")) return
    if (result?.exitCode === EXEC_TIMED_OUT) throw new CodexUnresponsiveError("launchctl timed out", scope)
    const detail = typeof result?.exitCode === "number" ? `launchctl exited ${result.exitCode}` : "invalid probe response"
    const hostHealthy = await this.hostProbe().catch(() => false)
    throw new Error(
      `Codex cannot access macOS system services (${detail}; ${scope}). ` +
      "New conversations and turns are blocked; existing work and conversation history were not changed. " +
      (hostHealthy
        ? "Frizz's host context is healthy, but this backend is not. Stop this project's Codex turns before replacing its shared backend; restarting Frizz alone can reuse it."
        : "Frizz's host context also failed the check. Relaunch Frizz from a fresh terminal after stopping this project's Codex turns; its shared backend must also be replaced."),
    )
  }
}

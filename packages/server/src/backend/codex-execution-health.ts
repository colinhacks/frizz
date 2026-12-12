import { execFile } from "node:child_process"

// This reads a local launchd service, not DNS configuration or an Internet endpoint. Offline/VPN
// changes must not invalidate a listener. Run it THROUGH Codex: a newly restarted Frizz can be healthy
// while the detached app-server still has the previous login session's dead bootstrap context.
export const MACOS_SERVICE_PROBE = ["/bin/launchctl", "print", "system/com.apple.configd"]
export const MACOS_SERVICE_PROBE_TIMEOUT_MS = 3_000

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
    // A lost command/exec reply says nothing about the login session. Retry just this read once,
    // inside the shared check, never a turn or a steer. An actual launchctl failure is definitive.
    const request = () => connection.request("command/exec", {
      command: MACOS_SERVICE_PROBE,
      cwd: "/",
      timeoutMs: MACOS_SERVICE_PROBE_TIMEOUT_MS,
      sandboxPolicy: { type: "dangerFullAccess" },
    }, MACOS_SERVICE_PROBE_TIMEOUT_MS + 1_000)
    let raw: unknown
    try {
      raw = await request().catch(request)
    } catch (error) {
      // A provider error message can include request data. Only report the numeric RPC code.
      const code = (error as { code?: unknown } | null)?.code
      const reason = typeof code === "number" ? `RPC error ${code}` : "no reply"
      throw new Error(`Codex's macOS service probe failed twice (${reason}; ${scope}). No new work was sent. Try again.`)
    }
    const result = raw as { exitCode?: unknown; stdout?: unknown } | null
    if (result?.exitCode === 0 && typeof result.stdout === "string" && result.stdout.includes("system/com.apple.configd = {")) return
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

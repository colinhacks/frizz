import { execFile } from "node:child_process"

// Is this process still in a login session macOS serves? A detached process outlives the session it was started
// in (a logout, a restarted display server), and from then on it and everything it starts has no DNS and no
// keychain, with nothing to say so but the calls that fail. A new process started from the next session is fine.
//
// This reads a local launchd service, not DNS configuration or an Internet endpoint, so being offline or on a
// VPN never reads as a dead session.
export const MACOS_SERVICE_PROBE = ["/bin/launchctl", "print", "system/com.apple.configd"]

/** How long a thread's start waits for the answer. */
export const LOGIN_PROBE_MS = 3_000

/** Runs `probe` here. `undefined` when it gave no verdict (it could not start, or ran past `timeoutMs`), which on
 *  a busy Mac says nothing about the session: launchctl fails a dead one within milliseconds (exit 141). */
export function probeLoginSession(timeoutMs: number, probe: readonly string[] = MACOS_SERVICE_PROBE): Promise<boolean | undefined> {
  return new Promise((resolve) => {
    execFile(probe[0]!, probe.slice(1), { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 64 * 1024 }, (error) => {
      resolve(!error ? true : typeof error.code === "number" ? false : undefined)
    })
  })
}

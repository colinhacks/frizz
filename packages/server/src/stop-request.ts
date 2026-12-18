/**
 * Who runs the board after a stop that `restart` asked for, carried with the request so the launcher being
 * stopped can say so. Its terminal used to print "Frizz stopped" for a restart too, while the board was
 * already coming back under the login service.
 *
 * Optional at every hop. A launcher, server or command from before this field leaves it out, and the stop
 * reads as an ordinary one.
 */
export type RestartRunner = "service" | "terminal"

/** Sent on `/control/stop`, beside the launch token. */
export const RESTART_RUNNER_HEADER = "x-frizz-restart-runner"

export function parseRestartRunner(value: unknown): RestartRunner | undefined {
  return value === "service" || value === "terminal" ? value : undefined
}

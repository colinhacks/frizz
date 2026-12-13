import { homedir } from "node:os"
import { claudeRetentionWarning, claudeTranscriptRetention, claudeUserSettingsFile, type ClaudeRetentionLocations } from "./claude-retention.ts"
import type { LaunchRouteRequest } from "./launch-routing.ts"
import { awayNotices, type AwayCheck } from "./away-check.ts"
import { readoutChecks } from "./away-probes.ts"

/**
 * The lines a launch's readout prints about this machine, answered with the launch route (app.ts).
 *
 * The launcher wrote them itself until 2026-11-23, so one new line cost a `frizz` shell release: 0.13.21
 * was the Claude Code retention warning alone (plans/shell-release-cadence.md). Here a new line ships in
 * a server release. The launcher never imports this module, so what it reads stays out of the shell.
 */
export function launchNotices(
  request: Pick<LaunchRouteRequest, "sandbox">,
  where: Pick<ClaudeRetentionLocations, "home" | "env" | "managedPaths"> = {},
): string[] {
  // A sandbox's home is deleted when it exits, so it has no history worth keeping.
  if (request.sandbox) return []
  // Claude Code deletes an idle session's file after `cleanupPeriodDays`, and with it the thread's whole
  // conversation; Frizz cannot keep it, only say so while there is still time to raise the period. The
  // machine-wide period: one Frizz serves every project, and the sweep deletes every project's files.
  const home = where.home ?? homedir()
  const retention = claudeRetentionWarning(claudeTranscriptRetention({ ...where, home }), claudeUserSettingsFile({ ...where, home }), (path) => tildePath(path, home))
  return retention ? [retention] : []
}

/** How long a launch's readout waits on the machine checks before it prints without them. */
export const AWAY_NOTICES_BUDGET_MS = 2_000

/**
 * What a person can fix before leaving this machine (away-check.ts `notice`): no login service, idle
 * sleep, a Claude sign-in about to lapse. Read only once remote access is set up, since without it
 * nobody reaches this board from away, and never for a sandbox, whose board is gone with its terminal.
 * `frizz status` prints every check; the readout carries only these, and gives up on them rather than
 * hold the launch.
 */
export async function awayLaunchNotices(
  request: Pick<LaunchRouteRequest, "sandbox" | "command">,
  where: { home?: string; port: number; budgetMs?: number; read?: typeof readoutChecks },
): Promise<string[]> {
  if (request.sandbox) return []
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<AwayCheck[]>((resolve) => { timer = setTimeout(() => resolve([]), where.budgetMs ?? AWAY_NOTICES_BUDGET_MS) })
  try {
    const checks = (where.read ?? readoutChecks)({ command: request.command ?? "npx frizz", port: where.port, ...(where.home ? { home: where.home } : {}) })
    return awayNotices(await Promise.race([checks, late]))
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

/** `~/…` for a path under the home folder, as the launcher's readout writes every other path. */
function tildePath(path: string, home: string): string {
  if (!path.startsWith(home)) return path
  const rest = path.slice(home.length)
  return rest === "" ? "~" : /^[\\/]/.test(rest) ? `~${rest}` : path
}

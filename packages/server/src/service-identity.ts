import { join } from "node:path"
import { userInfo } from "node:os"

/**
 * Where `frizz install-service` puts Frizz's login service, and what it names it, on each platform.
 *
 * The shell writes the service (src/service.ts) and the server reads it back for `frizz status`'s
 * machine checks (away-probes.ts), so both import these from here and the two can never name a
 * different file.
 */

/** The launchd label. frizz.sh is the product's own domain. */
export const SERVICE_LABEL = "sh.frizz.board"

/** The systemd user unit. */
export const SYSTEMD_UNIT = "frizz.service"

export function launchAgentPath(home: string): string {
  return join(home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`)
}

export function systemdUnitPath(home: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), "systemd", "user", SYSTEMD_UNIT)
}

/** Task Scheduler's names are one namespace for the whole machine, so each account's task carries its name. */
export function windowsTaskName(account: string): string {
  // The domain too: `PC\\alex` and `DOMAIN\\alex` are two accounts with one user name. Joined by `+`,
  // which a Windows user name cannot contain, so the split is unambiguous whatever the domain holds:
  // `SALES\\WEST-ALEX` and `SALES-WEST\\ALEX` stay two names.
  return `Frizz-${account.replace("\\", "+").replace(/[\\/:*?"<>|]/gu, "_")}`
}

/**
 * What names the task: the SID when whoami gave one, since it is the one reading of the account that
 * cannot change between install and uninstall. The account's NAME can: whoami prints it in the console's
 * code page, and the fallback reads USERDOMAIN, so a name that read differently at uninstall would leave
 * the task registered behind a launcher script already deleted.
 */
export function taskAccount(account: { name: string; userId: string }): string {
  return /^S-1-[\d-]+$/u.test(account.userId) ? account.userId : account.name
}

export type Run = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>

/**
 * The installing account as Windows names it, and its SID for the task's principal. Over OpenSSH on a
 * machine outside a domain, USERDOMAIN holds the workgroup's name rather than the computer's, and
 * schtasks refuses `WORKGROUP\\alex` ("No mapping between account names and security IDs"), so the
 * account comes from `whoami`. The SID is ASCII whatever code page whoami prints in. The environment
 * is the fallback for a machine where whoami cannot run.
 */
export async function windowsAccount(exec: Run, env: NodeJS.ProcessEnv): Promise<{ name: string; userId: string }> {
  const out = await exec("whoami", ["/user", "/fo", "csv", "/nh"]).then((r) => r.stdout, () => "")
  const found = /^"([^"]+)","(S-1-[\d-]+)"\s*$/mu.exec(out)
  if (found) return { name: found[1]!, userId: found[2]! }
  const user = env.USERNAME ?? userInfo().username
  const name = env.USERDOMAIN ? `${env.USERDOMAIN}\\${user}` : user
  return { name, userId: name }
}

/** Where the install records the task's name, so uninstall removes the task it made. */
export function windowsTaskNamePath(stateDir: string): string {
  return join(stateDir, "service", "frizz-task-name.txt")
}

/** The Startup-folder fallback for an account that may not create a scheduled task. */
export function windowsStartupPath(env: NodeJS.ProcessEnv, home: string): string {
  const appData = env.APPDATA ?? join(home, "AppData", "Roaming")
  return join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "Frizz.vbs")
}

import type { AcpAgent } from "@frizz/shared"

// The ACP agents Frizz can run that this machine has not installed. The model menu gives an ACP agent a group
// only once it is on the server's PATH (dispatchProfileGroups), so without this nobody learns that Gemini CLI
// or Copilot CLI would work here until they read the README. The menu names them under one quiet "Other
// agents" row at its foot, each linked to its install page, and drops one the moment its command turns up
// on PATH. Antigravity and OpenCode are not here: the menu always names them in their own place, grayed with
// an install link when missing.

/** The foot row's name on the desktop menu and the phone sheet. Not "Not installed": the two always-named
 *  groups above it already say that beside their names when missing. */
export const OTHER_AGENTS_LABEL = "Other agents"

export interface NotInstalledAgent {
  id: string
  label: string
  /** What Frizz looks for on PATH. */
  command: string
  /** The vendor's install page. */
  homepage: string
}

/** The ACP catalog's missing agents, in its own order, each only with an install page to send someone to: an
 *  operator's own `settings.acpAgents` entry has none, and neither does an agent whose CLI is gone. OpenCode
 *  is left out, since it keeps its own group. */
export function notInstalledAgents(acpAgents: readonly AcpAgent[]): NotInstalledAgent[] {
  return acpAgents.flatMap((agent) => !agent.available && agent.homepage && agent.id !== "opencode"
    ? [{ id: agent.id, label: agent.label, command: agent.command, homepage: agent.homepage }]
    : [])
}

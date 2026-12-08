import { ANTIGRAVITY_COMMAND, ANTIGRAVITY_INSTALL_URL, type AcpAgent } from "@frizz/shared"

// The agents Frizz can run that this machine has not installed. The model menu lists only what is on the
// server's PATH (dispatchProfileGroups), so without this nobody learns that Antigravity, Gemini CLI or
// Copilot CLI would work here until they read the README. The menu names them under one quiet "Not installed"
// row at its foot, each linked to its install page, and drops one the moment its command turns up on PATH.

export interface NotInstalledAgent {
  id: string
  label: string
  /** What Frizz looks for on PATH. */
  command: string
  /** The vendor's install page. */
  homepage: string
}

/** Antigravity first, then the ACP catalog in its own order, each only with an install page to send someone
 *  to: an operator's own `settings.acpAgents` entry has none, and neither does an agent whose CLI is gone.
 *  `antigravityInstalled` is undefined until the server has answered, so Antigravity is never named only to
 *  vanish a moment later. */
export function notInstalledAgents(acpAgents: readonly AcpAgent[], antigravityInstalled: boolean | undefined): NotInstalledAgent[] {
  return [
    ...(antigravityInstalled === false ? [{ id: "antigravity", label: "Antigravity", command: ANTIGRAVITY_COMMAND, homepage: ANTIGRAVITY_INSTALL_URL }] : []),
    ...acpAgents.flatMap((agent) => !agent.available && agent.homepage
      ? [{ id: agent.id, label: agent.label, command: agent.command, homepage: agent.homepage }]
      : []),
  ]
}

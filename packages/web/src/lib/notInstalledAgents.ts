import { ANTIGRAVITY_INSTALL_URL, type AcpAgent } from "@frizz/shared"

// The agents Frizz can run that this machine has not installed. The model menu lists only what is on the
// server's PATH (dispatchProfileGroups), so without this nobody learns that Antigravity, Gemini CLI or
// Copilot CLI would work here until they read the README. The menu names them in one quiet line at its
// foot, each linked to its install page, and drops one the moment its command turns up on PATH.

export interface NotInstalledAgent {
  id: string
  label: string
  /** What Frizz looks for on PATH. */
  command: string
  /** The vendor's install page. Absent on an operator's own `settings.acpAgents` entry. */
  homepage?: string
}

/** Antigravity first, then the ACP catalog in its own order. `antigravityInstalled` is undefined until the
 *  server has answered, so Antigravity is never named only to vanish a moment later. */
export function notInstalledAgents(acpAgents: readonly AcpAgent[], antigravityInstalled: boolean | undefined): NotInstalledAgent[] {
  return [
    ...(antigravityInstalled === false ? [{ id: "antigravity", label: "Antigravity", command: "agy", homepage: ANTIGRAVITY_INSTALL_URL }] : []),
    ...acpAgents.filter((agent) => !agent.available).map((agent) => ({
      id: agent.id,
      label: agent.label,
      command: agent.command,
      ...(agent.homepage ? { homepage: agent.homepage } : {}),
    })),
  ]
}

/** The line's text: "Also supported: Antigravity", "… Antigravity and OpenCode", "… Antigravity, OpenCode and 7 more". */
export function notInstalledSummary(agents: readonly NotInstalledAgent[]): string {
  const [first, second] = agents
  if (!first) return ""
  if (!second) return `Also supported: ${first.label}`
  if (agents.length === 2) return `Also supported: ${first.label} and ${second.label}`
  return `Also supported: ${first.label}, ${second.label} and ${agents.length - 2} more`
}

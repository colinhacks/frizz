import type { McpTarget } from "@frizz/shared"
import { useDispatchProfile } from "../hooks/useDispatchProfile.ts"
import { AGENT_MARKS } from "../lib/iconRhythm.ts"
import { McpPlug } from "./McpPlug.tsx"

// THE AGENT'S MARKS: what answers for the agent a prompt box's model chip has selected, to the right of the chip,
// in every box on a desktop (maintainer 2026-11-06: "the move is just to put the agent-specific icons to the right
// of the chip"). That is the MCP plug, whose servers are the selected agent's.
//
// The usage gauge stood here beside it from 2026-11-06 until 2026-12-09, when it moved to the rail's foot and, where
// the rail does not show, the status row (QuotaBar.tsx): its card reads every provider in use, so it answers for
// the machine rather than for one box's model. With it went the rule that only one of the two could be lit at a
// time, which a strip of one mark has no use for.
//
// A phone has no plug: its model chip shares a tool row with the box's other tools.

export function AgentMarks({ mcp, side }: {
  /** What the plug asks about. Absent until there is something to ask. */
  mcp?: McpTarget
  /** Which way its menu opens: away from whatever the box sits against. */
  side: "top" | "bottom"
}) {
  return (
    <div data-agent-marks="" className={AGENT_MARKS}>
      {mcp && <McpPlug target={mcp} side={side} />}
    </div>
  )
}

/** A new-thread box's marks. There is no thread yet, so they answer for what the model chip has selected. The
 *  plug waits for the profile to load, so it never reads one agent's servers under another's chip. */
export function NewThreadAgentMarks() {
  const { resolved } = useDispatchProfile()
  const mcp: McpTarget | undefined = resolved
    ? { backend: resolved.backend, ...(resolved.backend === "acp" || resolved.backend === "opencode" || resolved.backend === "antigravity" ? { model: resolved.model } : {}) }
    : undefined
  // Down: this box is at the top of its column, with the sidebar's rows or the dialog's own space below it.
  return <AgentMarks mcp={mcp} side="bottom" />
}

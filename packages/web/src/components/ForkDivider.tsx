// The two transcript lines a fork draws (lib/forkDividers.ts): "Forked from «original»" where a fork's
// copied history is folded, and "Forked into «fork»" under the turn of the original it was cut after.
// Each is a clickable divider (WakeDivider's button form) that opens the other thread.
import { GitFork } from "lucide-react"
import { useThreadSnapshot } from "../hooks.ts"
import { useShownTitle } from "../lib/pendingRename.ts"
import type { ForkDividerTarget } from "../lib/forkDividers.ts"
import { openThread } from "../store.ts"
import { WakeDivider } from "./WakeDivider.tsx"

export function ForkDivider({ target, sourceId }: { target: ForkDividerTarget; sourceId?: string }) {
  const other = useThreadSnapshot(target.slug || undefined)
  const title = useShownTitle(other)
  const lead = target.direction === "from" ? "Forked from" : "Forked into"
  // An original that has since been deleted leaves the fold with nowhere to go: the line still says
  // where this thread's history came from, without a link.
  const label = other ? `${lead} «${title}»` : "Forked from a thread that no longer exists"
  const text = <span className="min-w-0 truncate">{label}</span>
  // The clickable form names no single message (WakeDivider), so only the link-less line carries one.
  return other
    ? <WakeDivider icon={GitFork} marker="fork" ariaLabel={`${label}. Open it`} onClick={() => openThread(other.id)}>{text}</WakeDivider>
    : <WakeDivider icon={GitFork} marker="fork" ariaLabel={label} sourceId={sourceId}>{text}</WakeDivider>
}

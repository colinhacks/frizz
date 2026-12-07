// A DIVIDER THAT OPENS ANOTHER THREAD — the one shape for every transcript line that says where a
// thread's work came from or went: "Forked from «original»" and "Forked into «fork»" (ForkDivider), and a
// takeover's "Continued from «old»" and "Continued in «new»" (ContinuationLine, `frizzctl takeover`).
//
// The LEAD STAYS on a narrow row. A divider's lead usually names its kind, which its icon already says,
// so it is the first part to go (WAKE_DIVIDER_WIDE_ONLY); here it is the meaning — which way the work
// went — and the title alone can read as the thread's OWN name, since a takeover moves the title with the
// work. The whole row is the button, and the other thread's title is read live, as the sidebar shows it.
import type { LucideIcon } from "lucide-react"
import { useThreadSnapshot } from "../hooks.ts"
import { useShownTitle } from "../lib/pendingRename.ts"
import { openThread } from "../store.ts"
import { DividerQuotedTitle, WakeDivider } from "./WakeDivider.tsx"

export function ThreadLinkDivider({ icon, marker, lead, slug, fallbackTitle, goneLabel, sourceId, at }: {
  icon: LucideIcon
  marker: string
  lead: string
  slug: string
  /** The title the server read, for a thread this board has not loaded (a Done thread past its first page). */
  fallbackTitle?: string
  /** The line for a thread that is gone, with nothing to open. */
  goneLabel: string
  sourceId?: string
  at?: string
}) {
  const other = useThreadSnapshot(slug || undefined)
  const shown = useShownTitle(other)
  const title = other ? shown : fallbackTitle
  const label = title ? `${lead} «${title}»` : goneLabel
  // A cut title still closes its quote (DividerQuotedTitle), and the lead stays.
  const text = title ? <DividerQuotedTitle lead={lead} title={title} leadStays /> : <span className="min-w-0 truncate">{label}</span>
  // The clickable form names no single message (WakeDivider), so only the link-less line carries one.
  return title
    ? <WakeDivider icon={icon} marker={marker} at={at} ariaLabel={`${label}. Open it`} onClick={() => openThread(other?.id ?? slug)}>{text}</WakeDivider>
    : <WakeDivider icon={icon} marker={marker} at={at} ariaLabel={label} sourceId={sourceId}>{text}</WakeDivider>
}

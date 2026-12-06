// A TAKEOVER LINK — the divider `frizzctl takeover` leaves in both threads (server router takeoverThread).
//
// A thread runs on one harness for life, so when its account hits a usage limit the work can move to a
// new thread on another harness, which takes the old one over. The old thread then reads "Continued in
// «new»" where it was marked done (the server draws it in that divider's place, transcript.ts
// threadLifecycleMarks), and the new one reads "Continued from «old»" just after the message that asked
// for the takeover. The title is the trail between the two: it links to the other thread, the way a
// message from another thread links to its sender (SessionMessageLine), and in this project the link
// opens it in the drawer (thread-links.ts intercepts `/thread/<slug>`).
//
// The human divider's shape, with a two-way arrow: work handed from one thread to another.
import { ArrowRightLeft } from "lucide-react"
import type { MouseEvent } from "react"
import type { TranscriptMessage } from "@frizz/shared"
import { DIVIDER_LINK } from "./FrizzWake.tsx"
import { WAKE_DIVIDER_WIDE_ONLY, WakeDivider } from "./WakeDivider.tsx"
import { displayTitle } from "../groups.ts"
import { outerPath } from "../lib/base-path.ts"
import { useThreadSnapshot } from "../hooks.ts"

type Continuation = NonNullable<TranscriptMessage["continuation"]>

export function ContinuationLine({ continuation, sourceId, at }: { continuation: Continuation; sourceId?: string; at?: string }) {
  // The other thread's title as the sidebar shows it, live; the server's copy is the row's at read time.
  const local = useThreadSnapshot(continuation.slug)
  const title = local ? displayTitle(local) : continuation.title
  const lead = continuation.direction === "in" ? "Continued in" : "Continued from"
  // Keep the reader's text selection where it was, as every transcript link does.
  const keepSelection = (e: MouseEvent) => e.preventDefault()
  return (
    <WakeDivider icon={ArrowRightLeft} sourceId={sourceId} marker="continuation" at={at}>
      {/* The trailing space is for the text (find-in-page, a copy), not the layout: see SessionMessageLine. */}
      <span className={`shrink-0 ${WAKE_DIVIDER_WIDE_ONLY}`}>{lead} </span>
      <a
        href={outerPath(`/thread/${continuation.slug}`)}
        data-continuation-link={continuation.direction}
        title={continuation.direction === "in" ? "Open the thread that took this one over" : "Open the thread this one took over"}
        onMouseDown={keepSelection}
        className={`min-w-0 truncate [font-variant-caps:normal] ${DIVIDER_LINK}`}
      >
        {title}
      </a>
    </WakeDivider>
  )
}

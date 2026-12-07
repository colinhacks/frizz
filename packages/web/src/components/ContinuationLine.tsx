// A TAKEOVER LINK — the divider `frizzctl takeover` leaves in both threads (server router takeoverThread).
//
// A thread runs on one harness for life, so when its account hits a usage limit the work can move to a
// new thread on another harness, which takes the old one over. The old thread then reads "Continued in
// «new»" where it was marked done (the server draws it in that divider's place, transcript.ts
// threadLifecycleMarks), and the new one reads "Continued from «old»" just after the message that asked
// for the takeover. Each opens the other thread, in the shape a fork's divider has (ThreadLinkDivider).
import { ArrowRightLeft } from "lucide-react"
import type { TranscriptMessage } from "@frizz/shared"
import { ThreadLinkDivider } from "./ThreadLinkDivider.tsx"

type Continuation = NonNullable<TranscriptMessage["continuation"]>

export function ContinuationLine({ continuation, sourceId, at }: { continuation: Continuation; sourceId?: string; at?: string }) {
  const into = continuation.direction === "in"
  return (
    <ThreadLinkDivider
      icon={ArrowRightLeft}
      marker="continuation"
      lead={into ? "Continued in" : "Continued from"}
      slug={continuation.slug}
      fallbackTitle={continuation.title}
      goneLabel={into ? "Continued in a deleted thread" : "Continued from a deleted thread"}
      sourceId={sourceId}
      at={at}
    />
  )
}

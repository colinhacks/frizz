import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react"
import type { PresencePhase } from "../../lib/presence.ts"

/**
 * THE BODY OF A DISCLOSURE, OPENING AND CLOSING RATHER THAN POPPING (styles.css `.fold`). A chevron row in
 * the transcript (a run's tool calls, `Edited N files`, Reasoning, each tool card) mounted its body in one
 * frame and dropped it in the next, so everything under it jumped (2026-12-10: "make the toggle state transition
 * smooth with a pretty transition").
 *
 * The body mounts when it opens and stays mounted through its close, so the exit can play; once it has
 * played the body goes, and a closed fold is the empty `hidden` element `aria-controls` points at. A fold
 * that is open on its first render draws in place, and one that opens again mid-close reverses from
 * wherever it got to. The frame's own box carries nothing: a margin, pad or border on the row it clips
 * would hold that much open at 0fr and then snap shut, so the body and its spacing go inside `children`.
 *
 * Settled when its OWN transitions finish, read off the animations as PresenceFrame and a question's
 * follow-up row read theirs, and at once when there are none, which is what reduced motion leaves.
 */
export function Fold({ open, id, children }: {
  open: boolean
  id: string
  children: ReactNode
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  const [drawn, setDrawn] = useState(open)
  const [phase, setPhase] = useState<PresencePhase>("static")
  // Phased during render, so the frame that opens a fold already draws it entering, and the one that closes
  // it already draws it leaving.
  if (open && !drawn) {
    setDrawn(true)
    setPhase("entering")
  } else if (open && phase === "leaving") {
    setPhase("entering")
  } else if (!open && drawn && phase !== "leaving") {
    setPhase("leaving")
  }
  useEffect(() => {
    const el = ref.current
    if (phase === "static" || !el) return
    let current = true
    const running = typeof el.getAnimations === "function" ? el.getAnimations() : []
    const settle = () => {
      if (!current) return
      if (phase === "leaving") setDrawn(false)
      setPhase("static")
    }
    // A cancelled transition settles it too. A reversal cancels one, but that has already re-run this effect,
    // so `current` drops it. Anything else that cancels one (the transcript moving the row's node, which takes
    // it out of the document and back) would otherwise leave the fold mid-motion for good, clipped and, on its
    // way out, still drawn.
    void Promise.all(running.map((animation) => animation.finished)).then(settle, settle)
    return () => {
      current = false
    }
  }, [phase])
  if (!drawn) return <div id={id} hidden />
  return (
    <div ref={ref} id={id} data-fold={phase} aria-hidden={phase === "leaving" || undefined} className="fold">
      <div>{children}</div>
    </div>
  )
}

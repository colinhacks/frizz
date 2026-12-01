import { useEffect, useRef, type ReactElement, type ReactNode } from "react"
import type { PresencePhase } from "../../lib/presence.ts"

/**
 * A FLOATING CONTROL IN THE FRAME THAT BRINGS IT IN AND TAKES IT OUT: a short rise and fade in, a quicker
 * sink and fade out (styles.css `.presence-rise`). Drawn for each entry `usePresence` (lib/presence) hands
 * back, so a control that goes plays its exit before React drops it. A leaving one takes no taps and is
 * hidden from assistive tech.
 *
 * The transcript's floating controls wear it: "Jump to latest" (ChatView JumpToLatest), and on a touch
 * screen the Comment bar and the pending-comments pill (TranscriptComments PhoneCommentsLine).
 *
 * Settled when its OWN transitions finish, read off the animations rather than a `transitionend` and a
 * timer, and at once when there are none, which is what reduced motion leaves: the same reading as a
 * question's follow-up row (RegisteredQuestionCards FollowUpRow).
 */
export function PresenceFrame({ phase, onSettled, className = "", children, ...rest }: {
  phase: PresencePhase
  onSettled: () => void
  className?: string
  children: ReactNode
} & { [data: `data-${string}`]: string | undefined }): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  const settled = useRef(onSettled)
  settled.current = onSettled
  useEffect(() => {
    const el = ref.current
    if (phase === "static" || !el) return
    let current = true
    const running = typeof el.getAnimations === "function" ? el.getAnimations() : []
    void Promise.all(running.map((animation) => animation.finished)).then(
      () => current && settled.current(),
      () => {},
    )
    return () => {
      current = false
    }
  }, [phase])
  return (
    <div ref={ref} {...rest} data-presence={phase} aria-hidden={phase === "leaving" || undefined} className={`presence-rise ${className}`}>
      {children}
    </div>
  )
}

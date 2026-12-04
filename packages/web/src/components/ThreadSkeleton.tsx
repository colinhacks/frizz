import { useLayoutEffect, useState, type CSSProperties } from "react"
import { appPushedCurrentEntry } from "../lib/router.ts"
import { loaderClockFor } from "../lib/loaderClock.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { PROMPT_BOX_CORNER } from "../lib/iconRhythm.ts"
import { THREAD_HEADER_CLASS, THREAD_HEADER_CONTROLS_CLASS, THREAD_HEADER_TITLE_CLASS } from "../lib/threadHeaderLayout.ts"
import { releaseBootMark, THREAD_LOADER_LABEL } from "./FrizzLoader.tsx"
import { SheetClose } from "./ui/SheetHeader.tsx"

// A THREAD THAT IS STILL ON ITS WAY DRAWS ITS OWN SHAPE (2026-12-04). Every wait a thread's column has — its
// address resolving against the board, the thread view's chunk, the transcript's first read, a revisit
// catching up — drew the Frizz mark writing itself in the middle of the column until now: one picture for
// five waits, standing where no part of the thread would be. Each wait now draws the parts of the thread
// it is still missing as placeholders in the places they will land (the frontend loading policy in
// AGENTS.md): the header's title and facts, the conversation's first turns, the prompt box. Whatever has
// arrived is drawn for real beside them. A thread the board knows has its real header and prompt box while
// only its transcript is read, so that wait draws the transcript's bones and nothing else (ChatView).
//
// The parts are sized from the real ones, measured on a stack (2026-12-04, sans): the desktop header is the
// pane-header bar THREAD_HEADER_CLASS draws (48px, wrapping to two rows in a narrow drawer, as the real one
// does); the phone's is MobileThreadHeader's 56px row; the conversation opens on a steer bubble 44px tall at
// the column's right, a tool line and 23.8px lines of prose, 24px in from each side; the desktop prompt box
// is 73px with its 12px of air, the phone's a 42px field between a round + and an action pill.

/** Kept in step with styles.css § Placeholders: the delay before the bones fade in. */
const SKELETON_DELAY_MS = 250

/**
 * The style that starts a placeholder's fade where its wait has got to. Like the board's loader
 * (FrizzLoader.tsx), a thread's placeholders fade in only once a wait has gone on long enough to see, and
 * a mount that takes over from another (the route's, then the chunk's, then the transcript's) carries on
 * from that one rather than fading in from blank again: the bones already on screen stay there.
 */
function useSkeletonReveal(label: string): CSSProperties {
  const [clock] = useState(() => loaderClockFor(label))
  const [elapsed] = useState(() => clock.elapsed(performance.now()))
  useLayoutEffect(() => {
    clock.enter(performance.now())
    // On a phone's thread address the page drew these bones itself before any script ran (index.html);
    // the first mount takes over from them in the same commit.
    releaseBootMark()
    return () => clock.leave(performance.now())
  }, [clock])
  return { animationDelay: `${SKELETON_DELAY_MS - elapsed}ms` }
}

/** Kept in step with styles.css § Placeholders: one breath of a bone. */
const PULSE_MS = 1600

/** One placeholder shape. Every bone breathes in step with every other, whenever it mounted: its phase is
 *  read off the page's own clock, so a part that arrives later never pulses against the ones beside it. */
function Bone({ className, style }: { className: string; style?: CSSProperties }) {
  const [phase] = useState(() => -(performance.now() % PULSE_MS))
  return <div aria-hidden className={`skeleton-bone ${className}`} style={{ ...style, animationDelay: `${phase}ms` }} />
}

/** One line of prose, on the 23.8px line the transcript's 14px text stands on. */
function Line({ width }: { width: string }) {
  return (
    <div className="flex h-[23.8px] items-center">
      <Bone className="h-2.5 rounded-full" style={{ width }} />
    </div>
  )
}

/** The conversation's placeholder turns, each the human's steer, the agent's tool line and the widths of
 *  its lines of prose. index.html draws the same two on a phone's thread address before any script runs, from
 *  a copy bootMark.guard.test.ts holds equal to this one. */
export const SKELETON_TURNS: readonly (readonly [steer: string, tools: string, prose: readonly string[]])[] = [
  ["62%", "36%", ["96%", "91%", "58%"]],
  ["44%", "28%", ["93%", "97%", "88%", "41%"]],
]

/** A turn: the human's steer at the right, the agent's tool line, then its prose. */
function Turn({ turn: [steer, tools, prose], first }: { turn: (typeof SKELETON_TURNS)[number]; first: boolean }) {
  return (
    <div className={`flex flex-col ${first ? "" : "mt-[22px]"}`}>
      {/* STEP + USER_TAIL_EXTRA (rhythm.tsx) under the steer, STEP under the tool line. */}
      <Bone className="h-11 shrink-0 self-end rounded-xl rounded-br-sm" style={{ width: steer, maxWidth: "85%" }} />
      <div className="mt-[17px] flex h-6 items-center"><Bone className="h-2.5 rounded-full" style={{ width: tools }} /></div>
      <div className="mt-3.5">{prose.map((width, i) => <Line key={i} width={width} />)}</div>
    </div>
  )
}

/**
 * The conversation's placeholder: the first turns of a thread, top down from where its first row lands,
 * fading out toward the prompt box so a column taller than the pattern never ends on a cut bone. It fills
 * the space it is given, the transcript's scroller or the column under a placeholder header. `label` names
 * the wait, for a screen reader and for its fade's clock: a sub-agent's drawer is its own wait, not its
 * thread's.
 */
export function TranscriptSkeleton({ label = THREAD_LOADER_LABEL }: { label?: string }) {
  const reveal = useSkeletonReveal(label)
  return (
    <div
      role="status"
      aria-label={label}
      data-transcript-skeleton
      className="skeleton-reveal flex h-full min-h-0 flex-1 flex-col overflow-hidden px-6 pt-5 [mask-image:linear-gradient(to_bottom,black_55%,transparent)]"
      style={reveal}
    >
      {SKELETON_TURNS.map((turn, i) => <Turn key={i} turn={turn} first={i === 0} />)}
    </div>
  )
}

/**
 * A whole thread's placeholder, for a column that does not know its thread yet: the header, the
 * conversation and the prompt box. `onClose` is the surface's own way out (a drawer's ×, a phone's ←), drawn
 * for real, so a slow thread can be left before it lands. A phone draws the phone's header and prompt bar
 * where a drawer or the full-screen page is phone-sized, by the same test ThreadView uses; `phone` says so
 * outright where there is no way out to draw yet (the phone board's landing on a thread's address).
 */
export function ThreadSkeleton({ onClose, phone: forcePhone }: { onClose?: () => void; phone?: boolean }) {
  const mobile = useIsMobile()
  const phone = forcePhone ?? (mobile && onClose !== undefined)
  const reveal = useSkeletonReveal(THREAD_LOADER_LABEL)
  return (
    <div data-thread-skeleton className="flex min-h-0 flex-1 flex-col">
      {phone ? <PhoneHeaderSkeleton onClose={onClose} reveal={reveal} /> : <HeaderSkeleton onClose={onClose} reveal={reveal} />}
      {/* ChatView's scroller, empty: its bottom air and its reserved scrollbar gutter (styles.css, 7px on a
          pointer), so the bones stand exactly where the transcript's own placeholder takes over from them. */}
      <div data-scroll-view="one" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-3">
        <TranscriptSkeleton />
      </div>
      {phone ? <PhoneComposerSkeleton reveal={reveal} /> : <ComposerSkeleton reveal={reveal} />}
    </div>
  )
}

function HeaderSkeleton({ onClose, reveal }: { onClose?: () => void; reveal: CSSProperties }) {
  return (
    <div data-thread-header-skeleton className={THREAD_HEADER_CLASS}>
      <div className={THREAD_HEADER_TITLE_CLASS}>
        {onClose && <SheetClose onClose={onClose} />}
        <div className="skeleton-reveal flex min-w-0 flex-1 flex-col gap-2" style={reveal}>
          <Bone className="h-3 w-[46%] max-w-[300px] rounded-full" />
          <Bone className="h-2 w-[22%] max-w-[120px] rounded-full" />
        </div>
      </div>
      {/* The action strip's height, so a drawer narrow enough to wrap the real header wraps this one too. */}
      <div className={THREAD_HEADER_CONTROLS_CLASS}>
        <div className="skeleton-reveal flex h-7 items-center gap-3 pr-1.5" style={reveal}>
          <Bone className="size-4 rounded-md" />
          <Bone className="size-4 rounded-md" />
        </div>
      </div>
    </div>
  )
}

function PhoneHeaderSkeleton({ onClose, reveal }: { onClose?: () => void; reveal: CSSProperties }) {
  return (
    // MobileThreadHeader's row, with its ← drawn for real and the same way back where there is one.
    <div data-thread-header-skeleton className="flex min-h-14 shrink-0 items-center gap-0.5 border-b border-border bg-panel py-1 pl-1 pr-[5px]">
      {onClose ? <SheetClose back onClose={() => (appPushedCurrentEntry() ? history.back() : onClose())} /> : <div className="size-11 shrink-0" />}
      <div className="skeleton-reveal flex min-w-0 flex-1 flex-col gap-2.5 pl-0.5" style={reveal}>
        <Bone className="h-3.5 w-[58%] rounded-full" />
        <Bone className="h-2.5 w-[36%] rounded-full" />
      </div>
      <div className="size-11 shrink-0" />
    </div>
  )
}

function ComposerSkeleton({ reveal }: { reveal: CSSProperties }) {
  return (
    <div data-composer-skeleton className="shrink-0 border-t border-border/60 bg-panel p-3 pb-[calc(12px+env(safe-area-inset-bottom))]">
      <div className={`h-[73px] ${PROMPT_BOX_CORNER} border border-border bg-bg px-3.5 pt-[15px]`}>
        <div className="skeleton-reveal" style={reveal}><Bone className="h-2.5 w-32 rounded-full" /></div>
      </div>
    </div>
  )
}

function PhoneComposerSkeleton({ reveal }: { reveal: CSSProperties }) {
  return (
    <div data-composer-skeleton className="flex shrink-0 items-end gap-2 border-t border-border/60 bg-bg px-2.5 pt-2 pb-[max(10px,env(safe-area-inset-bottom))]">
      <div className="size-[42px] shrink-0 rounded-full border border-border-strong" />
      <div className="h-[42px] min-w-0 flex-1 rounded-[21px] border border-border-strong bg-panel" />
      <div className="skeleton-reveal shrink-0" style={reveal}><Bone className="h-[42px] w-[88px] rounded-[21px]" /></div>
    </div>
  )
}

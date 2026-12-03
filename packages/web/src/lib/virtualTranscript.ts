import type { ChatMessage } from "../hooks.ts"
import { inQueuedTail } from "./restReply.ts"

// USER_TAIL_EXTRA lived here for one reason — ChatView imports this module, so it could not be declared
// beside STEP in ChatView — and that reason ended when the rhythm moved into components/rhythm.tsx,
// which imports nothing. It is re-exported so the row builder's callers keep one import.
export { USER_TAIL_EXTRA } from "../components/rhythm.tsx"

export interface VirtualTranscriptMessageRow {
  key: string
  message: ChatMessage
  messageIndex: number
  gap: number
}

// How close to the tail counts as "reading the tail". One constant for THREE things that must never
// drift apart: the virtualizer's own scrollEndThreshold, whether "Jump to latest" is hidden, and
// whether new content pins the reader to the bottom. The invariant the reader actually perceives is
// "if the jump button is hidden, I am attached" — two thresholds would break exactly that.
//
// This is a ROUNDING EPSILON, not a comfort band. It was 240 (a third of a pane), then 64; at both sizes
// a reader who nudged up a line or two to re-read something still counted as attached, so the next thing
// to land hauled them back to the bottom — measured at 24px above the bottom, a single append dragged the
// reader 346px (scripts/verify-full-nudge-threshold.mjs). The rule the reader expects is the literal one:
// if the bottom of the transcript is not at the bottom of the pane, nothing may move them. So the band has
// to cover only what a reader CANNOT have chosen — the sub-pixel residue that fractional layout and
// device-pixel rounding leave at the genuine bottom, which is where the `distance <= 1` write guard below
// already draws the line. A wheel notch is 40px+, so every deliberate scroll UP now detaches.
export const TAIL_FOLLOW_PX = 4

// …AND THE WIDER BAND A READER ON THEIR WAY DOWN GETS (2026-12-03). The epsilon above is right for a reader
// LEAVING the tail and harsh for one COMING BACK to it: on a phone, a thumb that scrolls down to the latest
// message and lifts a few px short — which a touch scroll does all the time, since nothing snaps it to the
// clamp — was handed "Jump to latest", and the reply that landed next went in below them without moving
// them. So which way the reader last scrolled picks the band: a reader whose most recent deliberate scroll
// moved DOWN and who stopped within TAIL_FOLLOW_DOWN_PX of the bottom is attached; a reader whose most recent
// scroll moved UP keeps the epsilon, however close they still are.
//
// That is what keeps the 346px drag gone. It came from a reader who nudged UP a line to re-read and was
// still counted as attached; that reader's last scroll is up, so they get the epsilon exactly as before,
// and nothing they nudged away from can haul them back. Only a reader heading the OTHER way — toward the
// tail, wanting the latest — is counted in, and pinning them is what they were scrolling for. Their gap is
// closed by the next thing that lands (the write below only answers the content moving), so the scroller
// never moves under a finger that has just stopped.
export const TAIL_FOLLOW_DOWN_PX = 24

// …AND A LIFT IS NOT A SCROLL UP. A thumb that has just carried the transcript down rolls back a pixel or two as
// it leaves the glass, and the scroller follows it 1:1. Read literally that is a scroll UP, and a reader 12px
// short would be detached by the act of lifting — the very harshness the down band exists to end. So a reader
// going down must come back up REVERSAL_PX past the furthest-down point of their scroll before they count as
// going up: measured from that point, never move to move, so several tiny steps up add up like one. A
// deliberate nudge — 4px, about a tenth of a line — still detaches exactly as it did. The other way needs no
// such allowance: any real movement down turns an up into a down, as the band is only ever generous.
export const REVERSAL_PX = 4

/** Which way the reader's own most recent scroll moved the transcript; null until they have scrolled. */
export type ReaderScrollDirection = "up" | "down" | null

export interface ReaderScroll {
  direction: ReaderScrollDirection
  /** While going down: how far the reader has come back up from the furthest-down point of the scroll. */
  upSince: number
}

export const NO_READER_SCROLL: ReaderScroll = { direction: null, upSince: 0 }

// One step of the reader's own movement, `delta` px with positive meaning the transcript scrolled DOWN. The
// one rule every input reads direction through: the scroller's movement, a wheel, a finger.
export function readerMovement(previous: ReaderScroll, delta: number): ReaderScroll {
  // Sub-pixel jitter is layout rounding, not a scroll.
  if (Math.abs(delta) < 0.5) return previous
  if (delta > 0) return { direction: "down", upSince: previous.direction === "down" ? Math.max(0, previous.upSince - delta) : 0 }
  if (previous.direction !== "down") return { direction: "up", upSince: 0 }
  const upSince = previous.upSince - delta
  return upSince >= REVERSAL_PX ? { direction: "up", upSince: 0 } : { direction: "down", upSince }
}

// THE ONE PLACE THE BAND IS CHOSEN. The virtualizer's scrollEndThreshold, "Jump to latest" and the re-pin all
// read the reader's band through this, so the three cannot disagree about a reader inside 4-24px. (nextTailFollow
// narrows it back to the epsilon on a pass the reader did not move in, for a reader it had not attached.)
export function tailFollowBand(direction: ReaderScrollDirection): number {
  return direction === "down" ? TAIL_FOLLOW_DOWN_PX : TAIL_FOLLOW_PX
}

export interface ReaderScrollInput {
  /** The reader's scroll as of the previous reconciliation. */
  previous: ReaderScroll
  scrollTop: number
  /** The scrollTop at the previous reconciliation (-1, or absent, before the first one). */
  previousScrollTop?: number
  scrollHeight: number
  previousScrollHeight: number
  clientHeight: number
  previousClientHeight?: number
  /** A reader gesture (wheel, touch, pointer, key) is in flight. */
  readerMoved: boolean
}

// Which way did the READER last move the transcript? Read off the scroller's own movement, but only where
// that movement can be nobody else's: a gesture is in flight, and neither the content nor the pane changed
// size since the last reconciliation. A resize moves scrollTop for reasons of its own (a row above
// correcting from its estimate pushes it down, the re-pin writes it), and counting that as the reader
// scrolling down would widen the band for a reader who had just nudged up. With nothing to read, the last
// direction carries: a fling that is still gliding after its gesture window has ended keeps the direction
// the finger gave it. A turn back up is judged by REVERSAL_PX (readerMovement).
export function nextReaderScroll(input: ReaderScrollInput): ReaderScroll {
  const { previousScrollTop } = input
  if (!input.readerMoved || previousScrollTop === undefined || previousScrollTop < 0) return input.previous
  const resized = input.scrollHeight !== input.previousScrollHeight
    || (input.previousClientHeight !== undefined && input.previousClientHeight >= 0 && input.clientHeight !== input.previousClientHeight)
  if (resized) return input.previous
  return readerMovement(input.previous, input.scrollTop - previousScrollTop)
}

export interface TailFollowInput {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  /** The scroll height observed at the previous reconciliation (-1 before the first one). */
  previousScrollHeight: number
  /**
   * The scroller's own height at the previous reconciliation (-1, or absent, before the first one). The
   * VIEWPORT moving is the tail moving as surely as the content growing: a line of op counts arriving
   * over the prompt box takes its height out of the scroller, and with only the scroll height compared
   * that read as the reader having scrolled up 20px — detached under "Jump to latest" for the rest of
   * the turn (the drawer and the 820px page, the moment a worker launched a sub-agent; 2026-10-14).
   */
  previousClientHeight?: number
  /** Whether the reader was attached to the tail as of that previous reconciliation. */
  following: boolean
  /** The reader is actively driving the scroller (a wheel/touch/key gesture is in flight). */
  readerMoved: boolean
  /**
   * Which way the reader's own most recent scroll went (nextReaderScroll). It picks the band a
   * reader's distance is judged against (tailFollowBand): absent or null is the epsilon.
   */
  lastReaderDirection?: ReaderScrollDirection
  /**
   * The scrollTop at the previous reconciliation (-1, or absent, before the first one). The down band
   * attaches a reader only on a pass where THEY moved: a gesture in flight, or the scroller moving with no
   * resize (a glide still running after its gesture window).
   */
  previousScrollTop?: number
}

export interface TailFollow {
  following: boolean
  /** The scrollTop to write to stay attached, or null to leave the scroller alone. */
  scrollTop: number | null
}

// Reconcile "is the reader attached to the tail?" with the re-pin that keeps them there.
//
// The whole difficulty is telling the two causes of a growing distance-from-bottom apart, because they
// demand opposite responses: the READER scrolled up (leave them alone) versus the CONTENT grew under
// them (pull them back down). Distance alone cannot say which — so compare the scroll height. Same
// height means only the reader can have moved, so the current distance IS their intent and fully
// reclassifies attachment. A changed height means the tail moved under them, so their previous
// attachment carries over; a resize may only ADD attachment, and only by bringing the true bottom back
// to exactly where they already sit (a shrink, e.g. the Working… row retiring).
//
// The PANE resizing is the same case from the other side: the footer under the transcript grows (an
// ops line arrives, the composer gains a row) and the scroller loses those pixels while the content
// keeps its height, so the tail slides under the footer by exactly the amount it grew. Read on scroll
// height alone that frame is a reader scrolling up, and a reader at the tail was detached and handed
// "Jump to latest" by a 20px footer (layout sweep, 2026-10-14). So `previousClientHeight` counts as a
// resize too.
//
// This is deliberately not "recompute on scroll, follow on render": those two callbacks interleave in
// an order nothing here controls (the virtualizer's own scroll listener re-renders through React
// before our listener runs), and a follow that read a stale attachment yanked a reader who had just
// scrolled up straight back to the bottom.
export function nextTailFollow(input: TailFollowInput): TailFollow {
  const max = Math.max(input.scrollHeight - input.clientHeight, 0)
  const distance = max - input.scrollTop
  const resized = input.scrollHeight !== input.previousScrollHeight
    || (input.previousClientHeight !== undefined && input.previousClientHeight >= 0 && input.clientHeight !== input.previousClientHeight)
  // The down band is the reader's to earn by scrolling, never something the content moving can grant: a
  // resize may only ADD attachment at the true bottom (below), and a still pass after a shrink that left a
  // detached reader 20px short is judged by the epsilon, as it always was. It does HOLD a reader it already
  // attached, on every still pass until something lands and pins them.
  const readerScrolled = input.readerMoved
    || (input.previousScrollTop !== undefined && input.previousScrollTop >= 0 && Math.abs(input.scrollTop - input.previousScrollTop) >= 0.5)
  const band = readerScrolled || input.following ? tailFollowBand(input.lastReaderDirection ?? null) : TAIL_FOLLOW_PX
  const following = resized && !input.readerMoved
    ? input.following || distance <= 1
    : distance <= band
  // Only ever WRITE in response to the content moving. A reader-driven scroll reclassifies attachment
  // and nothing more: correcting one there would mean every small scroll-up inside the threshold gets
  // instantly undone — the scroller literally fighting the wheel. Fractional layout also leaves a
  // sub-pixel residue at the genuine bottom, which must not provoke a write (and a scroll event) on
  // every commit forever; only close a gap a reader could actually see.
  if (!following || !resized || max <= 0 || distance <= 1) return { following, scrollTop: null }
  return { following, scrollTop: max }
}

// THE CONTENT HOLDS ITS HEIGHT UNDER A READER WHO IS NOT FOLLOWING, WHILE A TURN RUNS (2026-12-03).
//
// A turn starting on a thread at rest swaps the card at the foot of the transcript ("Rested without a
// sign-off", 96-136px) for the 34px "Thinking…" row. A reader who had nudged up less than that to re-read
// was then BELOW the new bottom, so the browser clamped them onto it: their rows slid down 22-91px, the
// clamp read as the bottom coming back to them (nextTailFollow's resize rule), and the replies that
// followed hauled them 163-237px down (transcriptScrollBack fixture, phone and wheel, 2026-12-03). The
// rule the epsilon above exists for — a reader who nudged up is never moved — broken by the footer.
//
// So while a turn runs, a shrink that would pull a reader who is not following leaves the content box at
// the height it had, as empty space under the new tail: nothing they are reading moves, they keep their
// distance from the bottom, and "Jump to latest" stays drawn. The reply that lands next fills that space.
// A hold lets go once the rows reach the hold's height again, or reach far enough past the reader's view
// that the box shrinking cannot bring the bottom inside any band (a reply landing, or the reader scrolling
// up out of the space). Only a running turn starts one, because only a running turn promises the reply
// that fills it: a shrink at rest — the Working row retiring as a turn ends — would leave a strip of
// nothing at the foot of the thread for as long as it sat there.
export interface TailHoldInput {
  /** The height the rows add up to now (the virtualizer's total size). */
  natural: number
  /** The height the box is held at, 0 for no hold. */
  hold: number
  /** The box's height at the last reconciliation. */
  boxHeight: number
  /** Where the bottom of the reader's view sat in the box at the last reconciliation, -1 before the first. */
  readerBottom: number
  /** `natural` still counts a row at its estimated height (a render): a hold keeps rather than let go on it. */
  estimated: boolean
  /** A hold may start: a turn is running, and the reader is not following, not mid-gesture, and not being put anywhere else. */
  canStart: boolean
}

/** The height to hold the box at, 0 for none. */
export function tailHold(input: TailHoldInput): number {
  if (input.hold > 0) {
    if (input.estimated) return input.hold
    return input.natural >= input.hold || input.natural > input.readerBottom + TAIL_FOLLOW_DOWN_PX ? 0 : input.hold
  }
  if (!input.canStart || input.readerBottom < 0) return 0
  return input.natural < input.readerBottom - 0.5 ? input.boxHeight : 0
}

export interface EarlierLoadGateInput {
  armed: boolean
  scrollTop: number
  readerMoved: boolean
  hasEarlier: boolean
  loading: boolean
}

export function earlierLoadGate(input: EarlierLoadGateInput): { armed: boolean; shouldLoad: boolean } {
  const armed = input.scrollTop > 640 ? true : input.armed
  const shouldLoad = armed
    && input.readerMoved
    && input.scrollTop <= 480
    && input.hasEarlier
    && !input.loading
  return { armed: shouldLoad ? false : armed, shouldLoad }
}

function legacyMessageKey(message: ChatMessage): string {
  return `legacy:${message.role}:${message.kind ?? "message"}:${message.at ?? ""}:${message.text}`
}

// `gapBetween` is ChatView's messageGap — the single expression of the between-message rhythm, injected
// rather than imported because ChatView imports this module. A row's `gap` renders ABOVE it, so the gap
// is charged to the row that FOLLOWS: that is what puts the extra air under whatever the previous
// message ended with (an inlined screenshot included) rather than under its text.
export function buildVirtualTranscriptMessageRows(
  messages: readonly ChatMessage[],
  rendersNothing: (message: ChatMessage) => boolean,
  gapBetween: (previous: ChatMessage, next: ChatMessage) => number,
): VirtualTranscriptMessageRow[] {
  const rows: VirtualTranscriptMessageRow[] = []
  const keyCounts = new Map<string, number>()
  let previous: ChatMessage | null = null

  messages.forEach((message, messageIndex) => {
    if (inQueuedTail(message) || rendersNothing(message)) return
    const baseKey = message.sourceId ?? legacyMessageKey(message)
    const duplicate = keyCounts.get(baseKey) ?? 0
    keyCounts.set(baseKey, duplicate + 1)
    rows.push({
      key: duplicate === 0 ? baseKey : `${baseKey}:${duplicate}`,
      message,
      messageIndex,
      gap: previous === null ? 0 : gapBetween(previous, message),
    })
    previous = message
  })

  return rows
}

export interface InitialTranscriptOffsetInput {
  openAtRest: boolean
  hasTranscriptKey: boolean
  remembered: { kind: "tail" } | { kind: "anchor"; index: number; anchor: { viewportTop: number } } | null
  /** Target row index for a cold open at rest (`-1` when the list opens at its top). */
  landingIndex: number
  rowCount: number
  estimateRow: (index: number) => number
  padPx: number
  viewportHeight: number
}

// Where the virtualizer starts its first render, before the DOM has measured anything.
//
// Aiming a tail-opening thread (a running turn, a pending prompt, or a revisit left at the tail) at
// `total - viewportHeight` rather than 0 or `total` lets the first render mount the whole visible tail
// viewport instead of rows 0..N (which flashed blank while waiting for the async scroll event after
// `syncTailFollow` jumped to the end) or only the last `overscan` rows (which left blank space above
// short tail rows until the next frame). For a remembered anchor scrolled far off the top, clamping the
// negative `viewportTop` keeps the anchored row itself inside that first range so `land()` aligns it in
// the same commit.
export function initialTranscriptOffset(input: InitialTranscriptOffsetInput): number {
  const { openAtRest, hasTranscriptKey, remembered, landingIndex, rowCount, estimateRow, padPx, viewportHeight } = input
  const tailOffset = () => {
    let total = padPx * 2
    for (let i = 0; i < rowCount; i++) total += estimateRow(i)
    return Math.max(0, total - viewportHeight)
  }
  if (!openAtRest) return tailOffset()
  if (!hasTranscriptKey) return 0
  if (remembered?.kind === "tail") return tailOffset()
  const at = remembered ? remembered.index : landingIndex
  let offset = at < 0 ? 0 : padPx
  for (let i = 0; i < at; i++) offset += estimateRow(i)
  if (remembered?.kind === "anchor") {
    return Math.max(0, offset - Math.max(remembered.anchor.viewportTop, -estimateRow(at)))
  }
  return offset
}

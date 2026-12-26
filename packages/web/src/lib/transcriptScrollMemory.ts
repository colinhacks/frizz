// THE READER'S PLACE IN EACH THREAD, across thread switches within the tab.
//
// Selecting another thread in the sidebar (or closing and reopening a drawer) unmounts the thread's
// VirtualizedThreadTranscript. Without per-thread scroll memory, returning to a thread treated every
// revisit as a cold open and re-ran `openAtRest` (lib/openLanding) — hauling a reader who had scrolled or
// pressed "Jump to latest" back to the human's steer at the top of the stretch.
//
// A remembered place is recorded only once the reader has actually moved in the thread (scrolled, pressed
// "Jump to latest" or expanded a fold): pinned to the tail if they were at the tail, or the top visible
// row's key and its offset in the pane if they were mid-thread, with the folds they had open. It is
// stamped with the thread as it stood: the human's latest message (`steerKey`), the newest sign-off after
// it (`latestSignOffKey`), the board's `lastActivityAt` and the board's `lastHumanAt`. Coming back to a
// thread that has not moved since restores the place. Coming back to one that has — a steer from another
// tab, a sign-off, a wake — opens a mid-thread place on its landing again, as `openLanding` intends for a
// new handoff. The board's stamps are what decide that: a transcript no surface shows is not kept live
// (api/transcript-live.ts), so the copy a revisit paints first can predate what happened while the reader
// was away, and the board never does.
//
// A READER WHO LEFT ON THE TAIL COMES BACK TO WHAT ARRIVED UNDER IT unless the human has written to the
// thread since (`lastHumanAt`, which a wake does not move). Whatever arrived below them — a wake, a child
// thread's handoff, a new sign-off — opens with its first row a landing's lead below the pane's top and the
// end of what they had read over it, or on the tail when all of it fits (`since`). Landing on the old steer
// instead hauled them back up to a message they had already read past, on nearly every visit to a parent
// thread its children woke every few minutes; landing on the tail put them at the bottom of a long new
// sign-off, with its first line scrolled off above (maintainer 2026-12-03, choosing the start).
// While the reader stays on the thread, each place they move to is stamped with whatever arrives, so what
// they watched land does not count as moving while away. The transcript reads all this only for a thread
// at rest: one whose turn is in flight still opens on its tail.
//
// Kept in localStorage, so it outlives a reload and a browser the OS killed: on a phone, closing Safari and
// opening the thread again landed above the tail every time while it lived in memory alone. Saved a moment
// after each change and at once when the page is hidden, which is the last thing a phone's browser hears
// before it is killed. Every tab of the board shares the store and writes only the places it changed
// (lib/sessionMap), so two tabs never erase each other's. Another device still opens every thread on its
// landing. Keyed by project and slug,
// because a thread slug is unique only within its project and a tab moves between projects without a
// reload (lib/queryKeyScope), and bounded to the threads read most recently.

import { isConsolePath, projectSlug } from "./base-path.ts"
import { isHumanTurn, lastHumanTurnIndex, type HumanTurnLike } from "./messagePresentation.ts"
import { SIGN_OFF_LEAD, SIGN_OFF_LEAD_MAX_PX } from "./openLanding.ts"
import { sessionMap } from "./sessionMap.ts"

export interface TranscriptScrollAnchor {
  rowKey: string
  viewportTop: number
}

export interface TranscriptLandingEpoch {
  /** Identity of the human's latest message in the thread, if any. */
  steerKey: string | undefined
  /** Identity of the newest sign-off after that message, if any. */
  latestSignOffKey: string | undefined
  /** The board's `lastActivityAt` for the thread: anything appended to it since moves this. */
  activityAt: string | undefined
  /** The board's `lastHumanAt`: only a message the human typed moves this, never a wake. */
  humanAt?: string | undefined
}

export type TranscriptEpochMsgLike = HumanTurnLike & {
  sourceId?: string
  signOff?: boolean
}

export type RememberedTranscriptPlace =
  | { kind: "tail" }
  | { kind: "anchor"; index: number; anchor: TranscriptScrollAnchor }
  /** The first row that arrived under a reader who left on the tail: it opens a lead below the pane's top
   *  (`sinceLead`), or on the tail when everything new fits. */
  | { kind: "since"; index: number; rowKey: string }

// As stored: the folds as a list, since a Set does not survive JSON.
interface StoredTranscriptScroll {
  epoch: TranscriptLandingEpoch
  followingTail: boolean
  anchor: TranscriptScrollAnchor | null
  openFolds: readonly string[]
  /** For a reader on the tail, the last message row they had: what arrives under it is what is new. */
  tailKey?: string
  /** The `sourceId` of the message the place is at, or under when its row is not one (a fold, a question, a turn's
   *  changed files): what a read has to reach back to for the place to be there (lib/recentTranscript). */
  message?: string
}

const isPlace = (value: unknown): value is StoredTranscriptScroll => {
  const entry = value as Partial<StoredTranscriptScroll> | null
  return typeof entry?.followingTail === "boolean" && typeof entry.epoch === "object" && entry.epoch !== null &&
    Array.isArray(entry.openFolds) && (entry.tailKey === undefined || typeof entry.tailKey === "string") && (entry.anchor === null || (typeof entry.anchor?.rowKey === "string" && typeof entry.anchor.viewportTop === "number"))
}

// A few hundred bytes each. Past this the thread read longest ago opens on its landing again.
export const MAX_REMEMBERED_THREADS = 100

const STORAGE_KEY = "frizz-transcript-places-v1"
// Long enough that a scroll writes once when it settles, not on every frame.
const SAVE_DELAY_MS = 400

const browserStorage = (): Storage | undefined => (typeof localStorage === "undefined" ? undefined : localStorage)
let byThread = sessionMap(STORAGE_KEY, MAX_REMEMBERED_THREADS, isPlace, browserStorage)
let saveTimer: ReturnType<typeof setTimeout> | undefined

function save(): void {
  if (saveTimer !== undefined) clearTimeout(saveTimer)
  saveTimer = undefined
  byThread.save()
}

function scheduleSave(): void {
  watchPageHide()
  if (saveTimer === undefined) saveTimer = setTimeout(save, SAVE_DELAY_MS)
}

let watchingPageHide = false
function watchPageHide(): void {
  if (watchingPageHide || typeof document === "undefined") return
  watchingPageHide = true
  // A phone's browser is backgrounded, then killed with no further event: write what is pending now.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && saveTimer !== undefined) save()
  })
  window.addEventListener("pagehide", () => {
    if (saveTimer !== undefined) save()
  })
}

function threadKey(slug: string): string {
  return `${isConsolePath() ? "@console" : (projectSlug() ?? "")}\u0000${slug}`
}

function current(slug: string, epoch: TranscriptLandingEpoch): StoredTranscriptScroll | undefined {
  const entry = byThread.get(threadKey(slug))
  return entry && (sameEpoch(entry.epoch, epoch) || (entry.followingTail && sameSteer(entry.epoch, epoch))) ? entry : undefined
}

function sameSteer(a: TranscriptLandingEpoch, b: TranscriptLandingEpoch): boolean {
  return a.humanAt === b.humanAt && sameUnlessUnloaded(a.steerKey, b.steerKey, a.humanAt)
}

function sameEpoch(a: TranscriptLandingEpoch, b: TranscriptLandingEpoch): boolean {
  return sameSteer(a, b) && a.activityAt === b.activityAt && sameUnlessUnloaded(a.latestSignOffKey, b.latestSignOffKey, a.activityAt)
}

// A phone that has read back holds messages its next open does not load (lib/recentTranscript), so a key only one
// of the two has says nothing. The board's stamp, equal by then, says none was written in between.
function sameUnlessUnloaded(a: string | undefined, b: string | undefined, stamp: string | undefined): boolean {
  return a === b || (stamp !== undefined && (a === undefined || b === undefined))
}

/** The human's latest message and the newest sign-off after it, which together identify the handoff the
 *  thread is currently at, and the board's last activity on it and last message from the human. */
export function transcriptLandingEpoch(
  messages: readonly TranscriptEpochMsgLike[],
  activityAt: string | undefined,
  humanAt?: string | undefined,
): TranscriptLandingEpoch {
  const at = lastHumanTurnIndex(messages)
  const steerAt = messages[at] !== undefined && isHumanTurn(messages[at]) ? at : -1
  const steerKey = steerAt >= 0 ? (messages[steerAt]?.sourceId ?? `idx:${steerAt}`) : undefined
  let latestSignOffKey: string | undefined
  for (let i = messages.length - 1; i > steerAt; i--) {
    if (messages[i]?.signOff === true) {
      latestSignOffKey = messages[i]?.sourceId ?? `idx:${i}`
      break
    }
  }
  return { steerKey, latestSignOffKey, activityAt, humanAt }
}

/** Record where the reader is in `slug`, with the folds they have open: the most recent, so the last one the
 *  bound drops. */
export function rememberTranscriptScroll(
  slug: string,
  state: {
    epoch: TranscriptLandingEpoch
    followingTail: boolean
    anchor: TranscriptScrollAnchor | null
    openFolds: ReadonlySet<string>
    tailKey?: string
    message?: string
  },
): void {
  const { tailKey, ...place } = state
  byThread.set(threadKey(slug), {
    ...place,
    anchor: state.followingTail ? null : state.anchor,
    openFolds: [...state.openFolds],
    ...(state.followingTail && tailKey !== undefined ? { tailKey } : {}),
  })
  scheduleSave()
}

/** The folds the reader had open in `slug`, if it has not moved since. */
export function rememberedTranscriptOpenFolds(slug: string, epoch: TranscriptLandingEpoch): ReadonlySet<string> {
  return new Set(current(slug, epoch)?.openFolds)
}

/** The message the reader's place in `slug` hangs on, for a read that must reach back to it; none when the board's
 *  `thread` says that place will not be restored. */
export function rememberedTranscriptMessage(slug: string, thread: { lastActivityAt?: string; lastHumanAt?: string } | undefined): string | undefined {
  const entry = byThread.get(threadKey(slug))
  if (!entry) return undefined
  const { epoch, followingTail } = entry
  if (thread && (epoch.humanAt !== thread.lastHumanAt || (!followingTail && epoch.activityAt !== thread.lastActivityAt))) return undefined
  return entry.message
}

/** Where `slug` should open on revisit, or `null` when it should use its cold-open landing. */
export function resolveRememberedTranscriptScroll(
  slug: string,
  epoch: TranscriptLandingEpoch,
  rows: readonly { key: string; kind?: string; messageIndex?: number }[],
  messages: readonly { sourceId?: string }[] = [],
): RememberedTranscriptPlace | null {
  const entry = current(slug, epoch)
  if (!entry) return null
  if (entry.followingTail) {
    // Something arrived under the reader since (a wake, a child thread's handoff, a new sign-off): it opens
    // at its start, with the end of what they had already read over it, so a long new sign-off is read from
    // its first line rather than its last.
    const seen = sameEpoch(entry.epoch, epoch) || entry.tailKey === undefined ? -1 : rows.findIndex((row) => row.key === entry.tailKey)
    const arrived = seen < 0 ? false : rows.slice(seen + 1).some((row) => row.kind === "message" || row.kind === "fold")
    return arrived ? { kind: "since", index: seen + 1, rowKey: rows[seen + 1]!.key } : { kind: "tail" }
  }
  const anchor = entry.anchor
  if (!anchor) return null
  const index = rows.findIndex((row) => row.key === anchor.rowKey)
  if (index >= 0) return { kind: "anchor", index, anchor }
  const holding = rowHolding(rows, entry.message === undefined ? -1 : messages.findIndex((message) => message.sourceId === entry.message))
  return holding < 0 ? null : { kind: "anchor", index: holding, anchor: { rowKey: rows[holding]!.key, viewportTop: Math.max(0, anchor.viewportTop) } }
}

// A row the reader had on screen when its turn folded stayed drawn while they were there (ChatView, NOTHING FOLDS
// UNDER THE READER'S EYE), and is behind the fold when they come back: the place is that fold.
function rowHolding(rows: readonly { kind?: string; messageIndex?: number }[], message: number): number {
  let at = -1
  for (let i = 0; i < rows.length && message >= 0; i++) {
    const { kind, messageIndex = -1 } = rows[i]!
    if (kind === "message" && messageIndex > message) break
    if (kind === "message" || (kind === "fold" && at >= 0)) at = i
    if (kind === "message" && messageIndex === message) break
  }
  return at
}

/** How far below the pane's top a `since` place puts the first new row: the lead a landing gives a sign-off
 *  (lib/openLanding), so the end of what the reader already saw stands over it. */
export function sinceLead(paneHeight: number): number {
  return Math.min(paneHeight * SIGN_OFF_LEAD, SIGN_OFF_LEAD_MAX_PX)
}

/** A `since` place as the anchor the transcript restores, for a pane `paneHeight` tall. */
export function rememberedAnchor(place: RememberedTranscriptPlace | null, paneHeight: number): Exclude<RememberedTranscriptPlace, { kind: "since" }> | null {
  return place?.kind === "since" ? { kind: "anchor", index: place.index, anchor: { rowKey: place.rowKey, viewportTop: sinceLead(paneHeight) } } : place
}

/** Test seam: forget every place, here and in storage. */
export function clearRememberedTranscriptScroll(): void {
  if (saveTimer !== undefined) clearTimeout(saveTimer)
  saveTimer = undefined
  browserStorage()?.removeItem(STORAGE_KEY)
  byThread = sessionMap(STORAGE_KEY, MAX_REMEMBERED_THREADS, isPlace, browserStorage)
}

/** Test seam: write what is pending, and read the store afresh, as a reloaded page does. */
export function reloadRememberedTranscriptScroll(): void {
  save()
  byThread = sessionMap(STORAGE_KEY, MAX_REMEMBERED_THREADS, isPlace, browserStorage)
}

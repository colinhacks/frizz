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
// A READER WHO LEFT ON THE TAIL COMES BACK TO THE TAIL unless the human has written to the thread since
// (`lastHumanAt`, which a wake does not move). Whatever arrived below them — a wake, a child thread's
// handoff, a new sign-off — is what the tail shows, so landing on the old steer instead hauled them back
// up to a message they had already read past. A parent thread woken by its children every few minutes
// opened there on nearly every visit.
// While the reader stays on the thread, each place they move to is stamped with whatever arrives, so what
// they watched land does not count as moving while away. The transcript reads all this only for a thread
// at rest: one whose turn is in flight still opens on its tail.
//
// Kept in localStorage, so it outlives a reload and a browser the OS killed: on a phone, closing Safari and
// opening the thread again landed above the tail every time while it lived in memory alone. Saved a moment
// after each change and at once when the page is hidden, which is the last thing a phone's browser hears
// before it is killed. Another device still opens every thread on its landing. Keyed by project and slug,
// because a thread slug is unique only within its project and a tab moves between projects without a
// reload (lib/queryKeyScope), and bounded to the threads read most recently.

import { isConsolePath, projectSlug } from "./base-path.ts"
import { isHumanTurn, lastHumanTurnIndex, type HumanTurnLike } from "./messagePresentation.ts"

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

interface StoredTranscriptScroll {
  epoch: TranscriptLandingEpoch
  followingTail: boolean
  anchor: TranscriptScrollAnchor | null
  openFolds: ReadonlySet<string>
}

// A few hundred bytes each. Past this the thread read longest ago opens on its landing again.
export const MAX_REMEMBERED_THREADS = 100

const STORAGE_KEY = "frizz-transcript-places-v1"
// Long enough that a scroll writes once when it settles, not on every frame.
const SAVE_DELAY_MS = 400

let byThread: Map<string, StoredTranscriptScroll> | undefined
let saveTimer: ReturnType<typeof setTimeout> | undefined

interface SerializedTranscriptScroll {
  epoch: TranscriptLandingEpoch
  followingTail: boolean
  anchor: TranscriptScrollAnchor | null
  openFolds: string[]
}

function places(): Map<string, StoredTranscriptScroll> {
  if (byThread) return byThread
  byThread = new Map()
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as [string, SerializedTranscriptScroll][]
    if (Array.isArray(stored)) {
      for (const [key, entry] of stored) {
        if (typeof key !== "string" || !entry || typeof entry.followingTail !== "boolean" || !entry.epoch) continue
        byThread.set(key, { ...entry, anchor: entry.anchor ?? null, openFolds: new Set(entry.openFolds ?? []) })
      }
    }
  } catch {
    // Unreadable or off: remembered for this page only.
  }
  watchPageHide()
  return byThread
}

function save(): void {
  if (saveTimer !== undefined) clearTimeout(saveTimer)
  saveTimer = undefined
  if (!byThread) return
  try {
    const entries = [...byThread].map(([key, entry]): [string, SerializedTranscriptScroll] => [key, { ...entry, openFolds: [...entry.openFolds] }])
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // Storage full or off: remembered for this page only.
  }
}

function scheduleSave(): void {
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
  const entry = places().get(threadKey(slug))
  return entry && (sameEpoch(entry.epoch, epoch) || (entry.followingTail && sameSteer(entry.epoch, epoch))) ? entry : undefined
}

function sameSteer(a: TranscriptLandingEpoch, b: TranscriptLandingEpoch): boolean {
  return a.steerKey === b.steerKey && a.humanAt === b.humanAt
}

function sameEpoch(a: TranscriptLandingEpoch, b: TranscriptLandingEpoch): boolean {
  return sameSteer(a, b) && a.latestSignOffKey === b.latestSignOffKey && a.activityAt === b.activityAt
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

/** Record where the reader is in `slug`, with the folds they have open. Newest last: a Map iterates in
 *  insertion order, so the first key is the thread read longest ago. */
export function rememberTranscriptScroll(
  slug: string,
  state: {
    epoch: TranscriptLandingEpoch
    followingTail: boolean
    anchor: TranscriptScrollAnchor | null
    openFolds: ReadonlySet<string>
  },
): void {
  const key = threadKey(slug)
  const map = places()
  map.delete(key)
  map.set(key, { ...state, anchor: state.followingTail ? null : state.anchor })
  while (map.size > MAX_REMEMBERED_THREADS) map.delete(map.keys().next().value!)
  scheduleSave()
}

/** The folds the reader had open in `slug`, if it has not moved since. */
export function rememberedTranscriptOpenFolds(slug: string, epoch: TranscriptLandingEpoch): ReadonlySet<string> {
  return new Set(current(slug, epoch)?.openFolds)
}

/** Where `slug` should open on revisit, or `null` when it should use its cold-open landing. */
export function resolveRememberedTranscriptScroll(
  slug: string,
  epoch: TranscriptLandingEpoch,
  rows: readonly { key: string }[],
): RememberedTranscriptPlace | null {
  const entry = current(slug, epoch)
  if (!entry) return null
  if (entry.followingTail) return { kind: "tail" }
  const anchor = entry.anchor
  if (!anchor) return null
  const index = rows.findIndex((row) => row.key === anchor.rowKey)
  if (index < 0) return null
  return { kind: "anchor", index, anchor }
}

/** Test seam. */
export function clearRememberedTranscriptScroll(): void {
  places().clear()
  save()
}

/** Test seam: write what is pending, and forget the page's copy, as a browser that was killed does. */
export function reloadRememberedTranscriptScroll(): void {
  if (saveTimer !== undefined) save()
  byThread = undefined
}

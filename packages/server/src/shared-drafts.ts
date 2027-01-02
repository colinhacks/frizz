import { DISPATCH_PROJECT_DRAFT_KEY, type SharedDraft } from "@frizz/shared"

// THE PROMPT BOXES' DRAFTS, HELD FOR EVERY DEVICE (@frizz/shared SharedDraft says why).
//
// One store for the whole process, not one per project: the server is a singleton and a draft's key already
// names its project, and the Console's own box (`dispatch:@console:new`) belongs to no project at all. Every
// /ws connection listens here directly (app-socket.ts), whichever board it carries.
//
// Memory only. A restart forgets it, and the pages put it back: each one that still holds what it last agreed
// with the server hands that copy back, dated when it was current (`editedAt`), and the newest copy stands
// (web lib/sharedDrafts.ts). A draft is not worth a table.

// What a browser keeps of its drafts (web lib/drafts.ts MAX_ENTRIES, MAX_SNAPSHOT_BYTES), so the server
// never hands a page more words than it can hold: past either, the stalest draft that still HOLDS words goes.
// A cleared box is held apart and counted on its own (a browser keeps none, so they do not count against what
// it can hold), because its record is what stops a device that missed the clear from handing the sent words
// back after a reconnect, and every send and every answered question leaves one: under one cap, a day of
// answering would push out the drafts still being written.
const MAX_DRAFTS = 80
const MAX_TOTAL_CHARS = 2_000_000
const MAX_CLEARS = 200

type Listener = (draft: SharedDraft) => void

export class SharedDraftStore {
  private drafts = new Map<string, SharedDraft>()
  /** The characters held, across every draft. */
  private total = 0
  /** The drafts that hold words; the rest are cleared boxes. */
  private words = 0
  private listeners = new Set<Listener>()
  constructor(private readonly now: () => number = Date.now) {}

  list(): SharedDraft[] {
    return [...this.drafts.values()]
  }

  /**
   * Take a page's value. An edit (`editedAt` left out) is dated now. A copy handed back after a restart is
   * dated when it was current, never past now, and stands only if it is newer than what is held; otherwise
   * the held draft is the answer, and the page that sent the older copy takes it.
   */
  set(key: string, value: string, origin: string, editedAt?: number): SharedDraft {
    const previous = this.drafts.get(key)
    const now = this.now()
    let at = now
    if (editedAt !== undefined) {
      at = Math.min(editedAt, now)
      if (previous && previous.updatedAt >= at) return previous
    }
    // Never behind the value it replaces, so a page comparing times sees each write as newer.
    const draft: SharedDraft = { key, value, origin, updatedAt: Math.max(at, (previous?.updatedAt ?? 0) + 1) }
    this.total += value.length - (previous?.value.length ?? 0)
    if (!previous?.value !== !value) this.words += value ? 1 : -1
    this.drafts.set(key, draft)
    // The stalest is the oldest `updatedAt`, not the first to arrive: a copy handed back after a restart comes in
    // late with an old date. The one just written is never dropped: it is what a page is typing.
    while (this.words > MAX_DRAFTS || this.total > MAX_TOTAL_CHARS) if (!this.dropStalest(key, true)) break
    while (this.drafts.size - this.words > MAX_CLEARS) if (!this.dropStalest(key, false)) break
    for (const listener of this.listeners) {
      try {
        listener(draft)
      } catch {
        // One broken connection must not keep the draft from the others.
      }
    }
    return draft
  }

  /** Drop the draft with the oldest date other than `keep`: one that holds words, or one that is a clear. Never
   *  the new-thread box's project, which nobody touches again once it is picked and so is always the oldest. */
  private dropStalest(keep: string, words: boolean): boolean {
    let stalest: SharedDraft | undefined
    for (const row of this.drafts.values()) {
      if (row.key === keep || row.key === DISPATCH_PROJECT_DRAFT_KEY || !row.value === words) continue
      if (!stalest || row.updatedAt < stalest.updatedAt) stalest = row
    }
    if (!stalest) return false
    this.total -= stalest.value.length
    if (stalest.value) this.words--
    this.drafts.delete(stalest.key)
    return true
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

export const sharedDrafts = new SharedDraftStore()

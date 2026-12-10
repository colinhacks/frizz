import type { SharedDraft } from "@frizz/shared"

// THE PROMPT BOXES' DRAFTS, HELD FOR EVERY DEVICE (@frizz/shared SharedDraft says why).
//
// One store for the whole process, not one per project: the server is a singleton and a draft's key already
// names its project, and the Console's own box (`dispatch:@console:new`) belongs to no project at all. Every
// /ws connection listens here directly (app-socket.ts), whichever board it carries.
//
// Memory only. A restart forgets it, which costs nothing: each device still holds its own copy in
// localStorage and hands it back on reconnect (web lib/sharedDrafts.ts), and a draft is not worth a table.

// What a browser keeps of its drafts (web lib/drafts.ts MAX_ENTRIES, MAX_SNAPSHOT_BYTES), so the server
// never hands a page more than it can hold. Past the count, the stalest keys go. Past the characters, the
// stalest key that still HOLDS words goes: a cleared box costs nothing, and its record is what stops a
// device that missed the clear from handing the sent words back after a reconnect.
const MAX_DRAFTS = 80
const MAX_TOTAL_CHARS = 2_000_000

type Listener = (draft: SharedDraft) => void

export class SharedDraftStore {
  private drafts = new Map<string, SharedDraft>()
  /** The characters held, across every draft. */
  private total = 0
  private listeners = new Set<Listener>()
  constructor(private readonly now: () => number = Date.now) {}

  list(): SharedDraft[] {
    return [...this.drafts.values()]
  }

  set(key: string, value: string, origin: string, ifAbsent = false): SharedDraft {
    // Never behind the value it replaces, so a page comparing times sees each write as newer.
    const previous = this.drafts.get(key)
    if (ifAbsent && previous) return previous
    const draft: SharedDraft = { key, value, origin, updatedAt: Math.max(this.now(), (previous?.updatedAt ?? 0) + 1) }
    this.total += value.length - (previous?.value.length ?? 0)
    this.drafts.delete(key)
    this.drafts.set(key, draft)
    // Map order is insertion order and each write re-inserts, so the first key is the stalest. The one just
    // written is never dropped: it is what a page is typing.
    while (this.drafts.size > MAX_DRAFTS) this.drop(this.drafts.keys().next().value!)
    while (this.total > MAX_TOTAL_CHARS) {
      let stalest: string | undefined
      for (const [held, row] of this.drafts) {
        if (held !== key && row.value) {
          stalest = held
          break
        }
      }
      if (stalest === undefined) break
      this.drop(stalest)
    }
    for (const listener of this.listeners) {
      try {
        listener(draft)
      } catch {
        // One broken connection must not keep the draft from the others.
      }
    }
    return draft
  }

  private drop(key: string): void {
    this.total -= this.drafts.get(key)?.value.length ?? 0
    this.drafts.delete(key)
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

export const sharedDrafts = new SharedDraftStore()

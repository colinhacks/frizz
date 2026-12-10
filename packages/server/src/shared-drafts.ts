import type { SharedDraft } from "@frizz/shared"

// THE NEW-THREAD DRAFT, HELD FOR EVERY DEVICE (@frizz/shared SharedDraft says why).
//
// One store for the whole process, not one per project: the server is a singleton and a draft's key already
// names its project, and the Console's own box (`dispatch:@console:new`) belongs to no project at all. Every
// /ws connection listens here directly (app-socket.ts), whichever board it carries.
//
// Memory only. A restart forgets it, which costs nothing: each device still holds its own copy in
// localStorage and hands it back on reconnect (web lib/sharedDrafts.ts), and a draft is not worth a table.

/** Keys held at once, cleared boxes included. Far more than the projects anyone has open. */
const MAX_DRAFTS = 64

type Listener = (draft: SharedDraft) => void

export class SharedDraftStore {
  private drafts = new Map<string, SharedDraft>()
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
    this.drafts.delete(key)
    this.drafts.set(key, draft)
    // Map order is insertion order and each write re-inserts, so the first key is the stalest.
    while (this.drafts.size > MAX_DRAFTS) this.drafts.delete(this.drafts.keys().next().value!)
    for (const listener of this.listeners) {
      try {
        listener(draft)
      } catch {
        // One broken connection must not keep the draft from the others.
      }
    }
    return draft
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

export const sharedDrafts = new SharedDraftStore()

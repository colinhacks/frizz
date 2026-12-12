import { SHARED_DRAFT_KEY, type SetSharedDraftInput, type SharedDraft } from "@frizz/shared"
import type { DraftStore } from "./drafts.ts"

// EVERY HALF-TYPED INPUT, THE SAME ON EVERY DEVICE. Drafts live in each browser's localStorage (drafts.ts), and
// that alone kept the phone's words on the phone. Every draft (SHARED_DRAFT_KEY in @frizz/shared: the prompt
// boxes, pending inline comments, the answers to questions and agents' prompts) is also held by the server
// (server shared-drafts.ts): this page sends each edit there, and every other page hears it over its socket
// and puts it in its own box. The case it is for: attach screenshots on the phone, then type the prompt around
// them on the desktop, or start an answer on one device and finish it on the other. An attachment is a path in
// the draft, so it travels with the text.
//
// A page that may not write drafts (a remote session limited to reading and answering, which the server
// refuses `setSharedDraft`) takes them and sends none, so its picks are not a refusal apiece in its audit
// trail; once it may, the next settle sends what it holds (`setWritable`).
//
// Four rules keep two devices from fighting over one box:
//  - AN EDIT HERE BEATS A WRITE FROM ELSEWHERE THAT CROSSES IT. While this page has an edit waiting to go or
//    on its way, another device's value is held, and taken only if the server dated it after this page's own.
//    A box that moved while its write was out, a send's clear above all, is sent again once the write lands.
//  - A BROWSER IGNORES ITS OWN ECHO. Every tab of one browser sends under ONE `origin` (browserDraftOrigin),
//    so the server pushes a tab's edit to no tab of the same browser, and the tab that was typed in is the one
//    that sends: the others hear the edit through localStorage and send nothing. With an origin per tab, every
//    other open tab took the typing tab's own echo, a keystroke or more behind, and wrote it back over the
//    words in localStorage, which the typing tab then adopted: its box dropped characters as it was typed in,
//    once per open tab (2026-12-11, four project tabs open: "what i'm writing in the prompt box keeps getting lost").
//  - ON (RE)CONNECT THE NEWER COPY WINS. A box edited since it last matched the server is sent; one that
//    still matched takes the server's; a copy this page never agreed with the server on (it has just opened,
//    or another tab typed it) is weighed by its `touchedAt` against the server's time, on a read or a push,
//    and if newer goes back dated by it. A row older than a push that came in while the read was out is skipped.
//  - A SERVER THAT LOST A DRAFT GETS THE NEWEST COPY BACK. It holds drafts in memory, so a restart forgets
//    them, and a phone that was away for days may be the first page back. A page that still holds what it
//    last agreed with the server hands that back, dated by the server's own time for it; a page that never
//    synced hands back its copy dated by its `touchedAt`; the server keeps the newer (`editedAt`). Cleared
//    boxes are handed back too, so a sent prompt does not come back from the phone that missed the send.

/** The edits of one burst of typing go as one write, sent once the typing pauses this long… */
export const SHARED_DRAFT_SEND_DELAY_MS = 250
/** …or this long after the burst's first edit, so the other device follows a long stretch of typing too. */
export const SHARED_DRAFT_MAX_WAIT_MS = 1000

export const isSharedDraftKey = (key: string): boolean => SHARED_DRAFT_KEY.test(key)

export const DRAFT_ORIGIN_STORAGE_KEY = "frizz-draft-origin"

/**
 * The `origin` every tab of this browser sends its drafts under: kept beside the drafts in localStorage, which
 * all of them share, and minted by the first tab that finds none. A browser that keeps no site data gets one
 * per tab, and its tabs share no drafts through storage either.
 */
export function browserDraftOrigin(storage: Pick<Storage, "getItem" | "setItem"> | undefined, mint: () => string): string {
  try {
    const kept = storage?.getItem(DRAFT_ORIGIN_STORAGE_KEY)
    if (kept) return kept
  } catch {}
  const minted = mint()
  try {
    storage?.setItem(DRAFT_ORIGIN_STORAGE_KEY, minted)
  } catch {}
  return minted
}

export interface SharedDraftApi {
  sharedDrafts(): Promise<SharedDraft[]>
  setSharedDraft(input: SetSharedDraftInput): Promise<SharedDraft>
}

export class SharedDraftSync {
  /** Each key's value on the server, as far as this page knows. */
  private synced = new Map<string, string>()
  /** The newest server time this page has seen for each key. */
  private seen = new Map<string, number>()
  /** Each key's send once typing pauses. */
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Each key's send at the latest: armed at a burst's first edit, and not moved by the ones after it. */
  private deadlines = new Map<string, ReturnType<typeof setTimeout>>()
  /** Each key's value when this page last looked, so an edit to ANOTHER box is not news for this one. */
  private lastLocal = new Map<string, string>()
  private inFlight = new Set<string>()
  /** Another device's write that arrived while an edit here was on its way. */
  private held = new Map<string, SharedDraft>()
  /** A copy to hand back to a server that lost it, and when that copy was current (SetSharedDraftInput.editedAt). */
  private restoring = new Map<string, number>()
  private _origin: string
  /** Every origin this browser has spoken under, including an earlier one if two cold tabs raced to mint. */
  private ownOrigins: Set<string>
  private applying = false
  private writable = true
  private reconciling: Promise<void> | null = null
  private unsubscribe: (() => void) | null = null

  constructor(
    private readonly drafts: Pick<DraftStore, "get" | "set" | "getSnapshot" | "subscribe"> & Partial<Pick<DraftStore, "refresh">>,
    private readonly api: () => SharedDraftApi,
    origin: string,
    private readonly delayMs = SHARED_DRAFT_SEND_DELAY_MS,
    private readonly maxWaitMs = SHARED_DRAFT_MAX_WAIT_MS,
  ) {
    this._origin = origin
    this.ownOrigins = new Set([origin])
  }

  get origin(): string {
    return this._origin
  }

  /**
   * Adopt the winning browser origin when another cold tab overwrote localStorage before ours landed.
   * Both origins stay ignored on incoming pushes so neither tab echoes back to the other.
   */
  adoptOrigin(origin: string): void {
    if (!origin) return
    this.ownOrigins.add(origin)
    this._origin = origin
  }

  private isOwnOrigin(origin: string): boolean {
    return this.ownOrigins.has(origin)
  }

  /** What a page adds to the ONE socket URL that should carry drafts to it (server app-socket.ts WS_DRAFTS_PARAM). */
  get socketQuery(): string {
    return `&drafts=${encodeURIComponent(this.origin)}`
  }

  start(): void {
    if (this.unsubscribe) return
    this.drafts.refresh?.()
    const entries = this.drafts.getSnapshot().entries
    for (const key in entries) if (isSharedDraftKey(key)) this.lastLocal.set(key, entries[key]!.value)
    this.unsubscribe = this.drafts.subscribe((adopted) => this.localChanged(adopted))
    void this.reconcile()
  }

  /** Whether this page may write drafts (api/sharedDraftSync.ts keeps it current). Turning it on settles at once. */
  setWritable(writable: boolean): void {
    if (this.writable === writable) return
    this.writable = writable
    if (writable) void this.reconcile()
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const timer of [...this.timers.values(), ...this.deadlines.values()]) clearTimeout(timer)
    this.timers.clear()
    this.deadlines.clear()
    this.lastLocal.clear()
  }

  /**
   * Read the server's drafts and settle each key with this page's copy. Run on start and on every reconnect;
   * nothing before `start`, so a page that does not share drafts reads none on its socket's hello.
   */
  reconcile(): Promise<void> {
    if (!this.unsubscribe) return Promise.resolve()
    this.reconciling ??= this.readAndSettle().finally(() => { this.reconciling = null })
    return this.reconciling
  }

  /** A `shared-draft` event from the socket. */
  receive(draft: SharedDraft): void {
    if (!this.unsubscribe || !isSharedDraftKey(draft.key)) return // not started: this page does not share its draft
    if (draft.updatedAt <= (this.seen.get(draft.key) ?? 0)) return
    this.seen.set(draft.key, draft.updatedAt)
    if (this.isOwnOrigin(draft.origin)) return
    if (this.busy(draft.key)) {
      this.held.set(draft.key, draft)
      return
    }
    this.drafts.refresh?.()
    // A copy this page never agreed with the server on (it has just opened, or another tab typed it) that is
    // newer than the push goes back as of when it was typed, and the server keeps the newer of the two.
    const local = this.drafts.getSnapshot().entries[draft.key]
    if (!this.synced.has(draft.key) && local && local.value !== draft.value && local.touchedAt > draft.updatedAt) {
      this.restore(draft.key, local.touchedAt)
      return
    }
    this.take(draft)
  }

  private async readAndSettle(): Promise<void> {
    // What this page had seen before asking: a row older than THAT is a server that lost newer words; a row
    // older only than a push that came in while the read was out is just a stale read.
    const seenBefore = new Map(this.seen)
    let list: SharedDraft[]
    try {
      list = await this.api().sharedDrafts()
      if (!Array.isArray(list)) return
    } catch {
      return // a server without them, or none reachable: the box stays this device's, and the next reconnect tries again
    }
    this.drafts.refresh?.()
    const onServer = new Map(list.filter((d) => isSharedDraftKey(d.key)).map((d) => [d.key, d]))
    const keys = new Set([...onServer.keys(), ...this.localKeys(), ...seenBefore.keys()])
    for (const key of keys) {
      if (this.busy(key)) continue
      const server = onServer.get(key)
      const local = this.drafts.getSnapshot().entries[key]
      const mine = local?.value ?? ""
      const known = this.synced.get(key)
      const before = seenBefore.get(key)
      this.lastLocal.set(key, mine)
      // The server holds less than this page saw before asking: it lost a draft (a restart), and may have
      // taken an older copy since from a page that was away.
      const lost = before !== undefined && (!server || server.updatedAt < before)
      if (lost && before !== undefined && known !== undefined && mine === known && server?.value !== mine) {
        // This page still holds what it last agreed with the server: hand that back, as of the time the
        // server gave it.
        this.restore(key, before)
        continue
      }
      if (!lost && server && server.updatedAt < (this.seen.get(key) ?? 0)) continue
      if (server) this.seen.set(key, Math.max(this.seen.get(key) ?? 0, server.updatedAt))
      if (mine === (server?.value ?? "")) {
        this.synced.set(key, mine)
        continue
      }
      if (server && this.isOwnOrigin(server.origin)) {
        // The server's copy came from THIS browser's localStorage (another tab, or an earlier load of this
        // one). Local storage is always at least as fresh as our own writes on the server — never roll back
        // to an in-flight write whose arrival time outran a newer keystroke, and never resurrect a draft
        // just cleared before its send landed. Schedule a send so an edit or clear from a tab that closed
        // still reaches the server; if another tab keeps typing, its storage event cancels this timer.
        this.schedule(key, mine === "" ? 0 : this.delayMs)
        continue
      }
      const editedHere = known !== undefined ? mine !== known : !server || (local?.touchedAt ?? 0) > server.updatedAt
      if (!editedHere) {
        if (server) this.take(server)
      } else if (known === undefined && local) {
        // Never agreed with the server on: hand this copy back as of when it was typed, never as an edit
        // made now, which would outrank a copy from another device that is newer still.
        this.restore(key, local.touchedAt)
      } else {
        this.schedule(key, 0)
      }
    }
  }

  private localKeys(): string[] {
    return Object.keys(this.drafts.getSnapshot().entries).filter(isSharedDraftKey)
  }

  private busy(key: string): boolean {
    return this.timers.has(key) || this.deadlines.has(key) || this.inFlight.has(key)
  }

  private take(draft: SharedDraft): void {
    this.synced.set(draft.key, draft.value)
    this.lastLocal.set(draft.key, draft.value)
    if (this.drafts.get(draft.key) === draft.value) return
    this.applying = true
    try {
      // Saved under the date the server gave the words, not now: a sibling tab that gets them through storage
      // weighs them by it, and words handed back from days ago must not pass there for words typed this minute.
      this.drafts.set(draft.key, draft.value, draft.updatedAt)
    } finally {
      this.applying = false
    }
  }

  // Runs on EVERY keystroke in EVERY box, so it allocates nothing and does a string compare per draft, of which
  // a browser keeps at most 80 (drafts.ts).
  private localChanged(adopted: boolean): void {
    if (this.applying) return
    const entries = this.drafts.getSnapshot().entries
    for (const key in entries) if (isSharedDraftKey(key)) this.edited(key, entries[key]!.value, adopted)
    for (const key of this.lastLocal.keys()) if (!(key in entries)) this.edited(key, "", adopted)
  }

  private edited(key: string, value: string, adopted: boolean): void {
    if (this.lastLocal.get(key) === value) return
    this.lastLocal.set(key, value)
    // Another tab of this browser typed it, and that tab sends it. This page never agreed with the server on
    // those words, so until it hears them back, a reconnect weighs them by their date rather than as its own edit.
    if (adopted) {
      this.synced.delete(key)
      this.restoring.delete(key)
      this.clearTimers(key)
      return
    }
    // Typed over a copy waiting to be handed back: it goes as the edit it now is.
    this.restoring.delete(key)
    // Never assume an unsynced key is empty on the server: another tab may have typed and sent it before
    // this tab cleared it. Clears go without the typing debounce so a send followed by a tab switch or reload
    // leaves no stale prompt on the server to come back.
    if (!this.synced.has(key) || value !== this.synced.get(key) || this.timers.has(key)) {
      this.schedule(key, value === "" ? 0 : this.delayMs)
    }
  }

  private clearTimers(key: string): void {
    for (const pending of [this.timers, this.deadlines]) {
      const timer = pending.get(key)
      if (timer) clearTimeout(timer)
      pending.delete(key)
    }
  }

  private restore(key: string, editedAt: number): void {
    this.restoring.set(key, editedAt)
    this.schedule(key, 0)
  }

  private schedule(key: string, delay: number): void {
    const pending = this.timers.get(key)
    if (pending) clearTimeout(pending)
    this.timers.set(key, setTimeout(() => void this.send(key), delay))
    if (!this.deadlines.has(key)) this.deadlines.set(key, setTimeout(() => void this.send(key), this.maxWaitMs))
  }

  private async send(key: string): Promise<void> {
    this.clearTimers(key)
    // Not allowed to write: the edit stays here, unsynced, and the settle that `setWritable` runs works out
    // afresh what goes, a copy to hand back included.
    if (!this.writable) {
      this.restoring.delete(key)
      return
    }
    if (this.inFlight.has(key)) {
      // One write per key on the wire at a time, so the server takes them in the order they were typed.
      this.schedule(key, this.delayMs)
      return
    }
    this.drafts.refresh?.()
    const value = this.drafts.get(key)
    const editedAt = this.restoring.get(key)
    this.restoring.delete(key)
    if (editedAt === undefined && this.synced.has(key) && value === this.synced.get(key)) {
      // The box went back to what the server holds: nothing to send, and a write that crossed it stands.
      const held = this.held.get(key)
      this.held.delete(key)
      if (held && !this.isOwnOrigin(held.origin)) this.take(held)
      return
    }
    this.inFlight.add(key)
    let sent: SharedDraft | undefined
    try {
      sent = await this.api().setSharedDraft(editedAt === undefined ? { key, value, origin: this.origin } : { key, value, origin: this.origin, editedAt })
    } catch {
      // Not sent: the next edit, or the next reconnect, tries again.
    } finally {
      this.inFlight.delete(key)
    }
    if (sent) {
      this.synced.set(key, sent.value)
      this.seen.set(key, Math.max(this.seen.get(key) ?? 0, sent.updatedAt))
    }
    this.drafts.refresh?.()
    // More typing is on its way, and its write settles whatever is held.
    if (this.busy(key)) return
    if (this.drafts.get(key) !== value) {
      // The box moved while the write was out, and nothing is waiting to send it: a send's clear, or a
      // return to the value the server last took. It goes now.
      this.schedule(key, this.drafts.get(key) === "" ? 0 : this.delayMs)
      return
    }
    // The newest of what came back stands: a write from another device that crossed this one, and, for a
    // copy handed back after a restart that the server refused, the newer draft it held instead. A clear
    // pushed while that answer was on its way is newer than the answer, and wins. A failed write (`!sent`)
    // never discards unsent local words for an older push that crossed it.
    const crossed = this.held.get(key)
    this.held.delete(key)
    const refused = sent !== undefined && sent.value !== value && !this.isOwnOrigin(sent.origin) ? sent : undefined
    const newest = [crossed, refused].reduce<SharedDraft | undefined>((a, b) => (b && !this.isOwnOrigin(b.origin) && (!a || b.updatedAt > a.updatedAt) ? b : a), undefined)
    if (newest && (newest === refused || (sent !== undefined && newest.updatedAt > sent.updatedAt))) this.take(newest)
  }
}

import { SHARED_DRAFT_KEY, type SetSharedDraftInput, type SharedDraft } from "@frizz/shared"
import type { DraftStore } from "./drafts.ts"

// THE PROMPT BOXES, THE SAME ON EVERY DEVICE. Drafts live in each browser's localStorage (drafts.ts), and
// that alone kept the phone's words on the phone. The new-thread box's draft and each thread's own prompt box
// (SHARED_DRAFT_KEY in @frizz/shared) are also held by the server (server shared-drafts.ts): this page sends
// each edit there, and every other page hears it over its socket and puts it in its own box. The case it is
// for: attach screenshots on the phone, then type the prompt around them on the desktop. An attachment is a
// path in the draft, so it travels with the text.
//
// Three rules keep two devices from fighting over one box:
//  - AN EDIT HERE BEATS A WRITE FROM ELSEWHERE THAT CROSSES IT. While this page has an edit waiting to go or
//    on its way, another device's value is held, and taken only if the server dated it after this page's own.
//  - A PAGE IGNORES ITS OWN ECHO, by the `origin` it sent.
//  - ON (RE)CONNECT THE NEWER COPY WINS. A box edited since it last matched the server is sent; one that
//    still matched takes the server's; a page that never synced compares its own `touchedAt` with the
//    server's time. A server that restarted holds nothing, and gets each page's copy back.

/** The edits of one burst of typing go as one write, sent once the typing pauses this long… */
export const SHARED_DRAFT_SEND_DELAY_MS = 250
/** …or this long after the burst's first edit, so the other device follows a long stretch of typing too. */
export const SHARED_DRAFT_MAX_WAIT_MS = 1000

export const isSharedDraftKey = (key: string): boolean => SHARED_DRAFT_KEY.test(key)

export interface SharedDraftApi {
  sharedDrafts(): Promise<SharedDraft[]>
  setSharedDraft(input: SetSharedDraftInput): Promise<SharedDraft>
}

export class SharedDraftSync {
  /** Each key's value on the server, as far as this page knows. */
  private synced = new Map<string, string>()
  /** The newest server time this page has seen for each key. */
  private seen = new Map<string, number>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Each key's max-wait timer, armed by the first edit of a burst and never pushed back by later ones. */
  private maxTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Keys whose next write is handing this page's copy back to a server with no row for them (a restart). */
  private restoring = new Set<string>()
  /** Each key's value when this page last looked, so an edit to ANOTHER box is not news for this one. */
  private lastLocal = new Map<string, string>()
  private inFlight = new Set<string>()
  /** Another device's write that arrived while an edit here was on its way. */
  private held = new Map<string, SharedDraft>()
  private applying = false
  private ready = false
  private reconciling: Promise<void> | null = null
  private unsubscribe: (() => void) | null = null

  constructor(
    private readonly drafts: Pick<DraftStore, "get" | "set" | "getSnapshot" | "subscribe">,
    private readonly api: () => SharedDraftApi,
    readonly origin: string,
    private readonly delayMs = SHARED_DRAFT_SEND_DELAY_MS,
    private readonly maxWaitMs = SHARED_DRAFT_MAX_WAIT_MS,
  ) {}

  /** What a page adds to the ONE socket URL that should carry drafts to it (server app-socket.ts WS_DRAFTS_PARAM). */
  get socketQuery(): string {
    return `&drafts=${encodeURIComponent(this.origin)}`
  }

  start(): void {
    if (this.unsubscribe) return
    this.unsubscribe = this.drafts.subscribe(() => this.localChanged())
    void this.reconcile()
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const timer of [...this.timers.values(), ...this.maxTimers.values()]) clearTimeout(timer)
    this.timers.clear()
    this.maxTimers.clear()
  }

  /** Read the server's drafts and settle each key with this page's copy. Run on start and on every reconnect. */
  reconcile(): Promise<void> {
    if (!this.unsubscribe) return Promise.resolve() // not started: this page does not share its draft
    this.reconciling ??= this.readAndSettle().finally(() => { this.reconciling = null })
    return this.reconciling
  }

  /** A `shared-draft` event from the socket. */
  receive(draft: SharedDraft): void {
    if (!this.unsubscribe || !isSharedDraftKey(draft.key)) return
    if (draft.updatedAt <= (this.seen.get(draft.key) ?? 0)) return
    this.seen.set(draft.key, draft.updatedAt)
    if (draft.origin === this.origin) return
    if (this.busy(draft.key)) {
      this.held.set(draft.key, draft)
      return
    }
    this.take(draft)
  }

  private async readAndSettle(): Promise<void> {
    let list: SharedDraft[]
    try {
      list = await this.api().sharedDrafts()
    } catch {
      return // a server without them, or none reachable: the box stays this device's, and the next reconnect tries again
    }
    const onServer = new Map(list.filter((d) => isSharedDraftKey(d.key)).map((d) => [d.key, d]))
    const keys = new Set([...onServer.keys(), ...this.localKeys()])
    for (const key of keys) {
      if (this.busy(key)) continue
      const server = onServer.get(key)
      const local = this.drafts.getSnapshot().entries[key]
      const mine = local?.value ?? ""
      if (server) this.seen.set(key, Math.max(this.seen.get(key) ?? 0, server.updatedAt))
      if (mine === (server?.value ?? "")) {
        this.synced.set(key, mine)
        continue
      }
      // No row at all (a clear is a row): the server never had this key, or restarted and forgot it. Whatever
      // this page holds goes back, even when it matched what the server held before the restart.
      const known = this.synced.get(key)
      const editedHere = !server || (known !== undefined ? mine !== known : (local?.touchedAt ?? 0) > server.updatedAt)
      if (!server) {
        this.synced.delete(key) // what it held before a restart is not what it holds now
        // Only if the server STILL has no row when the write lands: another device that wrote first (a send
        // that cleared the box, above all) keeps its value, and this page takes it instead.
        this.restoring.add(key)
      }
      if (editedHere) this.schedule(key, 0)
      else if (server) this.take(server)
    }
    this.ready = true
  }

  private localKeys(): string[] {
    return Object.keys(this.drafts.getSnapshot().entries).filter(isSharedDraftKey)
  }

  private busy(key: string): boolean {
    return this.timers.has(key) || this.inFlight.has(key)
  }

  private take(draft: SharedDraft): void {
    this.synced.set(draft.key, draft.value)
    this.lastLocal.set(draft.key, draft.value)
    if (this.drafts.get(draft.key) === draft.value) return
    this.applying = true
    try {
      this.drafts.set(draft.key, draft.value)
    } finally {
      this.applying = false
    }
  }

  // Runs on EVERY keystroke in EVERY prompt box, reply boxes included, so it allocates nothing and does a
  // string compare per shared key, of which there are a handful.
  private localChanged(): void {
    if (this.applying || !this.ready) return
    const entries = this.drafts.getSnapshot().entries
    for (const key in entries) if (isSharedDraftKey(key)) this.edited(key, entries[key]!.value)
    // A box emptied (a send clears it) has no entry left. Every key this page has looked at is checked, not
    // only the acknowledged ones: a clear while the box's FIRST write is on the wire has no acknowledgement yet.
    for (const key of this.lastLocal.keys()) if (!(key in entries)) this.edited(key, "")
  }

  private edited(key: string, value: string): void {
    if (this.lastLocal.get(key) === value) return
    this.lastLocal.set(key, value)
    this.restoring.delete(key) // a fresh edit is news, not a restore, and goes whatever the server holds
    // While another value is waiting or on the wire, a return to the acknowledged one is news too.
    if (value !== (this.synced.get(key) ?? "") || this.busy(key)) this.schedule(key, this.delayMs)
  }

  // Two timers per burst: the pause timer, pushed back by each edit, and the max-wait timer, armed by the
  // burst's first edit and left alone. Whichever fires first sends, and the send disarms both.
  private schedule(key: string, delay: number): void {
    const pending = this.timers.get(key)
    if (pending) clearTimeout(pending)
    this.timers.set(key, setTimeout(() => void this.send(key), delay))
    if (!this.maxTimers.has(key)) this.maxTimers.set(key, setTimeout(() => void this.send(key), this.maxWaitMs))
  }

  private async send(key: string): Promise<void> {
    for (const timers of [this.timers, this.maxTimers]) {
      const timer = timers.get(key)
      if (timer) clearTimeout(timer)
      timers.delete(key)
    }
    if (this.inFlight.has(key)) {
      // One write per key on the wire at a time, so the server takes them in the order they were typed.
      this.schedule(key, this.delayMs)
      return
    }
    const value = this.drafts.get(key)
    if (value === (this.synced.get(key) ?? "")) {
      // The box went back to what the server holds: nothing to send, and a write that crossed it stands.
      const held = this.held.get(key)
      this.held.delete(key)
      if (held) this.take(held)
      return
    }
    this.inFlight.add(key)
    let sent: SharedDraft | undefined
    try {
      const ifAbsent = this.restoring.delete(key)
      sent = await this.api().setSharedDraft(ifAbsent ? { key, value, origin: this.origin, ifAbsent } : { key, value, origin: this.origin })
    } catch {
      // Not sent: the next edit, or the next reconnect, tries again.
    } finally {
      this.inFlight.delete(key)
    }
    if (sent) {
      this.synced.set(key, sent.value)
      this.seen.set(key, Math.max(this.seen.get(key) ?? 0, sent.updatedAt))
      // A restore the server refused: another device wrote this box first, and its value stands here too.
      // A push that arrived while the refusal was on its way back (the other device sending, say) is newer still.
      if (sent.origin !== this.origin && !this.timers.has(key) && this.drafts.get(key) === value) {
        const held = this.held.get(key)
        this.held.delete(key)
        this.take(held && held.updatedAt > sent.updatedAt ? held : sent)
        return
      }
      // The box moved on while this write was out (a send cleared it, say) and nothing is queued: send that too.
      if (!this.timers.has(key) && this.drafts.get(key) !== sent.value) {
        this.held.delete(key)
        this.schedule(key, 0)
        return
      }
    }
    const held = this.held.get(key)
    if (!held || this.busy(key)) return
    this.held.delete(key)
    if (!sent || held.updatedAt > sent.updatedAt) this.take(held)
  }
}

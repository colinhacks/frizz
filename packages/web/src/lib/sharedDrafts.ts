import type { SetSharedDraftInput, SharedDraft } from "@frizz/shared"
import type { DraftStore } from "./drafts.ts"

// THE NEW-THREAD BOX, THE SAME ON EVERY DEVICE. Drafts live in each browser's localStorage (drafts.ts), and
// that alone kept the phone's words on the phone. The new-thread box's draft (`dispatch:` keys) is also held
// by the server (server shared-drafts.ts): this page sends each edit there, and every other page hears it
// over its socket and puts it in its own box. The case it is for: attach screenshots on the phone, then type
// the prompt around them on the desktop. An attachment is a path in the draft, so it travels with the text.
//
// Three rules keep two devices from fighting over one box:
//  - AN EDIT HERE BEATS A WRITE FROM ELSEWHERE THAT CROSSES IT. While this page has an edit waiting to go or
//    on its way, another device's value is held, and taken only if the server dated it after this page's own.
//  - A PAGE IGNORES ITS OWN ECHO, by the `origin` it sent.
//  - ON (RE)CONNECT THE NEWER COPY WINS. A box edited since it last matched the server is sent; one that
//    still matched takes the server's; a page that never synced compares its own `touchedAt` with the
//    server's time. A server that restarted holds nothing, and gets each page's copy back.

/** The edits of one burst of typing go as one write. */
export const SHARED_DRAFT_SEND_DELAY_MS = 250

export const isSharedDraftKey = (key: string): boolean => key.startsWith("dispatch:")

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
  ) {}

  start(): void {
    if (this.unsubscribe) return
    this.unsubscribe = this.drafts.subscribe(() => this.localChanged())
    void this.reconcile()
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  /** Read the server's drafts and settle each key with this page's copy. Run on start and on every reconnect. */
  reconcile(): Promise<void> {
    this.reconciling ??= this.readAndSettle().finally(() => { this.reconciling = null })
    return this.reconciling
  }

  /** A `dispatch-draft` event from the socket. */
  receive(draft: SharedDraft): void {
    if (!isSharedDraftKey(draft.key)) return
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
      const known = this.synced.get(key)
      const editedHere = known !== undefined ? mine !== known : !server || (local?.touchedAt ?? 0) > server.updatedAt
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
    if (this.drafts.get(draft.key) === draft.value) return
    this.applying = true
    try {
      this.drafts.set(draft.key, draft.value)
    } finally {
      this.applying = false
    }
  }

  private localChanged(): void {
    if (this.applying || !this.ready) return
    for (const key of new Set([...this.localKeys(), ...this.synced.keys()])) {
      if (this.drafts.get(key) !== (this.synced.get(key) ?? "")) this.schedule(key, this.delayMs)
    }
  }

  private schedule(key: string, delay: number): void {
    const pending = this.timers.get(key)
    if (pending) clearTimeout(pending)
    this.timers.set(key, setTimeout(() => void this.send(key), delay))
  }

  private async send(key: string): Promise<void> {
    this.timers.delete(key)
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
      sent = await this.api().setSharedDraft({ key, value, origin: this.origin })
    } catch {
      // Not sent: the next edit, or the next reconnect, tries again.
    } finally {
      this.inFlight.delete(key)
    }
    if (sent) {
      this.synced.set(key, sent.value)
      this.seen.set(key, Math.max(this.seen.get(key) ?? 0, sent.updatedAt))
    }
    const held = this.held.get(key)
    if (!held || this.busy(key)) return
    this.held.delete(key)
    if (!sent || held.updatedAt > sent.updatedAt) this.take(held)
  }
}

import assert from "node:assert/strict"
import test from "node:test"
import type { SetSharedDraftInput } from "@frizz/shared"
import { SharedDraftStore } from "../../../server/src/shared-drafts.ts"
import { adoptOldDispatchProject, DraftStore, draftKey } from "./drafts.ts"
import { browserDraftOrigin, isSharedDraftKey, SharedDraftSync } from "./sharedDrafts.ts"

class MemoryStorage {
  values = new Map<string, string>()
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, value) }
}

// The server's own store behind a stand-in for its socket push: every page hears each write once the
// write's answer is on its way back. Its clock follows the wall clock a browser dates its drafts by, as the
// real server's does. `restart` forgets everything, as a real restart does.
class FakeServer {
  clock = Date.now()
  pages: SharedDraftSync[] = []
  writes: SetSharedDraftInput[] = []
  /** While set, each write's answer waits for it: an acknowledgement on a slow link. */
  slow: Promise<void> | null = null
  /** While set, pushes wait here until `deliver` hands them on, in order: a socket behind its requests. */
  queued: (() => void)[] | null = null
  deliver(count: number): void {
    for (const push of this.queued?.splice(0, count) ?? []) push()
  }
  store = this.fresh()
  api = {
    sharedDrafts: async () => this.store.list(),
    setSharedDraft: async (input: SetSharedDraftInput) => {
      this.writes.push(input)
      this.clock = Math.max(this.clock + 1, Date.now())
      const draft = this.store.set(input.key, input.value, input.origin, input.editedAt)
      if (this.slow) await this.slow
      return draft
    },
  }
  private fresh(): SharedDraftStore {
    const store = new SharedDraftStore(() => this.clock)
    store.subscribe((draft) => {
      const push = () => { for (const page of this.pages) page.receive(draft) }
      if (this.queued) this.queued.push(push)
      else queueMicrotask(push)
    })
    return store
  }
  restart(): void {
    this.store = this.fresh()
  }
  page(origin: string, drafts = new DraftStore(new MemoryStorage()), delay = 0, maxWait = 1000) {
    const sync = new SharedDraftSync(drafts, () => this.api, origin, delay, maxWait)
    this.pages.push(sync)
    return { drafts, sync }
  }
}

const KEY = "dispatch:%2Frepo:new"
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** A browser whose only draft is `value`, last typed `ageMs` ago. */
function storedDraft(value: string, ageMs: number): DraftStore {
  const storage = new MemoryStorage()
  storage.setItem("frizz-drafts:v1", JSON.stringify({ version: 1, entries: { [KEY]: { value, touchedAt: Date.now() - ageMs } } }))
  return new DraftStore(storage)
}
const DAYS = 86_400_000

test("a tab's late echo never writes over what was typed since in another tab of the same browser", async () => {
  const server = new FakeServer()
  const storage = new MemoryStorage()
  let minted = 0
  const tab = () => server.page(browserDraftOrigin(storage, () => `browser-${++minted}`), new DraftStore(storage))
  const typing = tab()
  const other = tab()
  assert.equal(typing.sync.origin, other.sync.origin, "every tab of one browser sends under one origin")
  typing.sync.start()
  other.sync.start()
  await settle()

  server.queued = []
  typing.drafts.set(KEY, "hel")
  await settle()
  typing.drafts.set(KEY, "hello")
  await settle()
  server.deliver(1) // the push of "hel" reaches the other tab after "hello" was typed
  typing.drafts.refresh() // the storage event the other tab's write would send the typing one
  assert.equal(typing.drafts.get(KEY), "hello")
  server.deliver(1)
  assert.equal(server.store.list().find((d) => d.key === KEY)?.value, "hello")
})

test("an edit on one device shows up in the other device's new-thread box", async () => {
  const server = new FakeServer()
  const phone = server.page("phone")
  const desktop = server.page("desktop")
  phone.sync.start()
  desktop.sync.start()
  await settle()

  phone.drafts.set(KEY, "\n/Users/me/.frizz/attachments/shot.png")
  await settle()
  assert.equal(desktop.drafts.get(KEY), "\n/Users/me/.frizz/attachments/shot.png")

  desktop.drafts.set(KEY, "Fix the header\n/Users/me/.frizz/attachments/shot.png")
  await settle()
  assert.equal(phone.drafts.get(KEY), "Fix the header\n/Users/me/.frizz/attachments/shot.png")

  // A send clears the box, and the clear travels too, so the phone cannot send the same words again.
  desktop.drafts.set(KEY, "")
  await settle()
  assert.equal(phone.drafts.get(KEY), "")
})

test("a thread's box, its pending inline comments and a half-typed answer all reach the other device", async () => {
  const server = new FakeServer()
  const phone = server.page("phone")
  const desktop = server.page("desktop")
  phone.sync.start()
  desktop.sync.start()
  await settle()
  const typed = {
    "followup:%2Frepo:fix-auth:s1": "Also check the phone layout",
    "adopt:%2Frepo:outside": "Take this one over",
    "comments:%2Frepo:fix-auth": '[{"quote":"the header","note":"too tall"}]',
    "question:%2Frepo:fix-auth:q1:root": "an answer started on the phone",
    "question:%2Frepo:fix-auth:q1:root:picks": "1",
    "answer:%2Frepo:fix-auth:s1:m7:0": "an answer to a question in a message",
    "interaction:%2Frepo:p1:fix-auth:s1:0:i3:notes": "a note for the agent's prompt",
  }
  for (const [key, value] of Object.entries(typed)) phone.drafts.set(key, value)
  await settle()
  for (const [key, value] of Object.entries(typed)) assert.equal(desktop.drafts.get(key), value, key)
  // A send, or an answer going in, clears the box on every device.
  desktop.drafts.set("followup:%2Frepo:fix-auth:s1", "")
  desktop.drafts.set("question:%2Frepo:fix-auth:q1:root", "")
  await settle()
  assert.equal(phone.drafts.get("followup:%2Frepo:fix-auth:s1"), "")
  assert.equal(phone.drafts.get("question:%2Frepo:fix-auth:q1:root"), "")
})

test("the new-thread box's project follows its words, and one remembered before it was shared yields to one picked since", async () => {
  const server = new FakeServer()
  const PICK = draftKey.dispatchProject()
  const remembering = (slug: string) => {
    const drafts = new DraftStore(new MemoryStorage())
    adoptOldDispatchProject(drafts, { getItem: () => slug })
    return drafts
  }
  // Only the phone had ever picked: the desktop, which fell back to the first project, takes it.
  const phone = server.page("phone", remembering("billing"))
  const desktop = server.page("desktop")
  phone.sync.start()
  await settle()
  desktop.sync.start()
  await settle()
  assert.equal(desktop.drafts.get(PICK), "billing")

  desktop.drafts.set(PICK, "docs-site")
  await settle()
  assert.equal(phone.drafts.get(PICK), "docs-site")

  const tablet = server.page("tablet", remembering("acme-web"))
  tablet.sync.start()
  await settle()
  assert.deepEqual([tablet, phone, desktop].map((page) => page.drafts.get(PICK)), ["docs-site", "docs-site", "docs-site"])
})

test("every draft a page keeps is shared between devices", () => {
  // A new kind of draft that stays on one device is the bug this feature exists to end: add it to
  // SHARED_DRAFT_KEY in @frizz/shared (and nothing secret ever belongs in a draft).
  for (const [kind, make] of Object.entries(draftKey) as Array<[string, (...args: string[]) => string]>) {
    const key = make(...Array.from({ length: Math.max(make.length, 7) }, (_, i) => `x${i}`))
    assert.ok(isSharedDraftKey(key), `${kind} drafts (${key}) stay on one device`)
  }
})

test("a page that may not write drafts takes them and sends none, then sends what it holds once it may", async () => {
  const server = new FakeServer()
  const desktop = server.page("desktop")
  const phone = server.page("phone")
  phone.sync.setWritable(false)
  desktop.sync.start()
  phone.sync.start()
  await settle()
  desktop.drafts.set(KEY, "from the desktop")
  await settle()
  assert.equal(phone.drafts.get(KEY), "from the desktop")
  const picks = "question:%2Frepo:fix-auth:q1:root:picks"
  phone.drafts.set(picks, "1")
  await wait(20)
  assert.deepEqual(server.writes.map((w) => w.origin), ["desktop"], "the limited page wrote nothing")
  phone.sync.setWritable(true)
  await settle()
  await settle()
  assert.equal(desktop.drafts.get(picks), "1")
})

test("a page that never started sharing neither reads, takes nor sends drafts", async () => {
  const server = new FakeServer()
  let reads = 0
  const read = server.api.sharedDrafts
  server.api.sharedDrafts = async () => { reads++; return read() }
  const idle = server.page("idle", storedDraft("mine", 1000))
  await idle.sync.reconcile() // a socket's hello
  idle.sync.receive({ key: KEY, value: "pushed", updatedAt: 5, origin: "phone" })
  idle.drafts.set(KEY, "typed")
  await settle()
  assert.equal(reads, 0)
  assert.equal(idle.drafts.get(KEY), "typed")
  assert.deepEqual(server.writes, [])
})

test("a restore after a restart does not undo a send another device made meanwhile", async () => {
  const server = new FakeServer()
  const desktop = server.page("desktop")
  desktop.sync.start()
  await settle()
  desktop.drafts.set(KEY, "the prompt")
  await settle()

  server.restart()
  const list = server.api.sharedDrafts
  let read!: () => void
  const readDone = new Promise<void>((resolve) => { read = resolve })
  server.api.sharedDrafts = async () => { const rows = await list(); read(); return rows }
  const restore = desktop.sync.reconcile() // reads an empty server…
  await readDone
  // …and before its copy lands, the phone sends the prompt, which clears the box.
  server.clock++
  server.store.set(KEY, "", "phone")
  await restore
  await settle()
  server.api.sharedDrafts = list
  assert.equal(server.store.list()[0]?.value, "", "the phone's clear stands")
  assert.equal(desktop.drafts.get(KEY), "", "and the desktop takes it, so the prompt cannot be sent twice")
})

test("a refused restore whose answer arrives after the other device's next write takes the newer one", async () => {
  const server = new FakeServer()
  const desktop = server.page("desktop")
  desktop.sync.start()
  await settle()
  desktop.drafts.set(KEY, "older words")
  await settle()

  server.restart()
  // The desktop reads an empty server and hands its copy back; the phone's newer words land just ahead of
  // that copy, so it is refused, and the answer (the phone's words) is slow to come back.
  const write = server.api.setSharedDraft
  server.api.setSharedDraft = async (input) => {
    if (input.editedAt !== undefined) {
      server.clock++
      server.store.set(KEY, "the phone's newer words", "phone")
    }
    return write(input)
  }
  let release!: () => void
  server.slow = new Promise<void>((resolve) => { release = resolve })
  const restore = desktop.sync.reconcile()
  await settle()
  server.api.setSharedDraft = write
  assert.equal(server.writes.at(-1)?.editedAt !== undefined, true, "the desktop's copy is out")
  // The phone sends, which clears the box, and the clear is pushed to the desktop before its answer lands.
  server.clock++
  server.store.set(KEY, "", "phone")
  await settle()
  server.slow = null
  release()
  await restore
  await settle()
  await settle()
  assert.equal(desktop.drafts.get(KEY), "", "the clear stands over the slower answer")
})

test("an open page hands its draft back to a server that restarted, unless the new server holds a clear", async () => {
  const server = new FakeServer()
  const desktop = server.page("desktop")
  desktop.sync.start()
  await settle()
  desktop.drafts.set(KEY, "kept across the restart")
  await settle()

  server.restart() // the same open page, a new server holding nothing
  await desktop.sync.reconcile()
  await settle()
  assert.equal(server.store.list()[0]?.value, "kept across the restart")

  // Another device cleared the box on the new server before this page reconnected: the clear stands.
  server.clock++
  server.store.set(KEY, "", "phone")
  await desktop.sync.reconcile()
  await settle()
  assert.equal(desktop.drafts.get(KEY), "")
})

test("a page opened later takes the server's newer draft, and hands back its own when the server has none", async () => {
  const server = new FakeServer()
  const phone = server.page("phone")
  phone.sync.start()
  await settle()
  phone.drafts.set(KEY, "from the phone")
  await settle()

  // Typed long ago on the desktop, before the phone's words.
  const desktop = server.page("desktop", storedDraft("stale", 3 * DAYS))
  desktop.sync.start()
  await settle()
  assert.equal(desktop.drafts.get(KEY), "from the phone")

  // A restarted server holds nothing: a page opened after it puts its copy back.
  server.restart()
  const again = server.page("desktop-2", desktop.drafts)
  again.sync.start()
  await settle()
  assert.equal(server.store.list()[0]?.value, "from the phone")
})

test("after a restart, a page that was away for days cannot put its old words over a newer draft, whichever comes back first", async () => {
  for (const first of ["desktop", "phone"] as const) {
    const server = new FakeServer()
    const desktop = server.page("desktop")
    desktop.sync.start()
    await settle()
    desktop.drafts.set(KEY, "the prompt typed ten minutes ago")
    await settle()

    server.restart()
    const phone = server.page("phone", storedDraft("a draft from days ago", 3 * DAYS))
    if (first === "desktop") {
      await desktop.sync.reconcile()
      await settle()
      phone.sync.start()
    } else {
      phone.sync.start()
      await settle()
      await desktop.sync.reconcile()
    }
    await settle()
    await settle()
    assert.equal(desktop.drafts.get(KEY), "the prompt typed ten minutes ago", `${first} back first: the desktop keeps its words`)
    assert.equal(phone.drafts.get(KEY), "the prompt typed ten minutes ago", `${first} back first: the phone takes them`)
    assert.equal(server.store.list()[0]?.value, "the prompt typed ten minutes ago")
  }
})

test("a push that lands before a page's first read does not put older words over the newer draft it saved", async () => {
  const server = new FakeServer()
  server.restart() // holding nothing
  // The desktop opens holding words typed a minute ago, and its first read is slow.
  const drafts = storedDraft("typed on the desktop a minute ago", 60_000)
  let read!: () => void
  const readGate = new Promise<void>((resolve) => { read = resolve })
  const api = { ...server.api, sharedDrafts: async () => { await readGate; return server.store.list() } }
  const desktop = new SharedDraftSync(drafts, () => api, "desktop", 0)
  server.pages.push(desktop)
  desktop.start()
  // Meanwhile the phone, away for days, hands back its old copy, and the push reaches the desktop first.
  const phone = server.page("phone", storedDraft("a draft from days ago", 3 * DAYS))
  phone.sync.start()
  await settle()
  read()
  await settle()
  await settle()
  assert.equal(drafts.get(KEY), "typed on the desktop a minute ago")
  assert.equal(phone.drafts.get(KEY), "typed on the desktop a minute ago")
})

test("after a restart the newest of three devices' copies stands, whatever order they come back in", async () => {
  const server = new FakeServer()
  const oldest = server.page("oldest", storedDraft("three days old", 3 * DAYS))
  const middle = server.page("middle", storedDraft("two days old", 2 * DAYS))
  const newest = server.page("newest", storedDraft("one day old", DAYS))
  for (const page of [oldest, middle, newest]) {
    page.sync.start()
    await settle()
  }
  await settle()
  assert.equal(server.store.list()[0]?.value, "one day old")
  for (const page of [oldest, middle, newest]) assert.equal(page.drafts.get(KEY), "one day old")
})

test("a tab that took its sibling's words through storage while offline does not send them over newer ones", async () => {
  const server = new FakeServer()
  const storage = new MemoryStorage()
  const typed = server.page("tab-1", new DraftStore(storage))
  const other = server.page("tab-2", new DraftStore(storage))
  const phone = server.page("phone")
  for (const page of [typed, other, phone]) page.sync.start()
  await settle()
  phone.drafts.set(KEY, "words every page has")
  await settle()
  assert.equal(other.drafts.get(KEY), "words every page has")
  // tab-2's socket is down. tab-1 types and sends; tab-2 hears the words only through storage.
  server.pages = server.pages.filter((page) => page !== other.sync)
  typed.drafts.set(KEY, "tab one's words")
  other.drafts.refresh()
  await settle()
  // tab-1 closes, and the phone types newer words that tab-2 never hears.
  typed.sync.stop()
  server.pages = server.pages.filter((page) => page !== typed.sync)
  await wait(5)
  phone.drafts.set(KEY, "the phone's newer words")
  await settle()
  // tab-2 reconnects.
  server.pages.push(other.sync)
  await other.sync.reconcile()
  await settle()
  await settle()
  assert.equal(server.store.list()[0]?.value, "the phone's newer words")
  assert.equal(phone.drafts.get(KEY), "the phone's newer words")
  assert.equal(other.drafts.get(KEY), "the phone's newer words")
})

test("words a tab took from another device keep that device's date, so a sibling tab weighs them right", async () => {
  const server = new FakeServer()
  const storage = new MemoryStorage()
  const first = server.page("tab-1", new DraftStore(storage))
  const sibling = server.page("tab-2", new DraftStore(storage))
  first.sync.start()
  sibling.sync.start()
  await settle()
  // A device away for three days hands its copy back to an empty server. Only tab-1 hears it; tab-2's socket
  // is down and it gets the words through storage.
  server.pages = server.pages.filter((page) => page !== sibling.sync)
  await server.api.setSharedDraft({ key: KEY, value: "three days old", origin: "away", editedAt: Date.now() - 3 * DAYS })
  await settle()
  sibling.drafts.refresh()
  assert.equal(sibling.drafts.get(KEY), "three days old")
  // tab-1 closes, tab-2 reconnects, and a device away for only one day hands back its newer copy.
  first.sync.stop()
  server.pages = server.pages.filter((page) => page !== first.sync)
  server.pages.push(sibling.sync)
  await server.api.setSharedDraft({ key: KEY, value: "one day old", origin: "away-less", editedAt: Date.now() - DAYS })
  await settle()
  await settle()
  assert.equal(server.store.list()[0]?.value, "one day old")
  assert.equal(sibling.drafts.get(KEY), "one day old")
})

test("a prompt sent while the phone was away does not come back from the phone after a restart", async () => {
  for (const first of ["desktop", "phone"] as const) {
    const server = new FakeServer()
    const desktop = server.page("desktop")
    desktop.sync.start()
    await settle()
    desktop.drafts.set(KEY, "already sent")
    await settle()
    desktop.drafts.set(KEY, "") // the send
    await settle()

    server.restart()
    // The phone's page was closed while it held the words, and missed the send.
    const phone = server.page("phone", storedDraft("already sent", 60_000))
    if (first === "desktop") {
      await desktop.sync.reconcile()
      await settle()
      phone.sync.start()
    } else {
      phone.sync.start()
      await settle()
      await desktop.sync.reconcile()
    }
    await settle()
    await settle()
    assert.equal(phone.drafts.get(KEY), "", `${first} back first: the phone's box is cleared`)
    assert.equal(desktop.drafts.get(KEY), "", `${first} back first: the desktop's stays cleared`)
  }
})

test("a send while the box's first write is still on its way clears the other device too", async () => {
  const server = new FakeServer()
  const desktop = server.page("desktop")
  const phone = server.page("phone")
  desktop.sync.start()
  phone.sync.start()
  await settle()
  let release!: () => void
  server.slow = new Promise<void>((resolve) => { release = resolve })
  desktop.drafts.set(KEY, "send me")
  await settle() // the write is out, its answer held back
  desktop.drafts.set(KEY, "") // sent before the answer came
  await settle()
  server.slow = null
  release()
  await settle()
  await settle()
  assert.equal(phone.drafts.get(KEY), "")
  assert.equal(server.store.list()[0]?.value, "")
})

test("a write from another device that crosses an edit here does not undo the edit", async () => {
  const server = new FakeServer()
  const desktop = server.page("desktop")
  desktop.sync.start()
  await settle()
  desktop.drafts.set(KEY, "abc")
  // The phone's older write lands while the desktop's edit is still waiting to go.
  desktop.sync.receive({ key: KEY, value: "phone", updatedAt: 1, origin: "phone" })
  desktop.drafts.set(KEY, "abcd")
  await settle()
  assert.equal(desktop.drafts.get(KEY), "abcd")
  assert.equal(server.store.list()[0]?.value, "abcd")
})

test("a read that crosses a newer push does not roll the box back", async () => {
  const server = new FakeServer()
  const desktop = server.page("desktop")
  desktop.sync.start()
  await settle()
  const phone = server.page("phone")
  phone.sync.start()
  await settle()
  phone.drafts.set(KEY, "older")
  await settle()
  // The desktop asks for the drafts; the phone writes again before the old list reaches it.
  const stale = server.store.list()
  const read = server.api.sharedDrafts
  server.api.sharedDrafts = async () => {
    phone.drafts.set(KEY, "newer")
    await settle()
    return stale
  }
  await desktop.sync.reconcile()
  server.api.sharedDrafts = read
  assert.equal(desktop.drafts.get(KEY), "newer")
})

test("a page ignores its own echo and anything older than what it has seen", async () => {
  const server = new FakeServer()
  const desktop = server.page("desktop")
  desktop.sync.start()
  await settle()
  desktop.drafts.set(KEY, "newer")
  await settle()
  desktop.sync.receive({ key: KEY, value: "older", updatedAt: 2, origin: "phone" })
  desktop.sync.receive({ key: KEY, value: "mine", updatedAt: Number.MAX_SAFE_INTEGER, origin: "desktop" })
  assert.equal(desktop.drafts.get(KEY), "newer")
})

test("only the tab that was typed in sends; the browser's other tabs hear it through storage", async () => {
  const server = new FakeServer()
  const storage = new MemoryStorage()
  const typed = server.page("tab-1", new DraftStore(storage))
  const other = server.page("tab-2", new DraftStore(storage))
  typed.sync.start()
  other.sync.start()
  await settle()
  typed.drafts.set(KEY, "one tab's words")
  other.drafts.refresh() // the `storage` event the browser sends the other tab
  await settle()
  assert.deepEqual(server.writes.map((w) => w.origin), ["tab-1"])
  assert.equal(other.drafts.get(KEY), "one tab's words")
})

test("typing that never pauses still reaches the other device, at most once per max wait", async () => {
  const server = new FakeServer()
  const phone = server.page("phone", undefined, 40, 120)
  const desktop = server.page("desktop", undefined, 40, 120)
  phone.sync.start()
  desktop.sync.start()
  await settle()
  let text = ""
  for (let i = 0; i < 30; i++) {
    text += "a"
    phone.drafts.set(KEY, text)
    await wait(10) // a keystroke every 10ms: never a 40ms pause
  }
  assert.ok(desktop.drafts.get(KEY).length >= 10, `the desktop had ${desktop.drafts.get(KEY).length} characters mid-burst`)
  assert.ok(server.writes.length <= 4, `${server.writes.length} writes in a 300ms burst`)
  await wait(80)
  assert.equal(desktop.drafts.get(KEY), text)
})

test("typing in one box neither holds back another box's draft nor sends before its own pause", async () => {
  const server = new FakeServer()
  const phone = server.page("phone", undefined, 40, 1000)
  phone.sync.start()
  await settle()
  const answer = "question:%2Frepo:fix-auth:q1:root"
  phone.drafts.set(KEY, "new thread")
  for (let i = 0; i < 8; i++) {
    phone.drafts.set(answer, "answer".repeat(i + 1))
    await wait(10)
  }
  // 40ms after the new-thread edit, not after the last answer keystroke; the answer is still mid-burst.
  assert.deepEqual(server.writes.map((w) => w.key), [KEY])
  await wait(60)
  assert.deepEqual(server.writes.map((w) => w.key), [KEY, answer])
  assert.equal(server.writes[1]?.value, "answer".repeat(8))
})

test("a sibling tab reconciling while an earlier write is in flight never deletes newer characters", async () => {
  const server = new FakeServer()
  const storage = new MemoryStorage()
  const origin = browserDraftOrigin(storage, () => "browser-1")
  const typing = server.page(origin, new DraftStore(storage), 40, 1000)
  const other = server.page(origin, new DraftStore(storage), 40, 1000)
  typing.sync.start()
  other.sync.start()
  await settle()

  // Tab 1 types "hel" and pauses long enough to send it, then types "lo" before the server dates "hel".
  typing.drafts.set(KEY, "hel")
  let land!: () => void
  const write = server.api.setSharedDraft
  server.api.setSharedDraft = async (input) => {
    if (input.value === "hel") {
      // User keeps typing while the HTTP POST is on the wire, and the server stamps "hel" AFTER that keystroke.
      typing.drafts.set(KEY, "hello")
      other.drafts.refresh()
      server.clock = Math.max(server.clock, Date.now()) + 10
      const draft = await write(input)
      await new Promise<void>((resolve) => { land = resolve })
      return draft
    }
    return write(input)
  }
  await wait(60)
  // Tab 2 reconciles (tab switch visibilitychange, or background socket reconnect) while server still holds
  // "hel" with updatedAt > local.touchedAt.
  await other.sync.reconcile()
  typing.drafts.refresh()
  assert.equal(typing.drafts.get(KEY), "hello", "reconciling another tab must not roll back newer typing")
  assert.equal(other.drafts.get(KEY), "hello")
  server.api.setSharedDraft = write
  land()
  await wait(80)
  assert.equal(typing.drafts.get(KEY), "hello")
  assert.equal(server.store.list().find((d) => d.key === KEY)?.value, "hello")
})

test("switching to another tab right after sending never resurrects the sent prompt", async () => {
  const server = new FakeServer()
  const storage = new MemoryStorage()
  const origin = browserDraftOrigin(storage, () => "browser-1")
  const sending = server.page(origin, new DraftStore(storage), 40, 1000)
  const other = server.page(origin, new DraftStore(storage), 40, 1000)
  const phone = server.page("phone")
  for (const page of [sending, other, phone]) page.sync.start()
  await settle()

  sending.drafts.set(KEY, "fix the prompt box")
  await wait(60)
  assert.equal(phone.drafts.get(KEY), "fix the prompt box")

  // Hold the clear POST on the wire while the user immediately switches to another tab (reconcile).
  let release!: () => void
  server.slow = new Promise<void>((resolve) => { release = resolve })
  sending.drafts.set(KEY, "")
  other.drafts.refresh()
  await other.sync.reconcile()
  sending.drafts.refresh()
  assert.equal(sending.drafts.get(KEY), "", "the sent prompt stays cleared in the sending tab")
  assert.equal(other.drafts.get(KEY), "", "and in the tab switched to")

  server.slow = null
  release()
  await wait(80)
  assert.equal(phone.drafts.get(KEY), "", "and the clear still reaches the other device")
  assert.equal(server.store.list().find((d) => d.key === KEY)?.value, "")
})

test("clearing a draft in a sibling tab that adopted it from storage still clears the server and other devices", async () => {
  const server = new FakeServer()
  const storage = new MemoryStorage()
  const origin = browserDraftOrigin(storage, () => "browser-1")
  const typed = server.page(origin, new DraftStore(storage))
  const other = server.page(origin, new DraftStore(storage))
  const phone = server.page("phone")
  for (const page of [typed, other, phone]) page.sync.start()
  await settle()

  typed.drafts.set(KEY, "typed in tab 1")
  other.drafts.refresh()
  await settle()
  assert.equal(phone.drafts.get(KEY), "typed in tab 1")

  // Tab 2 adopted the draft through storage (never synced it directly) and now sends/clears it.
  other.drafts.set(KEY, "")
  typed.drafts.refresh()
  await settle()
  assert.equal(server.store.list().find((d) => d.key === KEY)?.value, "", "tab 2's clear reaches the server")
  assert.equal(phone.drafts.get(KEY), "", "and clears the phone")
})

test("clearing or editing a restored draft before the first reconcile finishes is never undone", async () => {
  const server = new FakeServer()
  const phone = server.page("phone")
  phone.sync.start()
  await settle()
  phone.drafts.set(KEY, "from phone")
  await settle()

  // Desktop opens holding that draft, and its initial sharedDrafts read is slow.
  const drafts = storedDraft("from phone", 0)
  let finishRead!: () => void
  const readGate = new Promise<void>((resolve) => { finishRead = resolve })
  const api = { ...server.api, sharedDrafts: async () => { await readGate; return server.store.list() } }
  const desktop = new SharedDraftSync(drafts, () => api, "desktop", 0)
  server.pages.push(desktop)
  desktop.start()

  // Before the initial read finishes, the user hits Enter (clears the box).
  drafts.set(KEY, "")
  await settle()
  finishRead()
  await settle()
  assert.equal(drafts.get(KEY), "", "the initial reconcile must not put back what was just cleared")
  assert.equal(phone.drafts.get(KEY), "", "the clear reached the other device")
})

test("two cold tabs that raced to mint origins stop echoing once the loser adopts the winning origin", async () => {
  const server = new FakeServer()
  const storage = new MemoryStorage()
  const first = server.page("cold-1", new DraftStore(storage))
  const second = server.page("cold-2", new DraftStore(storage))
  first.sync.start()
  second.sync.start()
  await settle()

  // Storage delivered cold-2 as the winner to the first tab.
  first.sync.adoptOrigin("cold-2")
  assert.equal(first.sync.origin, "cold-2")

  server.queued = []
  first.drafts.set(KEY, "hel")
  await settle()
  first.drafts.set(KEY, "hello")
  await settle()
  server.deliver(1) // late echo of "hel" reaches second tab; ignored because first adopted cold-2
  first.drafts.refresh()
  second.drafts.refresh()
  assert.equal(first.drafts.get(KEY), "hello")
  assert.equal(second.drafts.get(KEY), "hello")
  server.deliver(1)
  assert.equal(server.store.list().find((d) => d.key === KEY)?.value, "hello")

  // And typing in the second tab never echoes back over the first tab either.
  second.drafts.set(KEY, "hello w")
  await settle()
  second.drafts.set(KEY, "hello world")
  await settle()
  server.deliver(1)
  second.drafts.refresh()
  first.drafts.refresh()
  assert.equal(second.drafts.get(KEY), "hello world")
  assert.equal(first.drafts.get(KEY), "hello world")
  server.deliver(1)
  assert.equal(server.store.list().find((d) => d.key === KEY)?.value, "hello world")
})

test("a failed write never replaces unsent local words with an older push that crossed it", async () => {
  const server = new FakeServer()
  const desktop = server.page("desktop")
  desktop.sync.start()
  await settle()

  const write = server.api.setSharedDraft
  let failWrite!: () => void
  server.api.setSharedDraft = async () => {
    await new Promise<void>((resolve) => { failWrite = resolve })
    throw new Error("offline")
  }
  desktop.drafts.set(KEY, "unsent local words")
  await settle()
  desktop.sync.receive({ key: KEY, value: "older phone words", updatedAt: 1, origin: "phone" })
  failWrite()
  await settle()
  server.api.setSharedDraft = write
  assert.equal(desktop.drafts.get(KEY), "unsent local words")
})

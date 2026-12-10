import assert from "node:assert/strict"
import test from "node:test"
import type { SetSharedDraftInput, SharedDraft } from "@frizz/shared"
import { DraftStore } from "./drafts.ts"
import { SharedDraftSync } from "./sharedDrafts.ts"

class MemoryStorage {
  values = new Map<string, string>()
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, value) }
}

// A stand-in for the server's store and its socket push: each write is dated after the last, and every
// page hears it once the write's answer is on its way back.
class FakeServer {
  drafts = new Map<string, SharedDraft>()
  pages: SharedDraftSync[] = []
  clock = 1_000
  writes: SetSharedDraftInput[] = []
  api = {
    sharedDrafts: async () => [...this.drafts.values()],
    setSharedDraft: async (input: SetSharedDraftInput) => {
      this.writes.push(input)
      const held = this.drafts.get(input.key)
      if (input.ifAbsent && held) return held
      const draft = { key: input.key, value: input.value, origin: input.origin, updatedAt: ++this.clock }
      this.drafts.set(input.key, draft)
      queueMicrotask(() => { for (const page of this.pages) page.receive(draft) })
      return draft
    },
  }
  page(origin: string, drafts = new DraftStore(new MemoryStorage()), delay = 0, maxWait = 1000) {
    const sync = new SharedDraftSync(drafts, () => this.api, origin, delay, maxWait)
    this.pages.push(sync)
    return { drafts, sync }
  }
}

const KEY = "dispatch:%2Frepo:new"
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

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

test("a thread's prompt box is shared too, and an inline comment or a question's answer is not", async () => {
  const server = new FakeServer()
  const phone = server.page("phone")
  const desktop = server.page("desktop")
  phone.sync.start()
  desktop.sync.start()
  await settle()
  const reply = "followup:%2Frepo:fix-auth:s1"
  phone.drafts.set(reply, "Also check the phone layout")
  phone.drafts.set("adopt:%2Frepo:outside", "Take this one over")
  phone.drafts.set("comments:%2Frepo:fix-auth", "[]")
  phone.drafts.set("question:%2Frepo:fix-auth:q1:0", "an answer")
  await settle()
  assert.equal(desktop.drafts.get(reply), "Also check the phone layout")
  assert.equal(desktop.drafts.get("adopt:%2Frepo:outside"), "Take this one over")
  assert.deepEqual(server.writes.map((w) => w.key).sort(), ["adopt:%2Frepo:outside", reply])
  // A send from the thread clears its box on every device.
  desktop.drafts.set(reply, "")
  await settle()
  assert.equal(phone.drafts.get(reply), "")
})

test("a page opened later takes the server's newer draft, and hands back its own when the server has none", async () => {
  const server = new FakeServer()
  const phone = server.page("phone")
  phone.sync.start()
  await settle()
  phone.drafts.set(KEY, "from the phone")
  await settle()

  // Typed long ago on the desktop, before the phone's words.
  const storage = new MemoryStorage()
  storage.setItem("frizz-drafts:v1", JSON.stringify({ version: 1, entries: { [KEY]: { value: "stale", touchedAt: 5 } } }))
  const desktop = server.page("desktop", new DraftStore(storage))
  desktop.sync.start()
  await settle()
  assert.equal(desktop.drafts.get(KEY), "from the phone")

  // A restarted server holds nothing: the first page to reconnect puts its copy back.
  const restarted = new FakeServer()
  const again = restarted.page("desktop", desktop.drafts)
  again.sync.start()
  await settle()
  assert.equal(restarted.drafts.get(KEY)?.value, "from the phone")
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
  assert.equal(server.drafts.get(KEY)?.value, "abcd")
})

test("a page ignores its own echo and anything older than what it has seen", async () => {
  const server = new FakeServer()
  const desktop = server.page("desktop")
  desktop.sync.start()
  await settle()
  desktop.drafts.set(KEY, "newer")
  await settle()
  desktop.sync.receive({ key: KEY, value: "older", updatedAt: 2, origin: "phone" })
  desktop.sync.receive({ key: KEY, value: "mine", updatedAt: 99_999, origin: "desktop" })
  assert.equal(desktop.drafts.get(KEY), "newer")
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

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

test("typing in a box that is not shared neither sends anything nor holds back a shared draft", async () => {
  const server = new FakeServer()
  const phone = server.page("phone", undefined, 40, 1000)
  phone.sync.start()
  await settle()
  phone.drafts.set(KEY, "new thread")
  for (let i = 0; i < 8; i++) {
    phone.drafts.set("question:%2Frepo:fix-auth:q1:0", "answer".repeat(i + 1))
    await wait(10)
  }
  await wait(30) // 40ms after the new-thread edit, not after the last answer keystroke
  assert.deepEqual(server.writes.map((w) => w.value), ["new thread"])
})

test("a send made while the box's first write is still out clears the other device too", async () => {
  const server = new FakeServer()
  let release!: () => void
  const slow = new Promise<void>((resolve) => { release = resolve })
  const setSharedDraft = server.api.setSharedDraft
  let calls = 0
  server.api.setSharedDraft = async (input) => {
    if (calls++ === 0) await slow // the first acknowledgement is late
    return setSharedDraft(input)
  }
  const phone = server.page("phone")
  const desktop = server.page("desktop")
  phone.sync.start()
  desktop.sync.start()
  await settle()
  phone.drafts.set(KEY, "Fix the header")
  await settle() // the write is out, unanswered
  phone.drafts.set(KEY, "") // the prompt is sent, and the box cleared
  await settle()
  release()
  await settle()
  await settle()
  assert.equal(server.drafts.get(KEY)?.value, "", "the clear followed the late write")
  assert.equal(desktop.drafts.get(KEY), "", "so the desktop cannot send the same words again")
})

test("an open page hands its draft back to a server that restarted, unless the new server holds a clear", async () => {
  let server = new FakeServer()
  const drafts = new DraftStore(new MemoryStorage())
  const sync = new SharedDraftSync(drafts, () => server.api, "desktop", 0)
  server.pages.push(sync)
  sync.start()
  await settle()
  drafts.set(KEY, "kept across the restart")
  await settle()
  assert.equal(server.drafts.get(KEY)?.value, "kept across the restart")

  server = new FakeServer() // the same open page, a new server holding nothing
  server.pages.push(sync)
  await sync.reconcile()
  await settle()
  assert.equal(server.drafts.get(KEY)?.value, "kept across the restart")

  // Another device cleared the box on the new server before this page reconnected: the clear stands.
  server.drafts.set(KEY, { key: KEY, value: "", updatedAt: ++server.clock, origin: "phone" })
  await sync.reconcile()
  await settle()
  assert.equal(drafts.get(KEY), "")
})

test("a restore after a restart does not undo a send another device made meanwhile", async () => {
  let server = new FakeServer()
  const desktopDrafts = new DraftStore(new MemoryStorage())
  const desktop = new SharedDraftSync(desktopDrafts, () => server.api, "desktop", 0)
  server.pages.push(desktop)
  desktop.start()
  await settle()
  desktopDrafts.set(KEY, "the prompt")
  await settle()

  server = new FakeServer() // restarted, holding nothing
  server.pages.push(desktop)
  const list = server.api.sharedDrafts
  let read!: () => void
  const readDone = new Promise<void>((resolve) => { read = resolve })
  server.api.sharedDrafts = async () => { const rows = await list(); read(); return rows }
  const restore = desktop.reconcile() // reads an empty server…
  await readDone
  // …and before its restore lands, the phone sends the prompt, which clears the box.
  server.drafts.set(KEY, { key: KEY, value: "", updatedAt: ++server.clock, origin: "phone" })
  await restore
  await settle()
  assert.equal(server.drafts.get(KEY)?.value, "", "the phone's clear stands")
  assert.equal(desktopDrafts.get(KEY), "", "and the desktop takes it, so the prompt cannot be sent twice")
})

test("a page that never started sharing neither reads nor takes drafts", async () => {
  const server = new FakeServer()
  let reads = 0
  server.api.sharedDrafts = async () => { reads++; return [] }
  const idle = server.page("idle")
  await idle.sync.reconcile()
  idle.sync.receive({ key: KEY, value: "pushed", updatedAt: 5, origin: "phone" })
  assert.equal(reads, 0)
  assert.equal(idle.drafts.get(KEY), "")
})

test("a refused restore whose answer arrives after the other device's next write takes the newer one", async () => {
  let server = new FakeServer()
  const desktopDrafts = new DraftStore(new MemoryStorage())
  const desktop = new SharedDraftSync(desktopDrafts, () => server.api, "desktop", 0)
  server.pages.push(desktop)
  desktop.start()
  await settle()
  desktopDrafts.set(KEY, "the prompt")
  await settle()

  server = new FakeServer() // restarted, holding nothing
  server.pages.push(desktop)
  const list = server.api.sharedDrafts
  let read!: () => void
  const readDone = new Promise<void>((resolve) => { read = resolve })
  server.api.sharedDrafts = async () => { const rows = await list(); read(); return rows }
  const set = server.api.setSharedDraft
  let answer!: () => void
  const answered = new Promise<void>((resolve) => { answer = resolve })
  server.api.setSharedDraft = async (input) => { const row = await set(input); await answered; return row }
  const restore = desktop.reconcile()
  await readDone
  // The phone wrote first, so the restore is refused and answered with the phone's row…
  const phoneRow = { key: KEY, value: "the prompt, edited", updatedAt: ++server.clock, origin: "phone" }
  server.drafts.set(KEY, phoneRow)
  await restore
  await settle()
  // …but before that answer arrives, the phone sends, and its clear reaches the desktop first.
  desktop.receive({ key: KEY, value: "", updatedAt: ++server.clock, origin: "phone" })
  answer()
  await settle()
  assert.equal(desktopDrafts.get(KEY), "", "the newer clear wins over the older refusal")
})

import assert from "node:assert/strict"
import test from "node:test"
import { adoptOldDispatchProject, DRAFT_STORAGE_KEY, DRAFT_TTL_MS, DraftStore, draftKey, draftStore, mergeIntoDraft, parseDraftSnapshot } from "./drafts.ts"

class MemoryStorage {
  values = new Map<string, string>()
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, value) }
  removeItem(key: string) { this.values.delete(key) }
}

test("draft snapshot rejects corrupt, old and oversized schema entries", () => {
  assert.deepEqual(parseDraftSnapshot("{"), { version: 1, entries: {} })
  assert.deepEqual(parseDraftSnapshot(JSON.stringify({ version: 0, entries: { a: { value: "x", touchedAt: 1 } } })), { version: 1, entries: {} })
  const huge = "x".repeat(513 * 1024)
  assert.deepEqual(parseDraftSnapshot(JSON.stringify({ version: 1, entries: { a: { value: huge, touchedAt: 1 } } })), { version: 1, entries: {} })
})

test("typing across the persistence boundary never blanks the live controlled draft", () => {
  const storage = new MemoryStorage()
  const drafts = new DraftStore(storage)
  const key = "long"
  const atLimit = "x".repeat(512 * 1024)
  const overLimit = `${atLimit}y`
  drafts.set(key, atLimit)
  assert.equal(drafts.get(key), atLimit)
  drafts.set(key, overLimit)
  assert.equal(drafts.get(key), overLimit, "the current tab retains the exact over-limit text")
  assert.equal(new DraftStore(storage).get(key), "", "the bounded reload snapshot omits only the unpersistable value")
})

test("the stored snapshot keeps the newest drafts that fit in 2MB, skipping one that does not for older ones that do", () => {
  const storage = new MemoryStorage()
  const drafts = new DraftStore(storage)
  // Multibyte text, quotes and newlines, so the size counts JSON escapes and UTF-8 bytes, not characters.
  const chunk = (n: number) => `é"\n`.repeat(n)
  // Oldest first. `touchedAt` is the clock, so a write per millisecond keeps the order unambiguous.
  const writes: [string, string][] = [
    ["small-old", chunk(10)],
    ...Array.from({ length: 6 }, (_, i): [string, string] => [`big-${i}`, chunk(85_000)]),
    ["small-new", chunk(10)],
  ]
  let now = 1_000_000
  const realNow = Date.now
  Date.now = () => now
  try {
    for (const [key, value] of writes) { now += 1; drafts.set(key, value) }
  } finally { Date.now = realNow }

  const raw = storage.getItem(DRAFT_STORAGE_KEY)!
  assert.ok(new TextEncoder().encode(raw).byteLength <= 2 * 1024 * 1024)
  // The reference: grow the snapshot newest first, serializing the whole of it after each entry.
  const reference: Record<string, { value: string; touchedAt: number }> = {}
  for (const [key, entry] of Object.entries(drafts.getSnapshot().entries).sort((a, b) => b[1].touchedAt - a[1].touchedAt)) {
    reference[key] = entry
    if (new TextEncoder().encode(JSON.stringify({ version: 1, entries: reference })).byteLength > 2 * 1024 * 1024) delete reference[key]
  }
  assert.deepEqual(Object.keys(JSON.parse(raw).entries), Object.keys(reference))
  assert.ok(!(JSON.parse(raw).entries["big-0"]), "the oldest big draft is the one that does not fit")
  assert.ok(JSON.parse(raw).entries["small-old"], "an older draft that still fits is kept past it")
  assert.equal(drafts.get("big-0"), chunk(85_000), "and the tab itself still holds the draft it could not store")
})

test("the stored snapshot fills 2MB to the byte: a draft that ends exactly on the limit is kept, one byte more and it is not", () => {
  const limit = 2 * 1024 * 1024
  const size = (text: string) => new TextEncoder().encode(text).byteLength
  // Keys and values JSON escapes (a quote, a control character, a newline), multibyte text, an emoji and
  // lone surrogates, which JSON.stringify writes as six-byte `\udXXX` escapes.
  const keys = ["oldest\n", "é-key", "lone\ud800", "ctl\u0001\"k\"", "newest"]
  const head = `é"\n\u0007\udc00😀`
  const fill = (pad: number) => {
    const storage = new MemoryStorage()
    const drafts = new DraftStore(storage)
    let now = 1_700_000_000_000
    const realNow = Date.now
    Date.now = () => now
    try {
      keys.forEach((key, i) => { now += 1; drafts.set(key, head + "x".repeat(400_000 + (i === 0 ? pad : 0))) })
    } finally { Date.now = realNow }
    const raw = storage.getItem(DRAFT_STORAGE_KEY)!
    return { raw, stored: Object.keys(JSON.parse(raw).entries), whole: size(JSON.stringify({ version: 1, entries: drafts.getSnapshot().entries })) }
  }
  // Every draft stored, sized by serializing the whole snapshot: the oldest draft grows by exactly the room left.
  const pad = limit - fill(0).whole

  const exact = fill(pad)
  assert.equal(exact.whole, limit)
  assert.deepEqual(exact.stored.sort(), [...keys].sort(), "a snapshot of exactly 2MB stores every draft")
  assert.equal(size(exact.raw), limit)

  const over = fill(pad + 1)
  assert.deepEqual(over.stored.sort(), keys.slice(1).sort(), "one byte over, the oldest draft is the one left out")
})

test("drafts hydrate, clear, evict older values, and remain project/session isolated", () => {
  const storage = new MemoryStorage()
  const first = new DraftStore(storage)
  const a = draftKey.followUp("/one", "thread", "session-a")
  const b = draftKey.followUp("/one", "thread", "session-b")
  const otherProject = draftKey.followUp("/two", "thread", "session-a")
  first.set(a, "keep me")
  first.set(b, "other session")
  first.set(otherProject, "other project")
  assert.equal(new DraftStore(storage).get(a), "keep me")
  assert.equal(new DraftStore(storage).get(b), "other session")
  assert.equal(new DraftStore(storage).get(otherProject), "other project")
  first.clear(a)
  assert.equal(new DraftStore(storage).get(a), "")
  for (let i = 0; i < 100; i++) first.set(`k${i}`, String(i))
  const parsed = JSON.parse(storage.getItem(DRAFT_STORAGE_KEY)!) as { entries: Record<string, unknown> }
  assert.ok(Object.keys(parsed.entries).length <= 80)
})

// TWO STORES OVER ONE STORAGE ARE TWO TABS. The queue card in one and the thread's /full page in the
// other are the same prompt box, and before drafts were shared the second tab opened on an empty one.
test("a draft typed in one tab is in a tab opened after it, and reaches one already open", () => {
  const storage = new MemoryStorage()
  const key = draftKey.followUp("/one", "thread", "session")
  const board = new DraftStore(storage)
  const alreadyOpen = new DraftStore(storage)
  let heard = 0
  alreadyOpen.subscribe(() => { heard++ })
  board.set(key, "typed in the queue card")
  assert.equal(new DraftStore(storage).get(key), "typed in the queue card", "a tab opened afterwards reads it")
  assert.equal(alreadyOpen.get(key), "", "an open tab holds its own snapshot until the browser tells it")
  alreadyOpen.refresh()
  assert.equal(alreadyOpen.get(key), "typed in the queue card")
  assert.equal(heard, 1)
  alreadyOpen.refresh()
  assert.equal(heard, 1, "nothing new stored, nothing re-rendered")
  // The send empties the box everywhere, not just where Send was pressed.
  board.clear(key)
  alreadyOpen.refresh()
  assert.equal(alreadyOpen.get(key), "")
  assert.equal(heard, 2)
})

// Every write stores the whole snapshot, so a tab that wrote from a stale one would undo the others.
test("a tab that missed the other's write neither erases its draft nor brings back a sent one", () => {
  const storage = new MemoryStorage()
  const mine = draftKey.followUp("/one", "mine", "session")
  const theirs = draftKey.followUp("/one", "theirs", "session")
  const sent = draftKey.followUp("/one", "sent", "session")
  const a = new DraftStore(storage)
  a.set(sent, "about to be sent")
  const b = new DraftStore(storage)
  assert.equal(b.get(sent), "about to be sent")
  a.clear(sent)
  a.set(theirs, "typed in the other tab")
  // No refresh: b writes with whatever it last saw.
  b.set(mine, "typed here")
  const reloaded = new DraftStore(storage)
  assert.equal(reloaded.get(theirs), "typed in the other tab")
  assert.equal(reloaded.get(mine), "typed here")
  assert.equal(reloaded.get(sent), "", "the cleared draft stays cleared")
  assert.equal(b.get(theirs), "typed in the other tab", "and the writing tab caught up as it wrote")
})

test("another tab's write never blanks a value this tab could not store", () => {
  const storage = new MemoryStorage()
  const long = draftKey.followUp("/one", "long", "session")
  const other = draftKey.followUp("/one", "other", "session")
  const a = new DraftStore(storage)
  const b = new DraftStore(storage)
  const overLimit = "x".repeat(512 * 1024 + 1)
  a.set(long, overLimit)
  b.set(other, "short")
  a.refresh()
  assert.equal(a.get(long), overLimit)
  assert.equal(a.get(other), "short")
  // Emptied storage (site data cleared under the page) is not a reason to blank a live box either.
  storage.values.clear()
  b.refresh()
  assert.equal(b.get(other), "short")
})

test("a draft untouched past its lifetime is not read back", () => {
  const storage = new MemoryStorage()
  const now = Date.now()
  storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ version: 1, entries: {
    stale: { value: "from a thread archived long ago", touchedAt: now - DRAFT_TTL_MS - 60_000 },
    recent: { value: "still wanted", touchedAt: now - DRAFT_TTL_MS + 60_000 },
  } }))
  const drafts = new DraftStore(storage)
  assert.equal(drafts.get("stale"), "")
  assert.equal(drafts.get("recent"), "still wanted")
})

test("the new-thread box's project outlives its words' lifetime and any number of newer drafts", () => {
  const storage = new MemoryStorage()
  const pick = draftKey.dispatchProject()
  storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ version: 1, entries: { [pick]: { value: "billing", touchedAt: Date.now() - DRAFT_TTL_MS * 3 } } }))
  const drafts = new DraftStore(storage)
  assert.equal(drafts.get(pick), "billing")
  for (let i = 0; i < 100; i++) drafts.set(`k${i}`, String(i))
  assert.equal(new DraftStore(storage).get(pick), "billing")
})

test("the project a browser remembered under its old key comes over, and never over one picked since", () => {
  const storage = new MemoryStorage()
  const pick = draftKey.dispatchProject()
  storage.setItem("frizz:console-dispatch-project", "billing")
  const drafts = new DraftStore(storage)
  adoptOldDispatchProject(drafts, storage)
  assert.equal(new DraftStore(storage).get(pick), "billing")
  drafts.set(pick, "docs-site")
  adoptOldDispatchProject(drafts, storage)
  assert.equal(drafts.get(pick), "docs-site")
})

// The move out of sessionStorage: what this tab typed before the build that moved them is not lost.
test("a tab's old sessionStorage drafts are folded in once, the newer copy of a key winning", () => {
  const shared = new MemoryStorage()
  const tab = new MemoryStorage()
  const now = Date.now()
  shared.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ version: 1, entries: {
    both: { value: "newer, from another tab", touchedAt: now },
    onlyShared: { value: "shared", touchedAt: now },
  } }))
  tab.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ version: 1, entries: {
    both: { value: "older, from this tab", touchedAt: now - 5_000 },
    onlyTab: { value: "typed before the move", touchedAt: now - 5_000 },
  } }))
  const drafts = new DraftStore(shared, tab)
  assert.equal(drafts.get("onlyTab"), "typed before the move")
  assert.equal(drafts.get("both"), "newer, from another tab")
  assert.equal(drafts.get("onlyShared"), "shared")
  assert.equal(tab.getItem(DRAFT_STORAGE_KEY), null, "the old key is retired")
  assert.equal(new DraftStore(shared).get("onlyTab"), "typed before the move", "and the words are in the shared store")
})

test("interaction keys include epoch so an old session cannot receive a new session draft", () => {
  const oldKey = draftKey.interaction("/project", "project", "thread", "session", 1, "ask", "text")
  const newKey = draftKey.interaction("/project", "project", "thread", "session", 2, "ask", "text")
  assert.notEqual(oldKey, newKey)
})

test("answer drafts use the transcript message identity and session, never a queue position", () => {
  const first = draftKey.answer("/project", "thread", "session-a", "message-a", 0)
  const sameQuestionInDrawer = draftKey.answer("/project", "thread", "session-a", "message-a", 0)
  const reorderedQuestion = draftKey.answer("/project", "thread", "session-a", "message-b", 0)
  const replacementSession = draftKey.answer("/project", "thread", "session-b", "message-a", 0)
  assert.equal(first, sameQuestionInDrawer)
  assert.notEqual(first, reorderedQuestion)
  assert.notEqual(first, replacementSession)
})

// A failed send's words go back into the prompt box WITHOUT displacing what the operator typed since.
// The composer's rollback used to restore only into an EMPTY box, so a failed message was silently
// discarded the moment anything else was in it.
test("mergeIntoDraft never drops either text, and never duplicates the returned one", () => {
  const key = draftKey.followUp("/merge", "thread", "session")
  draftStore.clear(key)
  mergeIntoDraft(key, "the failed steer")
  assert.equal(draftStore.get(key), "the failed steer")
  draftStore.set(key, "typed while it was in flight")
  mergeIntoDraft(key, "the failed steer")
  assert.equal(draftStore.get(key), "the failed steer\n\ntyped while it was in flight")
  mergeIntoDraft(key, "the failed steer")
  assert.equal(draftStore.get(key), "the failed steer\n\ntyped while it was in flight", "a second rollback adds nothing")
  draftStore.clear(key)
})

// Review finding 5 (2026-10-11): the Console names a thread `<project>~<slug>` and its merged board has no
// projectDir, so a reply typed on a Console card was stored as `followup:unresolved-project:billing~fix-auth:…`
// while billing's own /full page reads `followup:<billing dir>:fix-auth:…` — the fullscreen door opened on an
// empty box, and a send there left the old words on the card. A Console surface passes its project's real
// directory (useProjectDir, from its ProjectScope); every thread-scoped kind must then land on the page's key.
test("a Console card's drafts are the project page's drafts: real dir + bare slug, for every kind", () => {
  const dir = "/Users/me/code/billing"
  const pairs: [string, string, string][] = [
    ["followUp", draftKey.followUp(dir, "billing~fix-auth", "s1"), draftKey.followUp(dir, "fix-auth", "s1")],
    ["adopt", draftKey.adopt(dir, "billing~fix-auth"), draftKey.adopt(dir, "fix-auth")],
    ["answer", draftKey.answer(dir, "billing~fix-auth", "s1", "m1", 0), draftKey.answer(dir, "fix-auth", "s1", "m1", 0)],
    ["question", draftKey.question(dir, "billing~fix-auth", "qst_1", "root"), draftKey.question(dir, "fix-auth", "qst_1", "root")],
    ["questionPick", draftKey.questionPick(dir, "billing~fix-auth", "qst_1", "root"), draftKey.questionPick(dir, "fix-auth", "qst_1", "root")],
    ["interaction", draftKey.interaction(dir, "pid", "billing~fix-auth", "s1", 1, "ask", "text"), draftKey.interaction(dir, "pid", "fix-auth", "s1", 1, "ask", "text")],
  ]
  for (const [kind, onConsole, onPage] of pairs) {
    assert.equal(onConsole, onPage, kind)
    assert.ok(!onConsole.includes("~"), `${kind} key carries no Console key: ${onConsole}`)
  }
  // The text typed on one is the text read on the other.
  const storage = new MemoryStorage()
  const consoleTab = new DraftStore(storage)
  consoleTab.set(draftKey.followUp(dir, "billing~fix-auth", "s1"), "typed on the Console card")
  assert.equal(new DraftStore(storage).get(draftKey.followUp(dir, "fix-auth", "s1")), "typed on the Console card")
})

// The negative half: with no directory to go with it a key keeps its project, so two projects' same-named
// threads never meet under `unresolved-project`.
test("a Console key with no project directory keeps its project in the draft key", () => {
  assert.notEqual(draftKey.followUp(undefined, "acme~fix-auth", "s1"), draftKey.followUp(undefined, "billing~fix-auth", "s1"))
  assert.notEqual(draftKey.followUp("", "acme~fix-auth", "s1"), draftKey.followUp("", "fix-auth", "s1"))
  // Two projects' dirs keep their same-named threads apart, as on their own pages.
  assert.notEqual(draftKey.followUp("/code/acme", "acme~fix-auth", "s1"), draftKey.followUp("/code/billing", "billing~fix-auth", "s1"))
})

test("a write that first catches up on another tab's draft emits that catch-up as adopted before its own edit", () => {
  const storage = new MemoryStorage()
  const a = new DraftStore(storage)
  const b = new DraftStore(storage)
  const events: Array<{ adopted: boolean; aVal: string; bVal: string }> = []
  b.subscribe((adopted) => events.push({ adopted, aVal: b.get("k-a"), bVal: b.get("k-b") }))

  a.set("k-a", "typed in tab A")
  // Tab B missed the storage event and now types into a different box.
  b.set("k-b", "typed in tab B")
  assert.deepEqual(events, [
    { adopted: true, aVal: "typed in tab A", bVal: "" },
    { adopted: false, aVal: "typed in tab A", bVal: "typed in tab B" },
  ])
})

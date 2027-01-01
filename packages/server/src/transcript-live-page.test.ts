import { questionAnswerMessage, wakeDeliveryToken, type TranscriptMessage } from "@frizz/shared"
import { test } from "node:test"
import assert from "node:assert/strict"
import fs, { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { createHash } from "node:crypto"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import {
  __clearTranscriptCacheForTests,
  __setTranscriptCacheBudgetForTests,
  catchUpTranscriptFold,
  latestTranscriptWindow,
  latestWindowStart,
  pageProjectedTranscript,
  readEarlierThreadTranscriptPage,
  readLatestThreadTranscriptPage,
  readLatestThreadTranscriptPageRead,
  RECENT_WINDOW,
  recentWindowStart,
  readLatestThreadTranscriptPageWithFiles,
  readLatestThreadFiles,
  projectClaudeTranscript,
  readClaudeTranscriptOpening,
  readLastAssistantText,
  readThreadTranscript,
  sweepIdleTranscriptFolds,
  TRANSCRIPT_FOLD_IDLE_MS,
  transcriptFoldCaughtUp,
  unpackTranscriptCursor,
  warmTranscriptFold,
} from "./transcript.ts"
import { createStorage } from "./storage.ts"
import { captureLogRecords } from "./logging.ts"
import { isHumanTurn, lastHumanTurnIndex } from "../../web/src/lib/messagePresentation.ts"
import type { Project } from "./project.ts"

// What the latest-page read costs on a LIVE transcript: the /ws producer runs it after every append of
// every subscribed working thread, so anything it does over the WHOLE file is paid once per push.

const USER = (text: string) => JSON.stringify({ type: "user", timestamp: "2026-07-10T18:00:00.000Z", message: { role: "user", content: text } })
const ASSISTANT = (id: string, text: string) =>
  JSON.stringify({ type: "assistant", timestamp: "2026-07-10T18:00:01.000Z", message: { id, content: [{ type: "text", text }] } })
// One exchange is two projected messages; 160 of them put the latest window's head past message 0, so
// every page carries a cursor — the case that hashes the transcript.
const exchanges = (from: number, n: number) => {
  const lines: string[] = []
  for (let i = from; i < from + n; i++) lines.push(USER(`user-${i}`), ASSISTANT(`a-${i}`, `assistant-${i} ${"x".repeat(200)}`))
  return lines.map((line) => line + "\n").join("")
}

const steps = (n: number) => Array.from({ length: n }, (_, i) => ASSISTANT(`s-${i}`, `step ${i}`)).join("\n")

function harness() {
  const slug = `-tmp-frizz-live-page-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const logDir = join(homedir(), ".claude", "projects", slug)
  mkdirSync(logDir, { recursive: true })
  // A session id of its own: a reader that finds no file in its bucket searches every bucket under
  // ~/.claude/projects for one of the same name, so a shared "sid" here answers another suite's read.
  const sid = `live-page-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const store = createStorage(join(mkdtempSync(join(tmpdir(), "frizz-live-page-")), "ui.db"), "p")
  store.upsertSession({ slug: "t", session_id: sid, thread_name: "frizz-t", spawned_at: new Date().toISOString(), last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title: null, state: "open", meta: null, seen_at: null, transcript_id: null })
  const project = { cwdSlug: slug } as unknown as Project
  const path = join(logDir, `${sid}.jsonl`)
  return { sid, store, project, path, cleanup: () => rmSync(logDir, { recursive: true, force: true }) }
}

const cursorOf = (cursor: string) => unpackTranscriptCursor(cursor) as { prefixDigest: string; snapshotBytes: number }
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("base64url")

/** Bytes `fs.readSync` returns while `fn` runs — transcript.ts reads every file through it. */
function bytesRead(fn: () => void): number {
  const real = fs.readSync
  let total = 0
  fs.readSync = ((...args: Parameters<typeof fs.readSync>) => {
    const n = (real as (...a: Parameters<typeof fs.readSync>) => number)(...args)
    total += n
    return n
  }) as typeof fs.readSync
  syncBuiltinESMExports()
  try {
    fn()
  } finally {
    fs.readSync = real
    syncBuiltinESMExports()
  }
  return total
}

test("a live transcript's page cursor hashes only the bytes appended since the last read, and still names the whole prefix", () => {
  const h = harness()
  try {
    writeFileSync(h.path, exchanges(0, 160))
    const first = readLatestThreadTranscriptPage(h.project, h.store, "t")
    assert.ok(first.beforeCursor, "160 exchanges put the window head past the start, so the page carries a cursor")
    assert.equal(cursorOf(first.beforeCursor!).prefixDigest, sha256(readFileSync(h.path)))

    for (let round = 0; round < 3; round++) {
      const delta = exchanges(1000 + round, 1)
      appendFileSync(h.path, delta)
      let page!: ReturnType<typeof readLatestThreadTranscriptPage>
      const read = bytesRead(() => { page = readLatestThreadTranscriptPage(h.project, h.store, "t") })
      const whole = readFileSync(h.path)
      const cursor = cursorOf(page.beforeCursor!)
      assert.equal(cursor.snapshotBytes, whole.length)
      assert.equal(cursor.prefixDigest, sha256(whole), `round ${round}: the running digest is the digest of the whole file`)
      // The retained fold reads the delta once and the digest reads it once. It used to re-read the
      // whole file for the digest on every append, because its memo was keyed on the file's length.
      assert.ok(read <= 2 * Buffer.byteLength(delta), `round ${round}: read ${read} bytes for a ${Buffer.byteLength(delta)}-byte append of a ${whole.length}-byte file`)
    }

    // And the cursor it minted pages back exactly as before.
    const latest = readLatestThreadTranscriptPage(h.project, h.store, "t")
    const earlier = readEarlierThreadTranscriptPage(h.project, h.store, "t", latest.beforeCursor!)
    assert.ok(earlier.messages.length > 0)
    const plain = Buffer.from(JSON.stringify(cursorOf(latest.beforeCursor!))).toString("base64url")
    assert.deepEqual(readEarlierThreadTranscriptPage(h.project, h.store, "t", plain), earlier, "a page opened before cursors were packed pages back too")
    assert.ok(latest.beforeCursor!.length < plain.length * 0.7, `${latest.beforeCursor!.length} against ${plain.length}`)
  } finally {
    h.cleanup()
  }
})

test("a transcript rewritten SHORTER in place starts its digest over", () => {
  const h = harness()
  try {
    writeFileSync(h.path, exchanges(0, 170))
    readLatestThreadTranscriptPage(h.project, h.store, "t")
    // Same inode, fewer bytes: the hashed prefix is no longer this file's.
    writeFileSync(h.path, exchanges(500, 160))
    const page = readLatestThreadTranscriptPage(h.project, h.store, "t")
    assert.equal(cursorOf(page.beforeCursor!).prefixDigest, sha256(readFileSync(h.path)))
  } finally {
    h.cleanup()
  }
})

test("a cursor whose prefix changed is still refused — the validation re-reads the prefix it names", () => {
  const h = harness()
  try {
    writeFileSync(h.path, exchanges(0, 160))
    const page = readLatestThreadTranscriptPage(h.project, h.store, "t")
    // Rewrite one byte inside the prefix without changing the length (same inode, same size).
    const bytes = readFileSync(h.path)
    const at = bytes.indexOf("user-3")
    bytes[at] = "U".charCodeAt(0)
    writeFileSync(h.path, bytes)
    assert.throws(() => readEarlierThreadTranscriptPage(h.project, h.store, "t", page.beforeCursor!), /prior transcript bytes changed/)
  } finally {
    h.cleanup()
  }
})

test("latestTranscriptWindow given the head it would compute returns the identical window", () => {
  const all = projectClaudeTranscript(exchanges(0, 450))
  const start = latestWindowStart(all)
  assert.ok(start > 0)
  assert.deepEqual(latestTranscriptWindow(all, start), latestTranscriptWindow(all))
})

test("the recent window pages back into the rest, keeps its head as messages arrive, and is never wider than the latest one", () => {
  const h = harness()
  const texts = (page: { messages: readonly { text: string }[] }) => page.messages.map((m) => m.text)
  const recent = (held: true | string) => {
    const read = readLatestThreadTranscriptPageRead(h.project, h.store, "t")!
    return read.recentPage?.(held) ?? read.page
  }
  try {
    writeFileSync(h.path, exchanges(0, 60))
    const all = texts(readLatestThreadTranscriptPage(h.project, h.store, "t"))
    const first = recent(true)
    assert.deepEqual(texts(first), all.slice(-RECENT_WINDOW.items))
    assert.ok(first.hasEarlier)
    const earlier = readEarlierThreadTranscriptPage(h.project, h.store, "t", first.beforeCursor!)
    assert.deepEqual([...texts(earlier), ...texts(first)], all.slice(-first.messages.length - earlier.messages.length), "nothing between the two pages")

    appendFileSync(h.path, exchanges(60, 5))
    const grown = recent(first.beforeCursor!)
    assert.deepEqual(texts(grown), texts({ messages: readLatestThreadTranscriptPage(h.project, h.store, "t").messages.slice(-first.messages.length - 10) }), "the head stays where it was")
    assert.equal(grown.messages[0].sourceId, first.messages[0].sourceId)

    appendFileSync(h.path, exchanges(65, 200))
    assert.deepEqual(recent(grown.beforeCursor!), readLatestThreadTranscriptPage(h.project, h.store, "t"))

    rmSync(h.path)
    writeFileSync(`${h.path}.new`, exchanges(900, 60))
    fs.renameSync(`${h.path}.new`, h.path)
    assert.equal(recent(first.beforeCursor!).messages.length, RECENT_WINDOW.items, "a cursor from a transcript since replaced holds nothing")
    assert.equal(recent("bm90LWEtY3Vyc29y").messages.length, RECENT_WINDOW.items, "nor does one this server cannot read")

    writeFileSync(h.path, exchanges(0, 3))
    assert.deepEqual(recent(true), readLatestThreadTranscriptPage(h.project, h.store, "t"), "a short thread is whole")
  } finally {
    h.cleanup()
  }
})

test("a recent window cut later shows what a cut of the whole thread shows, background work from before the latest window included", () => {
  const h = harness()
  try {
    const shell = JSON.stringify({ type: "assistant", timestamp: "2026-07-20T00:00:01.000Z", message: { id: "m-bg", content: [{ type: "tool_use", id: "bash-bg", name: "Bash", input: { command: "npx vite", description: "Starting vite", run_in_background: true } }] } })
    writeFileSync(h.path, `${USER("go")}\n${shell}\n${exchanges(0, 250)}`)
    const all = projectClaudeTranscript(fs.readFileSync(h.path, "utf8"))
    const cut = readLatestThreadTranscriptPageRead(h.project, h.store, "t")!.recentPage!(true)
    assert.ok(cut.messages.some((m) => m.tools.some((t) => t.backgroundState === "background")))
    const shown = (messages: readonly TranscriptMessage[]) => messages.map(({ text, tools, at }) => ({ text, tools, at }))
    assert.deepEqual(shown(cut.messages), shown(latestTranscriptWindow(all, recentWindowStart(all))))
  } finally {
    h.cleanup()
  }
})

test("a recent window reaches back to the turn of the message a page opens on, and no further than the latest window", () => {
  const h = harness()
  try {
    writeFileSync(h.path, exchanges(0, 250))
    const whole = readLatestThreadTranscriptPage(h.project, h.store, "t")
    const through = (id: string) => readLatestThreadTranscriptPageRead(h.project, h.store, "t")!.recentPage!({ through: id })
    const ask = whole.messages.length - 150
    assert.equal(whole.messages[ask].role, "user")
    for (const at of [ask, ask + 1]) {
      assert.equal(through(whole.messages[at].sourceId!).messages[0].sourceId, whole.messages[ask - RECENT_WINDOW.lead].sourceId)
    }
    assert.deepEqual(through(whole.messages[0].sourceId!), whole)
    assert.equal(through(whole.messages.at(-3)!.sourceId!).messages.length, RECENT_WINDOW.items, "a message the window holds anyway leaves it as it is")
    assert.equal(through("claude:gone").messages.length, RECENT_WINDOW.items)
  } finally {
    h.cleanup()
  }
})

test("a recent window still opens on a sign-off file saved before it", () => {
  const h = harness()
  try {
    h.store.setSignOffFile("t")
    h.store.saveSignOff("t", { atMs: Date.parse("2026-07-10T18:00:00.500Z"), note: "saved", text: "What is true now" })
    writeFileSync(h.path, `${USER("first ask")}\n${steps(600)}\n${USER("ask")}\n${ASSISTANT("reply", "reply")}\n`)
    const read = readLatestThreadTranscriptPageRead(h.project, h.store, "t")!
    const cut = read.recentPage!(true)
    assert.ok(cut.messages.length < read.page.messages.length)
    const files = (messages: readonly TranscriptMessage[]) => messages.flatMap((m) => (m.pinnedFromSourceId ? [m.text] : []))
    assert.deepEqual(files(cut.messages), ["What is true now"])
    assert.deepEqual(files(cut.messages), files(read.page.messages))
  } finally {
    h.cleanup()
  }
})

// The browser opens a thread at rest on the human's newest turn, and keeps a reader's place against it. So whatever
// the browser's rule picks out of the latest window has to be in the recent one, or a phone opens somewhere else.
test("a recent window opens a thread where the latest one does", () => {
  const said = (text: string): TranscriptMessage => ({ sourceId: text, role: "user", text, tools: [], parts: [] })
  const work = (n: number, name = "step"): TranscriptMessage[] => Array.from({ length: n }, (_, i) => ({ sourceId: `${name}-${i}`, role: "assistant", text: `${name} ${i}`, tools: [], parts: [] }))
  const pressed: TranscriptMessage = { sourceId: "snoozed", role: "assistant", kind: "event", boundary: "human", text: "", tools: [], parts: [] }
  const answers: TranscriptMessage = { ...said("answers"), wake: true, text: questionAnswerMessage([{ questionId: "qst_1", question: "Push it?", chosen: ["Yes"] }]) }
  const woken: TranscriptMessage = { ...said("woken"), wake: true }
  const far = RECENT_WINDOW.items * 5
  for (const [name, messages, opens, cuts] of [
    ["a long turn", [...work(200, "old"), said("ask"), ...work(far)], "ask", true],
    ["a turn Frizz woke since", [...work(200, "old"), said("ask"), ...work(far), woken, ...work(5, "late")], "ask", true],
    ["an answered question", [said("ask"), ...work(far), answers, ...work(60, "late")], "answers", true],
    ["a snooze at the end", [...work(100, "old"), said("ask"), ...work(far), pressed], "ask", true],
    ["a snooze with work after it", [said("ask"), ...work(far), pressed, ...work(60, "late")], "snoozed", true],
    ["a short turn", [...work(200, "old"), said("ask"), ...work(5)], "ask", true],
    ["a turn past the latest window", [said("ask"), ...work(900)], undefined, false],
  ] as [string, TranscriptMessage[], string | undefined, boolean][]) {
    const latest = latestWindowStart(messages)
    const start = recentWindowStart(messages)
    const landing = (from: number) => {
      const window = messages.slice(from)
      const at = window[lastHumanTurnIndex(window)]
      return isHumanTurn(at) ? at.sourceId : undefined
    }
    assert.equal(landing(latest), opens, name)
    assert.equal(landing(start), opens, name)
    assert.equal(start > latest, cuts, name)
    assert.ok(messages.length - start >= RECENT_WINDOW.items, name)
    // The thread goes on above the turn it opens on, unless that is where the latest window ends too.
    assert.ok(start === latest || messages.findIndex((m) => m.sourceId === opens) - start >= RECENT_WINDOW.lead, name)
  }
})

test("a recent window of a thread the human never wrote in still holds the sign-off it opens on", () => {
  const row = (text: string, over: Partial<TranscriptMessage> = {}): TranscriptMessage => ({ sourceId: text, role: "assistant", text, tools: [], parts: [], ...over })
  const work = (n: number, name: string) => Array.from({ length: n }, (_, i) => row(`${name} ${i}`))
  const rounds = [...work(200, "old"), row("report", { signOff: true }), ...work(60, "step"), row("woken", { role: "user", wake: true }), row("follow-up", { signOff: true }), ...work(5, "late")]
  assert.equal(rounds.length - recentWindowStart(rounds), 60 + 8 + RECENT_WINDOW.lead)
  const silent = work(200, "old")
  assert.equal(silent.length - recentWindowStart(silent), RECENT_WINDOW.items)
})

test("answering a question opens a turn, for a page back and for a message a page opens on", () => {
  const h = harness()
  try {
    const answers = `${questionAnswerMessage([{ questionId: "qst_1", question: "Push it?", chosen: ["Yes"] }])}\n\n${wakeDeliveryToken("a".repeat(64))}`
    const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => ASSISTANT(`w-${from + i}`, `work ${from + i}`)).join("\n")
    writeFileSync(h.path, `${[USER("ask"), many(0, 70), USER(answers), many(70, 50), USER("next"), many(120, 60)].join("\n")}\n`)
    const read = readLatestThreadTranscriptPageRead(h.project, h.store, "t")!
    const all = read.page.messages
    const answered = all.findIndex((m) => m.wake)
    assert.equal(all[answered + 1].text, "work 70")
    assert.equal(read.recentPage!({ through: all[answered + 20].sourceId! }).messages[0].sourceId, all[answered - RECENT_WINDOW.lead].sourceId)
    const page = pageProjectedTranscript(all, all.findIndex((m) => m.text === "next"))
    assert.equal(page.start, answered)
    assert.equal(page.reachedTurnBoundary, true)
  } finally {
    h.cleanup()
  }
})

test("a cold fold runs in slices with the event loop between them, and the read after it sees what one whole fold would", async () => {
  const h = harness()
  try {
    // A record far longer than a slice, in multi-byte text, so slices cut it and cut characters. Eight
    // megabytes, because a slice is a time budget: an idle machine folds two in two slices.
    const body = exchanges(0, 16000) + ASSISTANT("long", "é".repeat(300_000)) + "\n" + exchanges(16000, 100)
    writeFileSync(h.path, body)
    __clearTranscriptCacheForTests()

    const folding = catchUpTranscriptFold(h.project, h.store, "t")
    assert.ok(folding, "eight megabytes of cold transcript is worth slicing")
    assert.equal(catchUpTranscriptFold(h.project, h.store, "t"), folding, "a second reader shares the fold in progress")

    let turns = 0
    let turning = true
    const turn = () => { if (turning) { turns++; setImmediate(turn) } }
    setImmediate(turn)
    await folding
    turning = false
    assert.ok(turns >= 3, `the event loop only came round ${turns} times`)

    assert.equal(catchUpTranscriptFold(h.project, h.store, "t"), undefined, "caught up, so the read goes ahead")
    const whole = latestTranscriptWindow(projectClaudeTranscript(body, `claude:${h.sid}`))
    assert.deepEqual(readLatestThreadTranscriptPage(h.project, h.store, "t").messages, whole)

    // What a retained fold has left to do is one appended record: nothing to slice.
    appendFileSync(h.path, exchanges(16100, 1))
    assert.equal(catchUpTranscriptFold(h.project, h.store, "t"), undefined)

    // A large append is sliced the same way, from where the fold had got to.
    const appended = exchanges(16101, 2000)
    appendFileSync(h.path, appended)
    const more = catchUpTranscriptFold(h.project, h.store, "t")
    assert.ok(more)
    await more
    assert.deepEqual(
      readLatestThreadTranscriptPage(h.project, h.store, "t").messages,
      latestTranscriptWindow(projectClaudeTranscript(body + exchanges(16100, 1) + appended, `claude:${h.sid}`)),
    )
  } finally {
    __clearTranscriptCacheForTests()
    h.cleanup()
  }
})

test("a thread's opening message is read off the head of its transcript, however long the thread has run", () => {
  const h = harness()
  try {
    // 3,000 exchanges after the opening: the latest window starts thousands of messages in.
    writeFileSync(h.path, USER("the task the thread was opened with") + "\n" + exchanges(0, 3000))
    __clearTranscriptCacheForTests()
    const size = fs.statSync(h.path).size
    assert.ok(size > 1024 * 1024, "the transcript must be several steps long")
    const windowed = readLatestThreadTranscriptPage(h.project, h.store, "t").messages.find((m) => m.role === "user")
    assert.match(windowed!.text, /^user-\d+$/, "the window's first user message is from the middle of the thread")

    let opening: ReturnType<typeof readClaudeTranscriptOpening>
    const read = bytesRead(() => { opening = readClaudeTranscriptOpening(h.project, h.sid) })
    assert.equal(opening!.text, "the task the thread was opened with")
    assert.ok(read <= 256 * 1024, `the opening is in the first step, and ${read} of ${size} bytes were read`)
  } finally {
    __clearTranscriptCacheForTests()
    h.cleanup()
  }
})

test("a thread's opening message is found past the first step: a long one, and one still queued in the first", () => {
  const h = harness()
  try {
    // Longer than two steps, in two-byte characters, so the steps cut the record and cut characters.
    const long = "é".repeat(300_000)
    writeFileSync(h.path, USER(long) + "\n" + exchanges(0, 50))
    assert.equal(readClaudeTranscriptOpening(h.project, h.sid)?.text, long)

    // A send the runtime has not handed over yet is a queued bubble. Its delivery is a later record, and
    // that is the message the thread opened with: a step that ends between the two must read on.
    const enqueued = JSON.stringify({ type: "queue-operation", operation: "enqueue", timestamp: "2026-07-10T18:00:00.000Z", content: "queued, then delivered" })
    const sidecar = JSON.stringify({ type: "attachment", timestamp: "2026-07-10T18:00:00.500Z", attachment: { type: "hook_additional_context", content: "x".repeat(300_000) } })
    const delivered = JSON.stringify({ type: "attachment", timestamp: "2026-07-10T18:00:01.000Z", attachment: { type: "queued_command", prompt: "queued, then delivered", commandMode: "prompt", origin: { kind: "human" } } })
    writeFileSync(h.path, [enqueued, sidecar, delivered].join("\n") + "\n" + exchanges(0, 50))
    const opening = readClaudeTranscriptOpening(h.project, h.sid)
    assert.equal(opening?.text, "queued, then delivered")
    assert.ok(!opening?.queued, "the delivered message, not the bubble that was waiting for it")

    // Only ever queued: that is still what the thread was asked.
    writeFileSync(h.path, enqueued + "\n")
    assert.equal(readClaudeTranscriptOpening(h.project, h.sid)?.text, "queued, then delivered")

    // Nothing from the human at all, and no file.
    writeFileSync(h.path, ASSISTANT("a-0", "spoke first") + "\n")
    assert.equal(readClaudeTranscriptOpening(h.project, h.sid), undefined)
    assert.equal(readClaudeTranscriptOpening(h.project, `absent-${h.sid}`), undefined)
  } finally {
    h.cleanup()
  }
})

test("a thread's last words are read with the event loop running, and are what the whole-file reader would say", async () => {
  const h = harness()
  try {
    // Eight megabytes nobody has opened: no fold of it is retained, which is how a child thread's
    // transcript stands when its rest is handed to its parent.
    const last = `the handoff, ${"é".repeat(2000)}`
    writeFileSync(h.path, exchanges(0, 16000) + ASSISTANT("long", "é".repeat(300_000)) + "\n" + USER("one more thing") + "\n" + ASSISTANT("final", last) + "\n")
    __clearTranscriptCacheForTests()

    let turns = 0
    let turning = true
    const turn = () => { if (turning) { turns++; setImmediate(turn) } }
    setImmediate(turn)
    const said = await readLastAssistantText(h.project, h.store, "t")
    turning = false
    assert.equal(said, last)
    assert.ok(turns >= 3, `the event loop only came round ${turns} times while the transcript was folded`)
    // The fold it waited for is the one the reader uses: nothing is left to read.
    assert.equal(bytesRead(() => { readThreadTranscript(h.project, h.store, "t") }), 0)

    assert.equal(await readLastAssistantText(h.project, h.store, "no-such-thread"), undefined)
  } finally {
    __clearTranscriptCacheForTests()
    h.cleanup()
  }
})

test("a small cold transcript, and a thread with no transcript, have nothing to wait for", () => {
  const h = harness()
  try {
    assert.equal(catchUpTranscriptFold(h.project, h.store, "t"), undefined, "no file yet")
    assert.equal(catchUpTranscriptFold(h.project, h.store, "no-such-thread"), undefined)
    writeFileSync(h.path, exchanges(0, 10))
    __clearTranscriptCacheForTests()
    assert.equal(catchUpTranscriptFold(h.project, h.store, "t"), undefined)
  } finally {
    __clearTranscriptCacheForTests()
    h.cleanup()
  }
})

test("many cold threads at once all finish, whatever order they queue in", async () => {
  const h = harness()
  try {
    // Terminal sessions Frizz did not start: their ids are their slugs, and no row is needed.
    const threads = Array.from({ length: 12 }, (_, i) => `aaaaaaaa-${String(i).padStart(4, "0")}`)
    for (const id of threads) writeFileSync(join(h.path, "..", `${id}.jsonl`), exchanges(0, 1500))
    __clearTranscriptCacheForTests()
    await Promise.all(threads.map((id) => transcriptFoldCaughtUp(h.project, h.store, id)))
    for (const id of threads) assert.equal(catchUpTranscriptFold(h.project, h.store, id), undefined, id)
  } finally {
    __clearTranscriptCacheForTests()
    h.cleanup()
  }
})

test("a warmed thread is folded before it is read, stays past the idle drop, and warming leaves half the budget alone", async (t) => {
  const h = harness()
  try {
    const ids = ["bbbbbbbb-0001", "bbbbbbbb-0002"]
    for (const id of ids) writeFileSync(join(h.path, "..", `${id}.jsonl`), exchanges(0, 1500))
    __clearTranscriptCacheForTests()

    assert.equal(await warmTranscriptFold(h.project, h.store, ids[0]!), true)
    assert.equal(catchUpTranscriptFold(h.project, h.store, ids[0]!), undefined, "a click has nothing left to fold")

    const start = Date.now()
    t.mock.timers.enable({ apis: ["Date"], now: start + TRANSCRIPT_FOLD_IDLE_MS - 1_000 })
    assert.equal(await warmTranscriptFold(h.project, h.store, ids[0]!), false, "already warm")
    assert.equal(sweepIdleTranscriptFolds(start + TRANSCRIPT_FOLD_IDLE_MS + 1_000), 0, "kept, though nobody read it")

    __setTranscriptCacheBudgetForTests(1)
    assert.equal(await warmTranscriptFold(h.project, h.store, ids[1]!), false)
    assert.ok(catchUpTranscriptFold(h.project, h.store, ids[1]!), "past the share, a thread is folded when it is opened")
    await transcriptFoldCaughtUp(h.project, h.store, ids[1]!)
  } finally {
    __setTranscriptCacheBudgetForTests()
    __clearTranscriptCacheForTests()
    h.cleanup()
  }
})

test("warming stops well short of the cache's entry ceiling, so a second pass finds every fold the first one made", async () => {
  const h = harness()
  try {
    const ids = Array.from({ length: 1030 }, (_, i) => `cccccccc-${String(i).padStart(4, "0")}`)
    // Long enough to be folded ahead, nearly all of it a record no message comes from, so the folds hold little and
    // the byte budget is nowhere near. One file on disk, under a name for each thread.
    writeFileSync(h.path, exchanges(0, 1) + JSON.stringify({ type: "attachment", filler: "x".repeat(300_000) }) + "\n")
    for (const id of ids) fs.linkSync(h.path, join(h.path, "..", `${id}.jsonl`))
    __clearTranscriptCacheForTests()
    const pass = async () => {
      let folded = 0
      for (const id of ids) if (await warmTranscriptFold(h.project, h.store, id)) folded++
      return folded
    }
    assert.equal(await pass(), 512)
    assert.equal(await pass(), 0)
  } finally {
    __clearTranscriptCacheForTests()
    h.cleanup()
  }
})

test("a fold made ahead stands aside for a thread someone opens, until someone opens its own", async () => {
  const h = harness()
  try {
    const [ahead, opened] = ["dddddddd-0001", "dddddddd-0002"] as const
    // The one opened is three times as long, so in turn with it the other would be done well before.
    for (const [id, count] of [[ahead, 3000], [opened, 9000]] as const) writeFileSync(join(h.path, "..", `${id}.jsonl`), exchanges(0, count))
    const finished = async (openAhead: boolean): Promise<string[]> => {
      __clearTranscriptCacheForTests()
      const order: string[] = []
      const folds = [warmTranscriptFold(h.project, h.store, ahead).then(() => order.push("ahead"))]
      folds.push(transcriptFoldCaughtUp(h.project, h.store, opened).then(() => order.push("opened")))
      if (openAhead) folds.push(transcriptFoldCaughtUp(h.project, h.store, ahead).then(() => undefined as never))
      await Promise.all(folds)
      return order
    }
    assert.deepEqual(await finished(false), ["opened", "ahead"])
    assert.deepEqual(await finished(true), ["ahead", "opened"])

    // Short enough for one slice, and started second: not even that one is taken from the reader.
    writeFileSync(join(h.path, "..", `${ahead}.jsonl`), exchanges(0, 1000))
    __clearTranscriptCacheForTests()
    const order: string[] = []
    const reader = transcriptFoldCaughtUp(h.project, h.store, opened).then(() => order.push("opened"))
    assert.equal(await warmTranscriptFold(h.project, h.store, ahead).finally(() => order.push("ahead")), true)
    await reader
    assert.deepEqual(order, ["opened", "ahead"])
  } finally {
    __clearTranscriptCacheForTests()
    h.cleanup()
  }
})

test("a board of forty threads keeps a fold for each: reading them all again reads nothing from disk", () => {
  const h = harness()
  try {
    // Terminal sessions Frizz did not start: their ids are their slugs, and no row is needed. Short
    // enough that a page has no cursor, so a read of a thread whose fold is retained touches no file.
    const threads = Array.from({ length: 40 }, (_, i) => `bbbbbbbb-${String(i).padStart(4, "0")}`)
    for (const id of threads) writeFileSync(join(h.path, "..", `${id}.jsonl`), exchanges(0, 20))
    __clearTranscriptCacheForTests()
    const readAll = () => { for (const id of threads) assert.equal(readLatestThreadTranscriptPage(h.project, h.store, id).messages.length, 40, id) }
    assert.ok(bytesRead(readAll) > 0, "the first pass folds every file")
    // Sixteen folds were kept, whatever they held, so twenty-four of these were folded again on every pass.
    assert.equal(bytesRead(readAll), 0, "the second pass finds every fold where it left it")
  } finally {
    __clearTranscriptCacheForTests()
    h.cleanup()
  }
})

test("over their byte budget the retained folds go least recently read first, never below sixteen, and a large one is logged", async () => {
  const h = harness()
  const log = captureLogRecords()
  try {
    const big = "cccccccc-b190" // hex, as a terminal session's id is: anything else is not a thread at all
    const small = Array.from({ length: 20 }, (_, i) => `cccccccc-${String(i).padStart(4, "0")}`)
    // Nine megabytes: past the size at which losing a fold is worth a line in the log.
    writeFileSync(join(h.path, "..", `${big}.jsonl`), exchanges(0, 18000) + ASSISTANT("long", "é".repeat(400_000)) + "\n")
    for (const id of small) writeFileSync(join(h.path, "..", `${id}.jsonl`), exchanges(0, 20))
    __clearTranscriptCacheForTests()
    __setTranscriptCacheBudgetForTests(1) // any two folds are over it
    await transcriptFoldCaughtUp(h.project, h.store, big)
    const read = (id: string) => bytesRead(() => { readLatestThreadTranscriptPage(h.project, h.store, id) })
    assert.ok(readLatestThreadTranscriptPage(h.project, h.store, big).messages.length > 0, "the large thread is folded and held")
    for (const id of small.slice(0, 15)) read(id)
    assert.equal(log.records.filter((record) => record.scope === "transcript").length, 0, "sixteen folds are always kept")
    // The seventeenth pushes out the least recently read, which is the large one.
    read(small[15]!)
    const said = log.records.filter((record) => record.scope === "transcript" && record.message.startsWith("dropped the retained fold"))
    assert.equal(said.length, 1)
    assert.match(said[0]!.message, new RegExp(`^dropped the retained fold of ${big}\\.jsonl \\(about \\d+ MB held, 8 MB of transcript read\\)`))
    assert.equal(said[0]!.level, "info")
    // The sixteen most recently read are still held; a small one going is not worth a line.
    for (const id of small.slice(0, 16)) assert.equal(read(id), 0, id)
    assert.ok(read(small[16]!) > 0)
    assert.ok(read(small[16]!) === 0 && read(small[0]!) > 0, "the one just read stayed; the least recently read went to make room")
    assert.equal(log.records.filter((record) => record.scope === "transcript").length, 1)
  } finally {
    log.restore()
    __setTranscriptCacheBudgetForTests()
    __clearTranscriptCacheForTests()
    h.cleanup()
  }
})

test("only the read that asks for the rail's files pays for git, and git drops what the repository would not carry", async () => {
  const h = harness()
  const dir = mkdtempSync(join(tmpdir(), "frizz-page-files-"))
  try {
    const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" })
    run("init", "-q")
    writeFileSync(join(dir, ".gitignore"), "out/\n")
    mkdirSync(join(dir, "out"))
    const kept = join(dir, "kept.ts")
    const dropped = join(dir, "out", "dropped.js")
    writeFileSync(kept, "x")
    writeFileSync(dropped, "x")
    const write = (id: string, file_path: string) => JSON.stringify({
      type: "assistant",
      timestamp: "2026-07-10T18:00:01.000Z",
      message: { id, content: [{ type: "tool_use", id: `tu-${id}`, name: "Write", input: { file_path, content: "x" } }] },
    })
    writeFileSync(h.path, [USER("go"), write("a", kept), write("b", dropped)].join("\n") + "\n")
    const project = { ...h.project, dir } as Project
    assert.equal(readLatestThreadTranscriptPage(project, h.store, "t").editedFiles, undefined)
    const page = await readLatestThreadTranscriptPageWithFiles(project, h.store, "t")
    assert.deepEqual(page.editedFiles?.map((f) => f.path), [kept])
  } finally {
    __clearTranscriptCacheForTests()
    rmSync(dir, { recursive: true, force: true })
    h.cleanup()
  }
})

test("a checkout the thread registered gets git's changes, and its files leave the edited files for them", async () => {
  const h = harness()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "frizz-page-worktree-")))
  try {
    const repo = join(dir, "repo")
    mkdirSync(repo)
    const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" })
    run(repo, "init", "-q", "-b", "main")
    run(repo, "config", "user.email", "t@example.com")
    run(repo, "config", "user.name", "t")
    run(repo, "config", "commit.gpgsign", "false")
    writeFileSync(join(repo, "a.ts"), "a\n")
    run(repo, "add", ".")
    run(repo, "commit", "-qm", "init")
    const worktree = join(dir, "effort")
    run(repo, "worktree", "add", "-q", "-b", "effort", worktree)
    const inProject = join(repo, "a.ts")
    const inWorktree = join(worktree, "a.ts")
    const generated = join(worktree, "generated.ts")
    writeFileSync(inProject, "a\nproject\n")
    writeFileSync(inWorktree, "a\nworktree\n")
    // Written by no tool call the transcript shows: a codegen step, a sub-agent.
    writeFileSync(generated, "g\n")
    const write = (id: string, file_path: string) => JSON.stringify({
      type: "assistant",
      timestamp: "2026-07-10T18:00:01.000Z",
      message: { id, content: [{ type: "tool_use", id: `tu-${id}`, name: "Write", input: { file_path, content: "x" } }] },
    })
    writeFileSync(h.path, [USER("go"), write("a", inProject), write("b", inWorktree)].join("\n") + "\n")
    const project = { ...h.project, dir: repo } as Project

    const before = await readLatestThreadTranscriptPageWithFiles(project, h.store, "t")
    assert.deepEqual(before.editedFiles?.map((f) => f.path).sort(), [inProject, inWorktree].sort())
    assert.equal(before.worktreeChanges, undefined, "nothing registered, no Changes group")

    h.store.upsertThreadWorktree({ id: "wtr_1", slug: "t", path: worktree, base: null, createdAtMs: 1 })
    const page = await readLatestThreadTranscriptPageWithFiles(project, h.store, "t")
    assert.deepEqual(page.editedFiles?.map((f) => f.path), [inProject], "the worktree's file moved to its group")
    assert.equal(page.worktreeChanges?.length, 1)
    assert.equal(page.worktreeChanges![0].root, worktree)
    assert.equal(page.worktreeChanges![0].base, "main")
    assert.deepEqual(page.worktreeChanges![0].files.map((f) => [f.path, f.status]).sort(), [[inWorktree, "modified"], [generated, "added"]].sort())

    // The groups alone (`threadFiles`, what the rail reads on a return while the socket pushes the
    // messages) are the page's own groups, and see a file changed with no transcript activity at all.
    assert.deepEqual(await readLatestThreadFiles(project, h.store, "t"), { editedFiles: page.editedFiles, worktreeChanges: page.worktreeChanges })
    const fromTerminal = join(worktree, "terminal.ts")
    writeFileSync(fromTerminal, "edited in a terminal\n")
    const files = await readLatestThreadFiles(project, h.store, "t")
    assert.ok(files.worktreeChanges![0].files.some((f) => f.path === fromTerminal && f.status === "added"))
  } finally {
    __clearTranscriptCacheForTests()
    rmSync(dir, { recursive: true, force: true })
    h.cleanup()
  }
})

test("the thread's scratch directory is a group of its own, listing files no tool call shows", async () => {
  const h = harness()
  // Not a git checkout, so nothing but the scratch root keeps a write there out of the edited files.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "frizz-page-scratch-")))
  try {
    const project = { ...h.project, dir } as Project
    const scratch = join(dir, ".frizz", "threads", h.sid)
    const note = join(scratch, "notes.md")
    const kept = join(dir, "a.ts")
    const write = (id: string, file_path: string) => JSON.stringify({
      type: "assistant",
      timestamp: "2026-07-10T18:00:01.000Z",
      message: { id, content: [{ type: "tool_use", id: `tu-${id}`, name: "Write", input: { file_path, content: "x" } }] },
    })
    writeFileSync(h.path, [USER("go"), write("a", note), write("b", kept)].join("\n") + "\n")
    writeFileSync(kept, "x")

    // No folder, and then an empty one (every thread's, at dispatch): no group.
    assert.equal((await readLatestThreadTranscriptPageWithFiles(project, h.store, "t")).scratch, undefined)
    mkdirSync(join(scratch, "shots"), { recursive: true })
    assert.equal((await readLatestThreadTranscriptPageWithFiles(project, h.store, "t")).scratch, undefined)

    writeFileSync(note, "x")
    // Saved by a script, which no tool call shows.
    const shot = join(scratch, "shots", "after.png")
    writeFileSync(shot, "png")
    const page = await readLatestThreadTranscriptPageWithFiles(project, h.store, "t")
    assert.deepEqual(page.editedFiles?.map((f) => f.path), [kept], "the scratch write is in its own group")
    assert.equal(page.scratch?.root, scratch)
    assert.deepEqual(page.scratch?.files.map((f) => f.path).sort(), [note, shot].sort())
    assert.deepEqual(await readLatestThreadFiles(project, h.store, "t"), { editedFiles: page.editedFiles, scratch: page.scratch })
  } finally {
    __clearTranscriptCacheForTests()
    rmSync(dir, { recursive: true, force: true })
    h.cleanup()
  }
})

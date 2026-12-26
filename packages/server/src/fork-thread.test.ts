// Forking a Claude thread (2026-12-04): the pieces a fork is built from, each at the level it lives at.
// The whole path (Send as fork → forkThread → a real SDK fork → the fork's own board row) is driven on a live
// stack; these pin the parts that decide WHERE the cut is and WHAT the fork owns.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { DISPATCH_TASK_BANNER_MARKER, signOffProse } from "@frizz/shared"
import { sessionOptions } from "./backend/claude-agent-sdk.ts"
import type { Project } from "./project.ts"
import { syncQuestionFences } from "./question-fences.ts"
import { carrySignOff } from "./sign-off-files.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import { claudeLastTurnEnd, parseTranscript } from "./transcript.ts"
import { asideAnswer, createAsideRunner, type AsideProgress, type StartAsideOptions } from "./aside.ts"
import { forkTitle } from "./dispatch.ts"

const SID = "6f1d3c8e-2b4a-4c1e-9f0a-1b2c3d4e5f60"

test("a fork resumes the original's session as a COPY under the pinned id, cut at the kept turn", () => {
  assert.deepEqual(sessionOptions({ kind: "fork", sessionId: SID, from: "a1b2c3d4-0000-4000-8000-000000000001", at: "uuid-of-turn-1" }, SID), {
    resume: "a1b2c3d4-0000-4000-8000-000000000001",
    forkSession: true,
    sessionId: SID,
    resumeSessionAt: "uuid-of-turn-1",
  })
  assert.equal("resumeSessionAt" in sessionOptions({ kind: "fork", sessionId: SID, from: "a1b2c3d4-0000-4000-8000-000000000001" }, SID), false, "no cut keeps the whole conversation")
  assert.deepEqual(sessionOptions({ kind: "new", sessionId: SID }, SID), { sessionId: SID })
  assert.deepEqual(sessionOptions({ kind: "resume", sessionId: SID }, SID), { resume: SID })
  assert.throws(() => sessionOptions({ kind: "fork", sessionId: SID, from: "../escape" }, SID), "the original's id reaches a file path, so it is validated")
})

function transcriptHarness(lines: object[]) {
  const cwdSlug = `-tmp-frizz-fork-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const dir = join(homedir(), ".claude", "projects", cwdSlug)
  mkdirSync(dir, { recursive: true })
  const id = `fork-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const text = lines.map((l) => JSON.stringify(l) + "\n").join("")
  writeFileSync(join(dir, `${id}.jsonl`), text)
  const offsetOf = (i: number) => Buffer.byteLength(lines.slice(0, i).map((l) => JSON.stringify(l) + "\n").join(""))
  return { id, project: { cwdSlug } as unknown as Project, offsetOf, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test("a fork's opening prompt lands mid-transcript and still shows only the human's words", () => {
  const composed = `orientation for the fork${DISPATCH_TASK_BANNER_MARKER}Try it with SQLite instead.`
  const raw = [
    JSON.stringify({ type: "user", timestamp: "2026-12-04T10:00:00.000Z", message: { role: "user", content: "the original's first message" } }),
    JSON.stringify({ type: "assistant", timestamp: "2026-12-04T10:00:01.000Z", message: { id: "m1", stop_reason: "end_turn", content: [{ type: "text", text: "ALPHA" }] } }),
    JSON.stringify({ type: "user", timestamp: "2026-12-04T10:01:00.000Z", message: { role: "user", content: composed } }),
    JSON.stringify({ type: "user", timestamp: "2026-12-04T10:02:00.000Z", message: { role: "user", content: "I typed the word YOUR TASK myself" } }),
  ].join("\n")
  const users = parseTranscript(raw).filter((m) => m.role === "user")
  assert.equal(users[1].displayText, "Try it with SQLite instead.")
  assert.equal(users[1].text, composed, "the worker's copy keeps every byte")
  assert.equal(users[2].displayText ?? users[2].text, "I typed the word YOUR TASK myself", "a plain later message is untouched")
})

test("a fork registers none of the questions it inherited, and its own after the cut", () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-fork-questions-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  try {
    const row: SessionRow = {
      slug: "f", session_id: "sid-f", thread_name: "frizz-f", spawned_at: "2026-10-01T00:00:00.000Z",
      last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0,
      title: "f", state: "open", meta: null, seen_at: null, transcript_id: null,
    }
    storage.upsertSession(row)
    const t0 = Date.now() + 7 * 86_400_000
    const at = (minute: number) => new Date(t0 + minute * 60_000).toISOString()
    const fence = (id: string) => `\`\`\`question\nid: ${id}\nkind: choice\nquestion: Which one?\noptions:\n  - Red\n  - Blue\n\`\`\``
    const result = syncQuestionFences(storage, {
      slug: "f",
      spawnedAt: row.spawned_at,
      inheritedUntil: at(10),
      sightings: [{ at: at(0), text: fence("inherited") }, { at: at(10), text: fence("at-the-cut") }, { at: at(11), text: fence("own") }],
    })
    assert.deepEqual(result.faults, [])
    assert.deepEqual(storage.listThreadQuestions("f").map((q) => q.handle), ["own"])
  } finally {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a fork remembers where it came from", () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-fork-row-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  try {
    storage.upsertSession({
      slug: "f", session_id: "sid-f", thread_name: "frizz-f", spawned_at: "2026-10-01T00:00:00.000Z",
      last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0,
      title: "f", state: "open", meta: null, seen_at: null, transcript_id: null,
    })
    storage.setForkedFrom("f", "orig", "claude:orig:412#rest", "2026-12-04T10:00:05.000Z")
    const got = storage.getSession("f")
    assert.equal(got?.forked_from_slug, "orig")
    assert.equal(got?.forked_at, "claude:orig:412#rest")
    assert.equal(got?.fork_cut_at, "2026-12-04T10:00:05.000Z")
  } finally {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// The fork's conversation is a copy up to the cut, so its sign-off is what the original's read then. The questions
// and steps in it are the original's to settle (plans/sign-off-file.md).
test("a fork starts from its original's sign-off as it read at the cut, without its questions and steps", () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-fork-sign-off-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  try {
    const row = (slug: string): SessionRow => ({
      slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: "2026-12-01T00:00:00.000Z",
      last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0,
      title: slug, state: "open", meta: null, seen_at: null, transcript_id: null,
    })
    storage.upsertSession(row("orig"))
    storage.upsertSession(row("f"))
    mkdirSync(join(dir, ".frizz", "threads", "sid-f"), { recursive: true })
    const question = "```question\nid: store\nkind: choice\nquestion: Which store?\noptions:\n  - SQLite\n  - JSON\n```"
    storage.saveSignOff("orig", { atMs: 1_000, note: "Found it", text: `The cache key is raw.\n\n${question}\n\nBoth work.\n\n- [ ] Approve the run\n` })
    storage.saveSignOff("orig", { atMs: 9_000, note: "Later", text: "After the cut.\n" })
    const move = { from: "orig", to: { slug: "f", sessionId: "sid-f" }, untilMs: 5_000, words: signOffProse }
    assert.equal(carrySignOff(storage, dir, move), true)
    assert.equal(storage.signOffVersion("f")?.text, "The cache key is raw.\n\nBoth work.\n")
    assert.equal(storage.signOffVersion("f")?.at, 1_000, "it says when those words were last true")
    assert.equal(readFileSync(join(dir, ".frizz", "threads", "sid-f", "SIGNOFF.md"), "utf8"), storage.signOffVersion("f")?.text)
    assert.equal(storage.signOffVersion("orig")?.text, "After the cut.\n", "the original's stands")
    assert.equal(carrySignOff(storage, dir, move), false, "a thread that has one keeps it")
    assert.equal(carrySignOff(storage, dir, { ...move, to: { slug: "g", sessionId: "sid-g" }, untilMs: 500 }), false, "none yet at the cut")
  } finally {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an aside and a fork read up to the last FINISHED turn, never into one still being written", () => {
  const h = transcriptHarness([
    { type: "user", uuid: "u1", timestamp: "2026-12-04T10:00:00.000Z", message: { role: "user", content: "go" } },
    { type: "assistant", uuid: "a1", timestamp: "2026-12-04T10:00:05.000Z", message: { id: "m1", stop_reason: "end_turn", content: [{ type: "text", text: "ALPHA" }] } },
    { type: "user", uuid: "u2", timestamp: "2026-12-04T10:01:00.000Z", message: { role: "user", content: "next" } },
    { type: "assistant", uuid: "a2", timestamp: "2026-12-04T10:01:05.000Z", message: { id: "m2", stop_reason: "end_turn", content: [{ type: "text", text: "BETA" }] } },
    { type: "user", uuid: "u3", timestamp: "2026-12-04T10:02:00.000Z", message: { role: "user", content: "and now" } },
    { type: "assistant", uuid: "a3", timestamp: "2026-12-04T10:02:05.000Z", message: { id: "m3", stop_reason: "tool_use", content: [{ type: "text", text: "working" }] } },
  ])
  try {
    const last = claudeLastTurnEnd(h.project, h.id)
    assert.deepEqual(last, { uuid: "a2", at: "2026-12-04T10:01:05.000Z", rest: `claude:${h.id}:${h.offsetOf(3)}#rest` })
    assert.equal(claudeLastTurnEnd(h.project, "no-such-transcript"), undefined)
  } finally { h.cleanup() }
})

test("a fork finds the last finished turn behind megabytes of a running turn, on any chunk boundary", () => {
  // A record bigger than the 1MB the lookup reads at a time, and enough of them that a fixed 8MB tail
  // would have held none of the finished turn.
  const output = (n: number) => ({ type: "user", uuid: `t${n}`, timestamp: "2026-12-04T10:02:10.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `c${n}`, content: "x".repeat(1_500_000 + n * 7_919) }] } })
  for (const pad of [0, 1, 1024 * 1024 - 300]) {
    const h = transcriptHarness([
      { type: "user", uuid: "u0", timestamp: "2026-12-04T09:59:00.000Z", message: { role: "user", content: "p".repeat(pad) } },
      { type: "assistant", uuid: "a1", timestamp: "2026-12-04T10:00:05.000Z", message: { id: "m1", stop_reason: "end_turn", content: [{ type: "text", text: "ALPHA end_turn" }] } },
      { type: "user", uuid: "u2", timestamp: "2026-12-04T10:01:00.000Z", message: { role: "user", content: "next" } },
      ...Array.from({ length: 7 }, (_, n) => output(n)),
    ])
    try {
      assert.deepEqual(claudeLastTurnEnd(h.project, h.id), { uuid: "a1", at: "2026-12-04T10:00:05.000Z", rest: `claude:${h.id}:${h.offsetOf(1)}#rest` }, `pad ${pad}`)
    } finally { h.cleanup() }
  }
  const none = transcriptHarness([{ type: "user", uuid: "u0", timestamp: "2026-12-04T09:59:00.000Z", message: { role: "user", content: "go" } }, output(1), output(2)])
  try {
    assert.equal(claudeLastTurnEnd(none.project, none.id), undefined, "a transcript with no finished turn reads to its start and finds none")
  } finally { none.cleanup() }
})

test("a thread forked many times names each fork apart, and a fork of a fork joins the series", () => {
  assert.equal(forkTitle("Retry policy", []), "Retry policy (fork)")
  assert.equal(forkTitle("Retry policy", ["Retry policy", "Retry policy (fork)"]), "Retry policy (fork 2)")
  const taken = ["Retry policy"]
  for (let i = 0; i < 100; i++) taken.push(forkTitle("Retry policy", taken))
  assert.equal(new Set(taken).size, 101, "a hundred forks, a hundred names")
  assert.equal(taken.at(-1), "Retry policy (fork 100)")
  assert.equal(forkTitle("Retry policy (fork 7)", taken), "Retry policy (fork 101)", "a fork of a fork is numbered, not \"(fork) (fork)\"")
  assert.equal(forkTitle("Retry policy (forked by hand)", taken), "Retry policy (forked by hand) (fork)", "only the suffix a fork was given is read as one")
})

/** A stand-in for the SDK's query: each call waits until the test answers it. */
function fakeQuery() {
  const calls: { prompt: string; options: Record<string, unknown>; answer: (text: string) => void; closed: boolean }[] = []
  let running = 0
  let peak = 0
  const query = ((args: { prompt: string; options: Record<string, unknown> }) => {
    let resolve!: (text: string) => void
    const answered = new Promise<string>((r) => { resolve = r })
    const call = { prompt: args.prompt, options: args.options, answer: resolve, closed: false }
    calls.push(call)
    running++
    peak = Math.max(peak, running)
    let finished = false
    const finish = () => { if (!finished) { finished = true; running-- } }
    return {
      async *[Symbol.asyncIterator]() {
        try {
          // What a thread with a background shell still running hands the copy first: that shell's
          // notification, answered by an empty turn of its own.
          if (args.prompt.includes("[shell running]")) yield { type: "result", subtype: "success", result: "" }
          const text = await answered
          yield { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "config.ts" } }, { type: "text", text }] } }
          yield { type: "result", subtype: "success", result: text }
        } finally { finish() }
      },
      close() { call.closed = true; finish() },
    }
  }) as unknown as NonNullable<Parameters<typeof createAsideRunner>[0]>["query"]
  return { query, calls, peak: () => peak }
}

const flush = () => new Promise((r) => setImmediate(r))

test("a hundred asides at once run three at a time, in the order asked, and the rest are refused or wait", async () => {
  const fake = fakeQuery()
  const runner = createAsideRunner({ query: fake.query, limits: { maxRunning: 3, maxWaiting: 20, maxPerThread: 3 } })
  const seen = new Map<string, AsideProgress[]>()
  const ask = (id: string, slug: string, projectId = "p"): StartAsideOptions => ({
    id, slug, projectId, transcriptId: "t", at: "u", cwd: "/", executable: "claude", question: `q ${id}`,
    onChange: (p) => seen.set(id, [...(seen.get(id) ?? []), p]),
  })
  const taken: string[] = []
  const refused: string[] = []
  for (let i = 0; i < 100; i++) {
    const slug = `thread-${i}`
    const why = runner.refusal("p", slug)
    if (why) refused.push(why)
    else { runner.start(ask(`a${i}`, slug)); taken.push(`a${i}`) }
  }
  await flush()
  assert.equal(taken.length, 23, "three answering and twenty waiting")
  assert.equal(refused.length, 77)
  assert.equal(fake.calls.length, 3, "only three Claude processes")
  assert.equal(runner.ahead("a3"), 3, "the first in line waits on the three answering")
  assert.equal(runner.ahead("a22"), 22)
  assert.equal(seen.has("a3"), false, "a waiting aside has nothing to report until it starts")

  for (let answered = 0; answered < taken.length; answered++) {
    fake.calls[answered].answer(`answer ${answered}`)
    for (let i = 0; i < 5; i++) await flush()
  }
  assert.equal(fake.peak(), 3, "never more than three at once")
  assert.deepEqual(fake.calls.map((c) => c.prompt), taken.map((id) => `q ${id}`), "answered in the order asked")
  for (const id of taken) {
    const last = seen.get(id)!.at(-1)!
    assert.equal(last.status, "done")
    assert.deepEqual(last.steps, ["Read config.ts"])
    assert.equal(runner.isLive(id), false)
  }
  assert.equal(runner.refusal("p", "thread-0"), undefined, "a finished queue takes new asides")
})

test("one thread holds at most three unfinished asides, counted per project", async () => {
  const fake = fakeQuery()
  const runner = createAsideRunner({ query: fake.query, limits: { maxRunning: 3, maxWaiting: 20, maxPerThread: 3 } })
  const ask = (id: string, projectId: string): StartAsideOptions => ({ id, slug: "same", projectId, transcriptId: "t", at: "u", cwd: "/", executable: "claude", question: id, onChange: () => {} })
  for (const id of ["a", "b", "c"]) runner.start(ask(id, "p1"))
  assert.ok(runner.refusal("p1", "same"), "a fourth on the thread is refused")
  assert.equal(runner.refusal("p2", "same"), undefined, "the same slug in another project is another thread")
  await flush()
  fake.calls[0].answer("done")
  for (let i = 0; i < 5; i++) await flush()
  assert.equal(runner.refusal("p1", "same"), undefined)
  fake.calls[1].answer("done")
  fake.calls[2].answer("done")
  for (let i = 0; i < 5; i++) await flush()
})

test("an aside lists only the reads it made, never a call to a tool it does not have", async () => {
  // The copied conversation is full of Bash and Edit, and the model reaches for them; the CLI refuses each.
  const query = ((_args: { prompt: string }) => ({
    async *[Symbol.asyncIterator]() {
      yield { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }, { type: "tool_use", id: "t2", name: "Read", input: { file_path: "/x/upload.ts" } }] } }
      yield { type: "assistant", message: { content: [{ type: "text", text: "line 8" }] } }
      yield { type: "result", subtype: "success", result: "line 8" }
    },
    close() {},
  })) as unknown as NonNullable<Parameters<typeof createAsideRunner>[0]>["query"]
  const runner = createAsideRunner({ query })
  const seen: AsideProgress[] = []
  runner.start({ id: "a", slug: "s", projectId: "p", transcriptId: "t", at: "u", cwd: "/", executable: "claude", question: "which line?", onChange: (p) => seen.push(p) })
  for (let i = 0; i < 10; i++) await flush()
  const last = seen.at(-1)!
  assert.equal(last.status, "done")
  assert.deepEqual(last.steps, ["Read /x/upload.ts"])
})

test("an aside's answer drops the Frizz fences its copy picked up, and keeps every other code block", () => {
  const answer = "Line 8 waits.\n\n```ts\nawait sleep(100)\n```\n\n~~~question\nid: backoff\n~~~\n\n```awaiting\nstatus: working\n`````\n"
  assert.equal(asideAnswer(answer), "Line 8 waits.\n\n```ts\nawait sleep(100)\n```")
  // An empty one is removed alone, and the prose and code block after it stay.
  assert.equal(asideAnswer("```done\n```\n\nLine 8.\n\n```ts\nx\n```"), "Line 8.\n\n```ts\nx\n```")
  // One quoted inside another code block is an example, and stays.
  const example = "The card looks like this:\n\n````md\n```question\nid: backoff\n```\n````"
  assert.equal(asideAnswer(example), example)
})

test("an aside whose result is only a fence waits for the real answer", async () => {
  const query = ((_args: { prompt: string }) => ({
    async *[Symbol.asyncIterator]() {
      yield { type: "result", subtype: "success", result: "```question\nid: backoff\n```" }
      yield { type: "assistant", message: { content: [{ type: "text", text: "line 8" }] } }
      yield { type: "result", subtype: "success", result: "line 8" }
    },
    close() {},
  })) as unknown as NonNullable<Parameters<typeof createAsideRunner>[0]>["query"]
  const runner = createAsideRunner({ query })
  const seen: AsideProgress[] = []
  runner.start({ id: "a", slug: "s", projectId: "p", transcriptId: "t", at: "u", cwd: "/", executable: "claude", question: "which line?", onChange: (p) => seen.push(p) })
  for (let i = 0; i < 10; i++) await flush()
  assert.deepEqual([seen.at(-1)!.status, seen.at(-1)!.answer], ["done", "line 8"])
})

test("an aside that never answers is stopped, and the queue moves on", async () => {
  const fake = fakeQuery()
  const runner = createAsideRunner({ query: fake.query, limits: { maxRunning: 1, maxWaiting: 5, maxPerThread: 3 }, timeoutMs: 50 })
  const last = new Map<string, AsideProgress>()
  for (const id of ["slow", "next"]) runner.start({ id, slug: id, projectId: "p", transcriptId: "t", at: "u", cwd: "/", executable: "claude", question: id, onChange: (p) => last.set(id, p) })
  for (let i = 0; i < 200 && fake.calls.length < 2; i++) await new Promise((r) => setTimeout(r, 2))
  assert.equal(last.get("slow")?.status, "failed")
  assert.ok(last.get("slow")?.error ?? "", "it says why it stopped")
  assert.equal(fake.calls[0].closed, true, "its process is closed")
  assert.equal(fake.calls.length, 2, "the next one started, though the stuck stream never ended")
  fake.calls[1].answer("done")
  for (let i = 0; i < 5; i++) await flush()
  assert.equal(last.get("next")?.status, "done")
})

test("a thread keeps its newest asides, and forgets them with the thread", () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-asides-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  try {
    storage.upsertSession({
      slug: "t", session_id: "sid-t", thread_name: "frizz-t", spawned_at: "2026-10-01T00:00:00.000Z",
      last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0,
      title: "t", state: "open", meta: null, seen_at: null, transcript_id: null,
    })
    for (let i = 0; i < 120; i++) storage.addThreadAside({ id: `a${i}`, slug: "t", question: `q${i}`, askedAtMs: 1_000 + i }, 50)
    assert.equal(storage.getThreadAside("a69"), undefined, "the oldest are dropped")
    assert.equal(storage.getThreadAside("a70")?.question, "q70", "the newest 50 are kept")
    assert.equal(storage.updateThreadAside("a119", { status: "done", answer: "yes", steps: "[]", error: null }), true)
    assert.equal(storage.getThreadAside("a119")?.answer, "yes")
    assert.deepEqual(storage.listThreadAsides("t", 3).map((a) => [a.id, a.answer]), [["a119", "yes"], ["a118", ""], ["a117", ""]], "the rail lists the newest first, answers and all")
    assert.deepEqual(storage.listThreadAsides("other", 3), [])
    storage.forgetSession("t")
    assert.equal(storage.getThreadAside("a119"), undefined)
  } finally {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a fork shows none of its original's shells or to-do steps, and keeps its own", async () => {
  const { applyRecord, crossForkCut, humanStepsOf, newTailState } = await import("./tailer.ts")
  const at = (s: number) => new Date(Date.UTC(2026, 11, 4, 10, 0, s)).toISOString()
  const bash = (id: string, t: string) => ({ type: "assistant", timestamp: t, message: { id: `m-${id}`, content: [{ type: "tool_use", id, name: "Bash", input: { command: "sleep 600", run_in_background: true, description: `shell ${id}` } }] } })
  const steps = "```awaiting\ntitle: Sign in\nsteps:\n  - Approve the sign-in\n---\nWaiting on the approval.\n```"
  const copy = [
    { type: "user", timestamp: at(0), message: { role: "user", content: "start" } },
    bash("toolu_original", at(1)),
    { type: "assistant", timestamp: at(2), message: { id: "m-rest", stop_reason: "end_turn", content: [{ type: "text", text: steps }] } },
  ]
  const own = [
    { type: "user", timestamp: at(10), message: { role: "user", content: "the fork's first message" } },
    bash("toolu_fork", at(11)),
  ]
  const foldAll = (cut: boolean) => {
    const state = newTailState("f", "sid-f", "/x")
    if (cut) state.forkCopyUntilMs = Date.parse(at(2))
    const fold = (records: object[]) => { for (const r of records) { if (state.forkCopyUntilMs !== undefined) crossForkCut(state, JSON.stringify(r)); applyRecord(state, r as never) } }
    fold(copy)
    return { state, fold }
  }
  // Without the cut, the fork's first message settles the original's steps onto the fork as owed.
  const uncut = foldAll(false)
  uncut.fold(own)
  assert.deepEqual([...uncut.state.subAgents.keys()], ["toolu_original", "toolu_fork"])
  assert.deepEqual(humanStepsOf(uncut.state)?.map((s) => s.text), ["Approve the sign-in"])

  const { state, fold } = foldAll(true)
  assert.deepEqual([...state.subAgents.keys()], ["toolu_original"], "while the copy is read it is the original's state, as Claude sees it")
  assert.equal(state.lastFence?.kind, "awaiting")
  fold(own)
  assert.deepEqual([...state.subAgents.keys()], ["toolu_fork"], "past the cut, only what the fork started")
  assert.equal(humanStepsOf(state), undefined, "and no steps the original handed out")
  assert.equal(state.forkCopyUntilMs, undefined)
})

test("an aside runs under the project's Claude launch prefix, read-only either way", async () => {
  const fake = fakeQuery()
  const runner = createAsideRunner({ query: fake.query })
  const base = { slug: "t", projectId: "p", transcriptId: "t", at: "u", cwd: "/", executable: "claude", question: "q", onChange: () => {} }
  runner.start({ ...base, id: "plain" })
  runner.start({ ...base, id: "wrapped", launchPrefix: ["op", "run", "--"] })
  await flush()
  assert.equal(fake.calls[0].options.spawnClaudeCodeProcess, undefined, "no prefix, the SDK's own spawn")
  assert.equal(typeof fake.calls[1].options.spawnClaudeCodeProcess, "function", "a prefix wraps the spawn")
  for (const call of fake.calls) {
    assert.deepEqual(call.options.tools, ["Read", "Grep", "Glob"])
    assert.equal(call.options.persistSession, false)
    call.answer("done")
  }
  for (let i = 0; i < 5; i++) await flush()
})

test("an aside on a thread whose shell is still running waits past that shell's empty turn for its answer", async () => {
  const fake = fakeQuery()
  const runner = createAsideRunner({ query: fake.query })
  let last: AsideProgress | undefined
  runner.start({ id: "a", slug: "t", projectId: "p", transcriptId: "t", at: "u", cwd: "/", executable: "claude", question: "What word? [shell running]", onChange: (p) => { last = p } })
  for (let i = 0; i < 5; i++) await flush()
  assert.equal(last?.status, "running", "the empty turn is not the answer")
  fake.calls[0].answer("READY")
  for (let i = 0; i < 5; i++) await flush()
  assert.equal(last?.status, "done")
  assert.equal(last?.answer, "READY")
})

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AwaitingHint } from "@frizz/shared"
import { PARK_CORRECTION_HOLD_MS, threadFenceKey } from "./awaiting.ts"
import { createBoard } from "./board.ts"
import { Bus } from "./bus.ts"
import { awaitedThreads, STEER_REPLY_WAIT_MAX_MS, steerAnswerable, steerAwaitingReply } from "./child-threads.ts"
import type { Project } from "./project.ts"
import { watchBaseline } from "./board-watch.ts"
import { createScheduler } from "./scheduler.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import type { SessionTelemetry, Tailer } from "./tailer.ts"
import { createWakeDeliveryStore, WAKE_QUIET_WINDOW_MS } from "./wake-store.ts"

// TWO RULES FROM ONE REPORT (2026-12-01, the Reylo board). A worker steered the project's Copywriter
// thread for a draft and rested on
//
//   threads: [youare-the-dedicated-copywriter-agent]  status: working  for: 3h
//
// Frizz refused the park ("NOT YOUR CHILD") and the board put the thread in the human's queue, where it
// had nothing to act on ("This is not actionable for a human"). So:
//
//  1. `threads:` names a thread this one STEERED and has not heard back from, and the reply ends the park.
//  2. A `working`/`watching` park Frizz refuses stays OUT of the queue while Frizz is correcting the worker,
//     and queues only when the corrections run out or nothing corrects it.
//
// The real board and the real scheduler over one real storage, because the seam between the board's
// verdict and the scheduler's correction is the whole of rule 2.

const SPAWNED = "2026-12-01T06:00:00.000Z"
const WAITER = "build-report-which"
const COPYWRITER = "youare-the-dedicated-copywriter-agent"

function row(slug: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: SPAWNED, last_read_at: null,
    unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title: slug,
    state: "open", meta: null, seen_at: null, transcript_id: null, ...over,
  }
}

function fence(hints: AwaitingHint[]): SessionTelemetry["lastFence"] {
  return { kind: "awaiting", body: "", hints }
}

const quiet = (threads: string, status = "working", more: AwaitingHint[] = [{ kind: "for", value: "3h" }]): AwaitingHint[] =>
  [{ kind: "thread", value: threads }, { kind: "status", value: status }, ...more]

function harness(t: { after: (fn: () => void) => void }, restedAgoMs = 20_000, withBoard = false) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-refused-park-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  const project: Project = { dir, id: "p", name: "fixture", label: "fixture", stateDir: dir, cwdSlug: "fixture" }
  storage.upsertSession(row(WAITER))
  storage.upsertSession(row(COPYWRITER))
  const nowMs = Date.parse("2026-12-01T12:00:00.000Z")
  const restedAt = new Date(nowMs - restedAgoMs).toISOString()
  // A live broker worker at rest, the shape the report came from.
  storage.setBackend(WAITER, "claude")
  storage.setClaudeRuntime(WAITER, "broker")
  storage.setRestedAt(WAITER, restedAt)
  let clock = nowMs
  const tele = new Map<string, SessionTelemetry>([
    [COPYWRITER, { turn: "in-flight", permPrompt: false, subAgents: [], bgShells: [], pendingQuestion: false, lastUserAt: SPAWNED } as SessionTelemetry],
  ])
  const rest = (hints: AwaitingHint[], at = restedAt, lastUserAt = SPAWNED) => tele.set(WAITER, {
    turn: "idle", permPrompt: false, subAgents: [], bgShells: [], pendingQuestion: false,
    lastUserAt, lastAssistantAt: at, lastActivityAt: at, lastFence: fence(hints),
  } as SessionTelemetry)
  const tailer = {
    get: (slug: string) => tele.get(slug),
    foreignIds: () => [], subAgent: () => undefined, forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
  } as unknown as Tailer
  const board = createBoard(project, storage, new Bus(), tailer, "boot", { now: () => clock, claudeBrokerDaemonAlive: () => true })
  const scheduler = createScheduler({
    storage, tailer, wakeQuietWindowMs: 0, now: () => clock, log: () => {},
    // Held back so the corrections stay in the outbox for the test to read.
    resume: async () => { throw new Error("not delivered in this test") },
    fetchPr: async () => undefined, fetchGithubReview: async () => [],
    // SOURCE 20 reads the board a thread watch names; only the cases about thread watches need it.
    ...(withBoard ? { boardOf: async (id: string | null) => (id === null ? { slug: "fixture", name: "fixture", own: true, threads: (await board.rebuild()).threads } : undefined) } : {}),
  })
  t.after(() => {
    void scheduler.stop()
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const view = async () => (await board.rebuild()).threads.find((v) => v.id === WAITER)!
  const corrections = () => storage.db.prepare("SELECT fence_id, message FROM wake_delivery WHERE thread_slug = ? ORDER BY created_at")
    .all(WAITER) as { fence_id: string; message: string }[]
  return { storage, scheduler, board, tele, view, corrections, rest, restedAt, nowMs, setClock: (ms: number) => { clock = ms } }
}

test("a thread waiting on the reply to its steer is parked, and the reply ends the wait", async (t) => {
  const h = harness(t)
  h.storage.recordThreadSteer({ slug: WAITER, toProject: "reylo", toSlug: COPYWRITER, sentAtMs: Date.parse(h.restedAt) - 60_000 })
  h.rest(quiet(COPYWRITER))

  const parked = await h.view()
  assert.equal(parked.needsYou, false, "the steered thread is a live wait")
  assert.equal(parked.waitStatus, "working")
  await h.scheduler.tick()
  assert.deepEqual(h.corrections(), [], "nothing to correct")

  // The worker addresses a thread on another board by its link, and names it the same way.
  h.rest(quiet(`/project/reylo/thread/${COPYWRITER}`))
  const linked = await h.view()
  assert.equal(linked.waitStatus, "working", "a link names the same thread: honoured, not merely held")
  assert.notEqual(linked.deliveryInFlight, true)
  await h.scheduler.tick()
  assert.deepEqual(h.corrections(), [])

  // The Copywriter steers back: the reply is the wake, and a park still naming it waits on nothing.
  assert.equal(h.storage.recordThreadSteerReply({ slug: WAITER, fromProject: "reylo", fromSlug: COPYWRITER, atMs: h.nowMs - 5_000 }), true)
  const repliedAt = new Date(h.nowMs - 5_000).toISOString()
  h.rest(quiet(COPYWRITER), new Date(h.nowMs - 1_000).toISOString(), repliedAt)
  await h.scheduler.tick()
  const [correction] = h.corrections()
  assert.match(correction!.fence_id, /^park:dead:/)
  assert.match(correction!.message, /ALREADY ANSWERED/)
})

test("a reply ends only the steer it answers, and a fresh steer to the same thread starts a new wait", (t) => {
  const h = harness(t)
  const at = Date.parse(h.restedAt)
  h.storage.recordThreadSteer({ slug: WAITER, toProject: "reylo", toSlug: COPYWRITER, sentAtMs: at })
  assert.equal(h.storage.recordThreadSteerReply({ slug: WAITER, fromProject: "nub", fromSlug: COPYWRITER, atMs: at + 1 }), false, "the same slug on another board is another thread")
  assert.equal(h.storage.recordThreadSteerReply({ slug: WAITER, fromProject: "reylo", fromSlug: "someone-else", atMs: at + 1 }), false)
  assert.equal(h.storage.recordThreadSteerReply({ slug: WAITER, fromProject: "reylo", fromSlug: COPYWRITER, atMs: at - 1 }), false, "a message sent before the steer answers nothing")
  assert.deepEqual([...awaitedThreads(new Set(), h.storage.listThreadSteers(WAITER), at + 2)], [COPYWRITER])
  assert.equal(h.storage.recordThreadSteerReply({ slug: WAITER, fromProject: "reylo", fromSlug: COPYWRITER, atMs: at + 2 }), true)
  assert.deepEqual([...awaitedThreads(new Set(["a-child"]), h.storage.listThreadSteers(WAITER), at + 3)], ["a-child"])
  h.storage.recordThreadSteer({ slug: WAITER, toProject: "reylo", toSlug: COPYWRITER, sentAtMs: at + 10 })
  assert.deepEqual([...awaitedThreads(new Set(), h.storage.listThreadSteers(WAITER), at + 11)], [COPYWRITER], "asked again, waiting again")
  // A steer nobody answers does not count forever.
  const [steer] = h.storage.listThreadSteers(WAITER)
  assert.equal(steerAwaitingReply(steer!, at + 10 + STEER_REPLY_WAIT_MAX_MS), false)
  assert.equal(threadFenceKey(`reylo/${COPYWRITER}`), COPYWRITER)
  assert.equal(threadFenceKey(`http://localhost:9393/project/reylo/thread/${COPYWRITER}?x=1`), COPYWRITER)
})

test("a steer to a thread here that was archived or deleted is no wait; one to another project still is", () => {
  const steer = (to_project: string, to_slug: string) => ({ thread_slug: WAITER, to_project, to_slug, sent_at: 1, replied_at: null })
  const rows = [
    { slug: "open-one", state: "open", archived: 0 },
    { slug: "archived-one", state: "archived", archived: 1 },
  ]
  const answerable = steerAnswerable(rows, new Set(["reylo", "proj-id"]))
  const steers = [steer("reylo", "open-one"), steer("proj-id", "archived-one"), steer("reylo", "deleted-one"), steer("nub", "deleted-one")]
  // The deleted one is still awaited under the other project's name: its rows are not visible from here.
  assert.deepEqual([...awaitedThreads(new Set(), steers, 2, answerable)], ["open-one", "deleted-one"])
  assert.deepEqual([...awaitedThreads(new Set(), steers, 2)].sort(), ["archived-one", "deleted-one", "open-one"], "without the filter every unanswered steer counts")
})

test("a steer the fence does not name is no wait: it cannot hold an agent's until-activity snooze", async (t) => {
  const h = harness(t)
  // One-way news ("the commit landed") expects no reply, so nothing will come back to wake the thread.
  h.storage.recordThreadSteer({ slug: WAITER, toProject: "reylo", toSlug: COPYWRITER, sentAtMs: Date.parse(h.restedAt) - 1_000 })
  h.rest([{ kind: "shell", value: "gone" }, { kind: "status", value: "needs_input" }, { kind: "for", value: "1h" }])
  assert.equal((await h.view()).wakesOnItsOwn, undefined)
  h.rest(quiet(COPYWRITER, "needs_input"))
  assert.equal((await h.view()).wakesOnItsOwn, true, "named, it is the wait")
})

test("a refused quiet park stays out of the queue while Frizz corrects the worker", async (t) => {
  const h = harness(t)
  // Never steered, never spawned: Frizz cannot honour it.
  h.rest(quiet("a-stranger"))

  const before = await h.view()
  assert.equal(before.needsYou, false, "the correction is for the worker, not the human")
  assert.equal(before.deliveryInFlight, true, "drawn as a thread about to be woken")
  await h.scheduler.tick()
  const [correction] = h.corrections()
  assert.match(correction!.fence_id, /^park:dead:/)
  assert.match(correction!.message, /NOT AWAITED/)
  assert.match(correction!.message, /`frizzctl steer`/, "the refusal names the steered-thread case")
  assert.match(correction!.message, /out of the human's queue while Frizz corrects this/)
  assert.doesNotMatch(correction!.message, /stayed in the queue/)
  assert.equal((await h.view()).needsYou, false, "still out once the correction is on its way")

  // Negative control: the same fence answering `needs_input` was a handoff, and queues.
  h.rest(quiet("a-stranger", "needs_input"))
  assert.equal((await h.view()).needsYou, true)
})

test("the rest that took the last correction is still held for it", async (t) => {
  const h = harness(t)
  for (const anchor of ["2026-12-01T10:00:00.000Z", "2026-12-01T10:10:00.000Z"]) h.storage.countParkBump(WAITER, anchor)
  h.rest(quiet("a-stranger"))
  await h.scheduler.tick()
  assert.equal(h.corrections().length, 1, "the third correction")
  assert.equal((await h.view()).needsYou, false, "this rest is the third, not a fourth")
})

test("a park that held until its named shell finished is held from the finish, not from the rest", async (t) => {
  const h = harness(t, 60 * 60_000)
  const hints: AwaitingHint[] = [{ kind: "shell", value: "b7suite" }, { kind: "status", value: "working" }, { kind: "for", value: "3h" }]
  const finishedAgo = (agoMs: number) => {
    const tele = h.rest(hints).get(WAITER)!
    tele.retiredShells = [{ id: "toolu_1", taskId: "b7suite", label: "the suite", startedAt: h.restedAt, finishedAt: new Date(h.nowMs - agoMs).toISOString() }] as never
  }
  finishedAgo(20_000)
  assert.equal((await h.view()).needsYou, false, "the suite finished 20s ago, and its notice is on its way")
  finishedAgo(PARK_CORRECTION_HOLD_MS + 1_000)
  assert.equal((await h.view()).needsYou, true, "an hour after the rest, and the finish long past")
})

// The named work ended, its wake is written, and the five-minute spacing between a thread's wakes holds it
// (wake-store.ts WAKE_QUIET_WINDOW_MS). Counted from the rest alone, the thread queued on an empty card in between.
test("a quiet park whose named run ended stays out of the queue until its held wake lands", async (t) => {
  const h = harness(t, 60 * 60_000)
  h.rest([{ kind: "run", value: "acme/app/actions/runs/77" }, { kind: "status", value: "working" }, { kind: "for", value: "3h" }])
  const outbox = createWakeDeliveryStore(h.storage.scope)
  const wakeAt = (n: number, atMs: number) => outbox.enqueue({
    id: `wake-${n}`, slug: WAITER, sessionId: `sid-${WAITER}`, fenceId: `prwatch:rnw_${n}:1`, hintKey: `prwatch:rnw_${n}`, message: "PASSED", reason: "run passed",
  }, atMs).delivery
  const lastWoken = h.nowMs - WAKE_QUIET_WINDOW_MS + 30_000
  wakeAt(1, lastWoken)
  outbox.claim("test", lastWoken, lastWoken + 60_000, 5)
  assert.equal(outbox.acknowledge("wake-1", "test", lastWoken), true)
  assert.equal((await h.view()).needsYou, true, "with no wake coming, an hour-old rest on nothing is the human's")
  const wake = wakeAt(2, h.nowMs - 4 * 60_000)
  assert.equal(wake.nextAttemptAt, h.nowMs + 30_000, "written four minutes ago, and held")
  const held = await h.view()
  assert.equal(held.needsYou, false, "the run's own report is about to wake it")
  assert.equal(held.deliveryInFlight, true, "drawn as a thread about to be woken")
  h.setClock(wake.nextAttemptAt + PARK_CORRECTION_HOLD_MS)
  assert.equal((await h.view()).needsYou, true, "a wake that never lands does not hide the thread")
})

test("a refused park answering `needs_input` is the human's at once, and the correction says so", async (t) => {
  const h = harness(t)
  h.rest(quiet("a-stranger", "needs_input"))
  assert.equal((await h.view()).needsYou, true)
  await h.scheduler.tick()
  const [correction] = h.corrections()
  assert.match(correction!.message, /NOT AWAITED/)
  assert.match(correction!.message, /your thread is in the human's queue/)
})

test("a refused quiet park queues once the corrections run out", async (t) => {
  const h = harness(t)
  for (const anchor of ["2026-12-01T10:00:00.000Z", "2026-12-01T10:10:00.000Z", "2026-12-01T10:20:00.000Z"]) h.storage.countParkBump(WAITER, anchor)
  h.rest(quiet("a-stranger"))
  assert.equal((await h.view()).needsYou, true, "three corrected rests in a row, and the fourth goes to the human")
  await h.scheduler.tick()
  assert.deepEqual(h.corrections(), [], "and Frizz has stopped correcting it")
})

test("a refused quiet park nothing corrected queues once the hold runs out", async (t) => {
  const h = harness(t, PARK_CORRECTION_HOLD_MS + 1_000)
  h.rest(quiet("a-stranger"))
  assert.equal((await h.view()).needsYou, true)
})

test("an expired quiet park is held while Frizz wakes the worker to re-check, and queues after", async (t) => {
  const h = harness(t, 3 * 60 * 60_000 + 10_000)
  h.storage.recordThreadSteer({ slug: WAITER, toProject: "reylo", toSlug: COPYWRITER, sentAtMs: Date.parse(h.restedAt) - 1_000 })
  h.rest(quiet(COPYWRITER))
  const expiredView = await h.view()
  assert.equal(expiredView.needsYou, false, "10s past its `for:`")
  await h.scheduler.tick()
  assert.match(h.corrections()[0]!.fence_id, /^park:expired:/)
  h.setClock(h.nowMs + PARK_CORRECTION_HOLD_MS)
  assert.equal((await h.view()).needsYou, true)
})

test("a park with no `for:` is corrected, not left silent", async (t) => {
  const h = harness(t)
  h.storage.recordThreadSteer({ slug: WAITER, toProject: "reylo", toSlug: COPYWRITER, sentAtMs: Date.parse(h.restedAt) - 1_000 })
  h.rest(quiet(COPYWRITER, "watching", []))
  assert.equal((await h.view()).needsYou, false)
  await h.scheduler.tick()
  const [correction] = h.corrections()
  assert.match(correction!.fence_id, /^park:no-for:/)
  assert.match(correction!.message, /no `for:` that frizz can read/)
})

// `frizzctl watch-thread` (2026-12-10): a thread watch is a wait a `threads:` line may name, by the watched
// thread or the watch's own `thw_` id. A one-shot watch settles the moment its wake is queued, and a park
// still naming it is not corrected while that wake is on its way.
test("a thread watch parks a `threads:` line by the watched slug or its id, through its one-shot wake", async (t) => {
  const h = harness(t, 20_000, true)
  const id = "thw_0a1b2c3d4e5f"
  const copywriter = (await h.board.rebuild()).threads.find((v) => v.id === COPYWRITER)!
  h.storage.armThreadStatusWatch({
    id, slug: WAITER, targetProject: null, targetSlug: COPYWRITER, events: "rest", settleMs: 0, once: true,
    createdAtMs: h.nowMs - 60_000, expiresAtMs: h.nowMs + 3_600_000,
    cursor: JSON.stringify(watchBaseline([{ key: COPYWRITER, view: copywriter }], new Set(["rest"]))),
  })
  for (const named of [COPYWRITER, id]) {
    h.rest(quiet(named, "watching"))
    const parked = await h.view()
    assert.equal(parked.waitStatus, "watching", `\`threads: [${named}]\` is a live wait`)
    await h.scheduler.tick()
    assert.deepEqual(h.corrections(), [], named)
  }

  // The watched thread rests: the one-shot wake is queued and the watch settles, and the park that named it
  // by id is not refused while that wake is still on its way.
  const restAt = new Date(h.nowMs - 5_000).toISOString()
  h.tele.set(COPYWRITER, { turn: "idle", permPrompt: false, subAgents: [], bgShells: [], pendingQuestion: false, lastUserAt: SPAWNED, lastAssistantAt: restAt, lastActivityAt: restAt, lastAssistantText: "Draft is in `notes.md`." } as SessionTelemetry)
  await h.scheduler.tick()
  assert.equal(h.storage.getThreadStatusWatch(id)?.state, "fired")
  const sent = h.corrections()
  assert.deepEqual(sent.map((c) => c.fence_id.split(":")[0]), ["threadwatch-once"], "the wake, and no park correction")
  assert.match(sent[0]!.message, /^Thread watch thw_0a1b2c3d4e5f on «.+» \(`youare-the-dedicated-copywriter-agent`\): it came to rest/)
  assert.match(sent[0]!.message, /one-shot watch \(`--once`\), so it is no longer armed/)
  await h.scheduler.tick()
  assert.equal(h.corrections().length, 1, "said once")
})

test("negative control: with its thread watch dropped, the same `threads:` line is refused", async (t) => {
  const h = harness(t, 20_000, true)
  h.storage.armThreadStatusWatch({
    id: "thw_0a1b2c3d4e5f", slug: WAITER, targetProject: null, targetSlug: COPYWRITER, events: "rest", settleMs: 0, once: false,
    createdAtMs: h.nowMs - 60_000, expiresAtMs: h.nowMs + 3_600_000, cursor: "{\"threads\":{}}",
  })
  assert.equal(h.storage.dropThreadStatusWatch(WAITER, "thw_0a1b2c3d4e5f", h.nowMs - 30_000), true)
  h.rest(quiet(COPYWRITER, "watching"))
  await h.scheduler.tick()
  assert.match(h.corrections()[0]?.fence_id ?? "", /^park:dead:/)
})

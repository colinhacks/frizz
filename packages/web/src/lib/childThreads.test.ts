import { test } from "node:test"
import assert from "node:assert/strict"
import { activeBandThread, boardAskThread, boardQueuedThread, childHeldOnHuman, childThreadWaiting, isChildThread, queuedThread, sectionOf, threadBandAt, type ThreadView } from "@frizz/shared"
import { isPinned, queued, sectionThreads } from "../groups.ts"
import { consoleDone, consolePinned, consoleQueue, consoleRunning, consoleSnoozed } from "./consoleBoard.ts"
import { phoneBands } from "./mobileTriage.ts"
import { settledThread } from "./boardPartition.ts"
import { childThreadIndex, childThreadsOf, childThreadStartedAt, childThreadState, heldChildState, keepPlaces, missingChildThreads, railChildThread } from "./childThreads.ts"
import { queueOpsCounts } from "./queueOpsCounts.ts"
import { threadOps } from "./threadOps.ts"

// CHILD THREADS ON THE BOARD (2026-11-04): a child is no row of its own — no band, no count, no pin, no
// Done — and is drawn under its parent instead (lib/childThreads), in every state. A child held on the
// human (needsYou) stays there too (2026-12-19): its row wears the "?" or the "!", and the server
// queues its PARENT for it (ThreadView.queuedByChild).

function thread(id: string, over: Partial<ThreadView> = {}): ThreadView {
  return {
    id,
    title: id,
    status: "active",
    mechanism: null,
    humanBlocked: false,
    ready: false,
    dependsOn: [],
    externalDeps: [],
    agents: [],
    errors: [],
    warnings: [],
    runtime: "turn-idle",
    unread: false,
    archived: false,
    hasPlan: false,
    subAgents: [],
    bgShells: [],
    watches: [],
    pendingQuestion: false,
    questions: [],
    kind: "session",
    state: "open",
    spawnedAt: "2026-11-04T10:00:00.000Z",
    ...over,
  } as ThreadView
}

const NOW = Date.parse("2026-11-04T12:00:00.000Z")
const ids = (xs: readonly ThreadView[]) => xs.map((t) => t.id)

// Every way a child can sit, each of which would put an ordinary thread in some band.
const parent = thread("parent", { runtime: "running" })
const childShapes: ThreadView[] = [
  thread("c-running", { parentSlug: "parent", runtime: "running" }),
  thread("c-handoff", { parentSlug: "parent", handoffToParent: true, needsYou: false }),
  thread("c-quiet-park", { parentSlug: "parent", waitStatus: "watching", awaitingBackground: true }),
  thread("c-snoozed", { parentSlug: "parent", snooze: { kind: "until", until: "2026-11-05T00:00:00.000Z" } }),
  thread("c-pinned", { parentSlug: "parent", pinnedAt: "2026-11-04T09:00:00.000Z" }),
  thread("c-archived", { parentSlug: "parent", state: "archived", archived: true, archivedAt: "2026-11-04T11:00:00.000Z" }),
  thread("c-archived-pinned", { parentSlug: "parent", state: "archived", archived: true, pinnedAt: "2026-11-04T09:00:00.000Z" }),
  thread("c-crashed", { parentSlug: "parent", runtime: "exited", crashed: true }),
]
const gated = thread("c-perm-prompt", { parentSlug: "parent", runtime: "perm-prompt", needsYou: true })

test("the shared predicates: a child is a thread with a parent, and a hard gate holds it on the human", () => {
  assert.equal(isChildThread(parent), false)
  assert.equal(isChildThread(thread("x", { parentSlug: "" })), false, "an empty slug names no parent")
  for (const c of [...childShapes, gated]) assert.equal(isChildThread(c), true, `${c.id} is drawn under its parent, whatever its state`)
  assert.equal(childHeldOnHuman(gated), true)
  for (const c of childShapes) assert.equal(childHeldOnHuman(c), false, `${c.id} waits on no one`)
  // An archive the board has not echoed yet can still carry needsYou: it is finished, and holds nothing.
  assert.equal(childHeldOnHuman({ ...gated, state: "archived" }), false)
  assert.equal(childHeldOnHuman(thread("t", { needsYou: true })), false, "a thread with no parent is queued, not held")
  assert.equal(queuedThread(gated), false, "a child never queues: it has no row to queue on")
  assert.equal(queuedThread(thread("t", { needsYou: true })), true)
})

test("a child drawn under its parent is in no band, no count and no pin, on any board", () => {
  for (const c of [...childShapes, gated]) {
    assert.equal(sectionOf(c), null, `${c.id}: no section`)
    assert.equal(threadBandAt(c, NOW), null, `${c.id}: no band for frizzctl threads`)
    assert.equal(activeBandThread(c), false, `${c.id}: not counted as running`)
    assert.equal(boardAskThread(c), false, `${c.id}: not an ask`)
    assert.equal(queued(c), false, `${c.id}: not queued`)
    assert.equal(isPinned(c), false, `${c.id}: no pin`)
    assert.equal(settledThread(c), false, `${c.id}: never filed as Done by the partition`)
  }
  const board = [parent, ...childShapes]
  const sections = sectionThreads(board)
  for (const key of ["pinned", "active", "snoozed", "inactive"] as const) {
    assert.deepEqual(ids(sections[key]).filter((id) => id !== "parent"), [], `no child in ${key}`)
  }
  assert.deepEqual(ids(sections.active), ["parent"])
  const { pinned, queue, running } = phoneBands(sections, "fifo")
  assert.deepEqual(ids(pinned), [])
  assert.deepEqual(ids(queue), [])
  assert.deepEqual(ids(running), ["parent"], "the phone board rows the parent alone")
  assert.deepEqual(ids(consoleQueue(board, "fifo")), [])
  assert.deepEqual(ids(consoleRunning(board)), ["parent"])
  assert.deepEqual(ids(consolePinned(board)), [])
  assert.deepEqual(ids(consoleSnoozed(board)), [])
  assert.deepEqual(ids(consoleDone(board)), [])
})

test("a child at a hard gate stays under its parent, and the parent queued for it is the board's one row", () => {
  // The server's verdict for the parent of a held child (board.ts liftParentsOfHeldChildren).
  const queuedParent = thread("parent", { needsYou: true, queuedByChild: true })
  const board = [queuedParent, gated]
  assert.equal(queued(gated), false)
  assert.equal(sectionOf(gated), null)
  assert.equal(threadBandAt(gated, NOW), null)
  assert.equal(boardAskThread(gated), false)
  assert.equal(queued(queuedParent), true)
  assert.equal(boardQueuedThread({ ...queuedParent, pinnedAt: "2026-11-04T09:00:00.000Z" }), true, "a pin never quiets the gate a parent is queued for")
  assert.equal(threadBandAt(queuedParent, NOW), "rested")
  assert.deepEqual(ids(sectionThreads(board).active), ["parent"])
  assert.deepEqual(ids(consoleQueue(board, "fifo")), ["parent"])
  assert.deepEqual(ids(consoleRunning(board)), [])
  assert.deepEqual(ids(phoneBands(sectionThreads(board), "fifo").queue), ["parent"])
  assert.deepEqual(ids(childThreadsOf(board, "parent")), ["c-perm-prompt"], "listed under the parent, where its row wears the mark")
})

test("childThreadIndex lists a parent's open children, oldest dispatch first, and skips the archived", () => {
  const older = thread("c-older", { parentSlug: "parent", spawnedAt: "2026-11-04T09:00:00.000Z" })
  const archivedRunning = thread("c-archived-running", { parentSlug: "parent", state: "archived", archived: true, runtime: "running" })
  const board = [parent, ...childShapes, older, gated, archivedRunning, thread("other-child", { parentSlug: "other" })]
  assert.deepEqual(ids(childThreadsOf(board, "parent")), [
    "c-older",
    "c-archived-running",
    "c-crashed",
    "c-handoff",
    "c-perm-prompt",
    "c-pinned",
    "c-quiet-park",
    "c-running",
    "c-snoozed",
  ], "an archived child is finished and not listed — unless it is running; the gated child is listed like any other")
  assert.deepEqual(ids(childThreadsOf(board, "other")), ["other-child"])
  assert.deepEqual(childThreadsOf(board, "nobody"), [])
  assert.equal(childThreadIndex(board), childThreadIndex(board), "built once per board array")
})

test("a child's row state and clock", () => {
  const running = thread("r", { parentSlug: "p", runtime: "running", lastUserAt: "2026-11-04T11:50:00.000Z" })
  assert.equal(childThreadState(running), "running")
  assert.equal(childThreadStartedAt(running), "2026-11-04T11:50:00.000Z", "the current stretch of work, not the dispatch")
  const subAgentOut = thread("s", { parentSlug: "p", subAgents: [{ id: "a", label: "a", state: "running", startedAt: "2026-11-04T11:00:00.000Z" }] as ThreadView["subAgents"] })
  assert.equal(childThreadState(subAgentOut), "running", "at rest with its own sub-agent still going is still working")
  const rested = thread("z", { parentSlug: "p", handoffToParent: true })
  assert.equal(childThreadState(rested), "rested")
  assert.equal(childThreadStartedAt(rested), undefined, "a rested child carries no running clock")
  assert.equal(childThreadState(thread("c", { parentSlug: "p", runtime: "exited", crashed: true })), "stale")
  assert.equal(childThreadState(gated), "asking")
  assert.equal(childThreadState({ ...gated, runtime: "running", actionableInteraction: true, subAgents: [{ id: "a", label: "a", state: "running", startedAt: "2026-11-04T11:00:00.000Z" }] as ThreadView["subAgents"] }), "asking", "a gate outranks motion")
  assert.equal(childThreadState({ ...gated, state: "archived" }), "rested", "an archived child holds nothing")
})

// A child has no row of its own to say this on, so its mark has to agree with the one the same thread would wear
// as an ordinary row: "?" while it asks, "!" once it stopped (Sidebar sessionStateIndicatorFor).
test("a child held on the human reads as asking or as blocked, whatever it rests on", () => {
  const held = (over: Partial<ThreadView>) => childThreadState(thread("c", { parentSlug: "p", needsYou: true, ...over }))
  const open = { id: "qst_1", spec: { question: "Which store?", kind: "question" }, askedAt: "2026-11-04T10:30:00.000Z", standing: true }
  const networkBlock = { backend: "claude", cause: "blocked", at: "2026-11-04T10:00:00.000Z", autoResume: true } as ThreadView["networkBlock"]
  const adopted = { cardsWithHuman: { questions: ["store"], steps: 0 }, questions: [open] as unknown as ThreadView["questions"] }
  const asks: Record<string, Partial<ThreadView>> = {
    "a permission prompt": { runtime: "perm-prompt" },
    "a typed request": { actionableInteraction: true },
    "a native ask": { pendingAsk: { questions: [{ question: "Which store?", options: [{ label: "SQLite" }] }] } },
    "a question from before it was adopted": adopted,
    "that question, under a rest of its own": { ...adopted, waitStatus: "watching" },
    "that question, after a crash its parent hears of": { ...adopted, runtime: "exited", crashed: true },
    "steps from before it was adopted": { cardsWithHuman: { questions: [], steps: 1 } },
  }
  for (const [what, over] of Object.entries(asks)) assert.equal(held(over), "asking", what)
  assert.equal(held({ networkBlock }), "blocked", "a network block")
  assert.equal(held({ networkBlock, cardsWithHuman: { questions: [], steps: 1 } }), "blocked", "a network block, with steps still owed")
  assert.equal(held({}), "blocked", "a sign-in failure, which the view does not name")
  assert.equal(heldChildState(["running", "blocked", "asking"]), "asking")
  assert.equal(heldChildState(["running", "blocked"]), "blocked")
  assert.equal(heldChildState(["running", "rested", "stale"]), undefined)
})

test("a child that only answered another thread is at rest, not waiting", () => {
  const replied = thread("c", { parentSlug: "p", waitStatus: "watching", peerReply: true })
  assert.deepEqual([childThreadWaiting(replied), railChildThread(replied)], [false, false])
  const watching = { ...replied, wakesOnItsOwn: true }
  assert.deepEqual([childThreadWaiting(watching), railChildThread(watching)], [true, true], "unless something of its own will still wake it")
})

test("the ops over a prompt box count the children threadOps lists, beside the sub-agents", () => {
  const children = [childShapes[0]!, childShapes[1]!]
  assert.deepEqual(ids(threadOps(parent, [], children).children), ids(children))
  assert.deepEqual(threadOps(parent).children, [], "no children unless the caller reads them")
  const counts = queueOpsCounts(parent, [], children)
  const child = counts.find((c) => c.key === "child")
  assert.ok(child)
  assert.equal(child.n, 2)
  assert.equal(`${child.n} ${child.many}`, "2 child threads")
  assert.deepEqual(child.states, ["running", "rested"])
  assert.equal(queueOpsCounts(parent).some((c) => c.key === "child"), false, "an empty kind is dropped")
  assert.deepEqual(queueOpsCounts(parent, [], [childShapes[0]!, gated]).find((c) => c.key === "child")?.states, ["running", "asking"], "the count's mark can see the held child")
})

test("the sidebar draws a child only while it has something going on of its own", () => {
  const onRail = [...childShapes, gated].filter(railChildThread)
  assert.deepEqual(ids(onRail), ["c-running", "c-quiet-park", "c-crashed", "c-perm-prompt"])
  assert.deepEqual(ids([...childShapes, gated].filter(childThreadWaiting)), ["c-quiet-park"], "only the child parked on a wait of its own reads waiting")
  // The parent's own surfaces still list every open child, resting on a handoff or not.
  assert.ok(ids(childThreadsOf([parent, ...childShapes], "parent")).includes("c-handoff"))
})

test("a parent says how many children a board left out, and reading them moves no row already drawn", () => {
  const working = thread("c-late", { parentSlug: "parent", runtime: "running", spawnedAt: "2026-11-04T10:30:00.000Z" })
  const early = thread("c-early", { parentSlug: "parent", spawnedAt: "2026-11-04T10:10:00.000Z" })
  const family = thread("parent", { openChildren: 2 })
  assert.equal(missingChildThreads([family, working], family), 1)
  assert.equal(missingChildThreads([family, working, early], family), 0)
  assert.equal(missingChildThreads([family], undefined), 0)
  const before = childThreadsOf([family, working], "parent")
  const after = childThreadsOf([family, working, early], "parent")
  assert.deepEqual(ids(after), ["c-early", "c-late"])
  assert.deepEqual(ids(keepPlaces(before, after)), ["c-late", "c-early"])
  assert.deepEqual(ids(keepPlaces(after, before)), ["c-late"], "a child that is gone leaves no row")
  assert.deepEqual(queueOpsCounts(family, [], before, 1).map(({ key, n, states }) => ({ key, n, states })), [{ key: "child", n: 2, states: ["running", "rested"] }])
})

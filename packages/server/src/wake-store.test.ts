import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createStorage } from "./storage.ts"
import { createWakeDeliveryStore, isQuietWindowExempt, WAKE_QUIET_WINDOW_MS, type WakeDeliveryInput } from "./wake-store.ts"

// The outbox's own half of wake coalescing: the QUIET WINDOW is carried by `next_attempt_at` at enqueue,
// so `claim` needs no new rule, and `adopt` is how the scheduler's merge leases a held row beside a
// claimed one. The scheduler's half — the merge itself — is pinned in scheduler.test.ts ("coalesce:").

function store(quietWindowMs?: number) {
  const storage = createStorage(join(mkdtempSync(join(tmpdir(), "frizz-wake-")), "ui.db"), "p")
  return { storage, outbox: createWakeDeliveryStore(storage.scope, quietWindowMs === undefined ? {} : { quietWindowMs }) }
}

function wake(id: string, over: Partial<WakeDeliveryInput> = {}): WakeDeliveryInput {
  return { id, slug: "t", sessionId: "sid", fenceId: `fence:${id}`, hintKey: `key:${id}`, message: `message ${id}`, reason: `reason ${id}`, ...over }
}

const T0 = Date.parse("2026-09-03T13:00:00.000Z")

test("quiet window: a wake enqueued after a handoff is due when the window ends; the first one is due at once", () => {
  const { storage, outbox } = store()
  assert.equal(outbox.enqueue(wake("a"), T0).delivery.nextAttemptAt, T0, "no handoff yet")
  const a = outbox.claim("me", T0, T0 + 30_000, 6)!
  assert.ok(outbox.acknowledge(a.id, "me", T0 + 1_000))

  const b = outbox.enqueue(wake("b"), T0 + 60_000).delivery
  assert.equal(b.nextAttemptAt, T0 + 1_000 + WAKE_QUIET_WINDOW_MS, "measured from the delivery, not from the enqueue")
  assert.equal(outbox.claim("me", T0 + 60_000, T0 + 90_000, 6), undefined, "not claimable inside the window")
  assert.equal(outbox.claim("me", b.nextAttemptAt - 1, T0 + 90_000, 6), undefined)
  assert.equal(outbox.claim("me", b.nextAttemptAt, b.nextAttemptAt + 30_000, 6)?.id, "b", "claimable the instant it ends")
  storage.close()
})

test("quiet window: a SENT wake is a handoff too — the turn began when the frame went out, not when it was confirmed", () => {
  const { storage, outbox } = store()
  outbox.enqueue(wake("a"), T0)
  const a = outbox.claim("me", T0, T0 + 30_000, 6)!
  assert.ok(outbox.markSent(a.id, "me", T0 + 5_000, T0 + 65_000))
  assert.equal(outbox.enqueue(wake("b"), T0 + 10_000).delivery.nextAttemptAt, T0 + 5_000 + WAKE_QUIET_WINDOW_MS)
  storage.close()
})

test("quiet window: a second question-fence correction is due at once, seconds after the first was handed over", () => {
  // The worker that gets its fence wrong twice (found 2026-10-13 with a scripted worker on a real broker:
  // the first correction landed 1.3s after the rest, the second was queued a tick later and held until
  // the first one's handoff + 5m, with the question still not in front of the human).
  const { storage, outbox } = store()
  const first = "park:question-fence:2026-10-13T23:21:57.847Z"
  const second = "park:question-fence:2026-10-13T23:21:59.265Z"
  outbox.enqueue(wake("first", { fenceId: first, hintKey: first }), T0)
  const sent = outbox.claim("me", T0, T0 + 30_000, 6)!
  assert.ok(outbox.markSent(sent.id, "me", T0 + 7, T0 + 60_007))
  assert.equal(outbox.enqueue(wake("second", { fenceId: second, hintKey: second }), T0 + 10_000).delivery.nextAttemptAt, T0 + 10_000)
  // …and so is a first correction that follows any other wake: a timer's turn that ends on a broken fence.
  outbox.enqueue(wake("timer", { hintKey: "timer:tmr_1" }), T0 + 400_000)
  outbox.acknowledge(outbox.claim("me", T0 + 400_000, T0 + 430_000, 6)!.id, "me", T0 + 400_000)
  const third = "park:question-fence:2026-10-13T23:29:00.000Z"
  assert.equal(outbox.enqueue(wake("third", { fenceId: third, hintKey: third }), T0 + 402_000).delivery.nextAttemptAt, T0 + 402_000)
  storage.close()
})

test("quiet window: an answer and a limit resume are not held; the exemption is by hint-key prefix", () => {
  assert.equal(isQuietWindowExempt("answers:abc123"), true)
  assert.equal(isQuietWindowExempt("limit:session"), true)
  assert.equal(isQuietWindowExempt("limit:model-switch"), true)
  // The interrupt note reports children the human's own send just killed; the worker is mid-turn on
  // that send and must hear it before it rests on a dead id (see interruptEndedSubAgentsMessage).
  assert.equal(isQuietWindowExempt("interrupt-ended:1700000000000"), true)
  // The sign-off nudge and the fence corrections answer the worker's own rest — the card the human is
  // reading now. An EXPIRED park is a scheduled re-check, and stays held.
  assert.equal(isQuietWindowExempt("signoff:rest"), true)
  assert.equal(isQuietWindowExempt("park:dead:2026-09-25T21:59:41.787Z"), true)
  assert.equal(isQuietWindowExempt("park:retired:2026-09-25T21:59:41.787Z"), true)
  assert.equal(isQuietWindowExempt("park:nameless:2026-09-25T21:59:41.787Z"), true)
  assert.equal(isQuietWindowExempt("park:needs-input:2026-10-20T10:04:00.000Z"), true)
  assert.equal(isQuietWindowExempt("park:question-fence:2026-10-20T10:04:00.000Z"), true)
  // The retired open-question refusal's cause: nothing mints it, and it is not a prefix of the one above.
  assert.equal(isQuietWindowExempt("park:question:2026-09-25T21:59:41.787Z"), false)
  assert.equal(isQuietWindowExempt("park:done-open-question:2026-10-20T10:04:00.000Z"), true)
  assert.equal(isQuietWindowExempt("park:expired:2026-09-25T21:59:41.787Z"), false)
  assert.equal(isQuietWindowExempt("prwatch:prw_1"), false)
  // A command watch's wake ends the park that named it — the row settles as the wake is queued — so it
  // is not held. A timer's row stays armed until its wake is delivered, so its park holds and it waits.
  assert.equal(isQuietWindowExempt("cmdwatch:cmw_830cf4a68fbd"), true)
  assert.equal(isQuietWindowExempt("cmdwatch-expired:cmw_830cf4a68fbd"), true)
  assert.equal(isQuietWindowExempt("cmdwatch-cancelled:cmw_830cf4a68fbd"), true)
  assert.equal(isQuietWindowExempt("timer:tmr_1"), false)
  // A thread watch: a one-shot's wake settles its row like a command watch's, so it is not held; an armed
  // watch's pass wakes merge like a board watch's.
  assert.equal(isQuietWindowExempt("threadwatch-once:thw_0a1b2c3d4e5f:9f8e7d6c"), true)
  assert.equal(isQuietWindowExempt("threadwatch:thw_0a1b2c3d4e5f:9f8e7d6c"), false)
  assert.equal(isQuietWindowExempt("boardwatch:bdw_0a1b2c3d4e5f:9f8e7d6c"), false)
  const { storage, outbox } = store()
  outbox.enqueue(wake("a"), T0)
  outbox.acknowledge(outbox.claim("me", T0, T0 + 30_000, 6)!.id, "me", T0)
  assert.equal(outbox.enqueue(wake("held"), T0 + 1_000).delivery.nextAttemptAt, T0 + WAKE_QUIET_WINDOW_MS)
  assert.equal(outbox.enqueue(wake("ans", { hintKey: "answers:abc" }), T0 + 2_000).delivery.nextAttemptAt, T0 + 2_000)
  assert.equal(outbox.enqueue(wake("lim", { hintKey: "limit:session" }), T0 + 3_000).delivery.nextAttemptAt, T0 + 3_000)
  assert.equal(outbox.claim("me", T0 + 3_000, T0 + 33_000, 6)?.id, "ans", "the exempt rows are due, oldest first")
  assert.equal(outbox.claim("me", T0 + 3_000, T0 + 33_000, 6)?.id, "lim")
  assert.equal(outbox.claim("me", T0 + 3_000, T0 + 33_000, 6), undefined, "the held one is still held")
  storage.close()
})

test("quiet window: the window is per THREAD — another thread's handoff holds nothing here", () => {
  const { storage, outbox } = store()
  outbox.enqueue(wake("a", { slug: "other" }), T0)
  outbox.acknowledge(outbox.claim("me", T0, T0 + 30_000, 6)!.id, "me", T0)
  assert.equal(outbox.enqueue(wake("b"), T0 + 1_000).delivery.nextAttemptAt, T0 + 1_000)
  storage.close()
})

test("adopt leases a held row where claim will not, and refuses a row that is not pending", () => {
  const { storage, outbox } = store()
  outbox.enqueue(wake("a"), T0)
  outbox.acknowledge(outbox.claim("me", T0, T0 + 30_000, 6)!.id, "me", T0)
  const held = outbox.enqueue(wake("b"), T0 + 1_000).delivery
  assert.ok(held.nextAttemptAt > T0 + 1_000)
  assert.equal(outbox.claim("me", T0 + 1_000, T0 + 31_000, 6), undefined)
  const adopted = outbox.adopt("b", "me", T0 + 1_000, T0 + 31_000, 6)
  assert.equal(adopted?.state, "leased")
  assert.equal(adopted?.attempts, 1, "an adoption is an attempt, like a claim")
  assert.equal(adopted?.leaseOwner, "me")
  assert.equal(outbox.adopt("b", "me", T0 + 1_000, T0 + 31_000, 6), undefined, "already leased")
  assert.equal(outbox.adopt("a", "me", T0 + 1_000, T0 + 31_000, 6), undefined, "already delivered")
  assert.equal(outbox.adopt("nope", "me", T0 + 1_000, T0 + 31_000, 6), undefined)
  storage.close()
})

// A claim counts an attempt, and the cap on attempts is there to stop retrying a delivery that fails. A
// caller that found it could not even decide whether to send hands the row back with the count undone.
test("release hands a claimed row back unsent and uncounted, due at the time given, and never a row that was sent", () => {
  const { storage, outbox } = store(0)
  outbox.enqueue(wake("a"), T0)
  for (let pass = 0; pass < 10; pass++) {
    const at = T0 + pass * 30_000
    const claimed = outbox.claim("me", at, at + 30_000, 6)
    assert.equal(claimed?.attempts, 1, `pass ${pass}: the cap of six is never reached by releasing`)
    assert.equal(outbox.claim("me", at, at + 30_000, 6), undefined, "leased: not claimable twice")
    assert.equal(outbox.release("a", "someone-else", at, at + 30_000, "not yours"), false, "only its owner releases it")
    assert.equal(outbox.release("a", "me", at, at + 30_000, "capacity unconfirmed"), true)
    const back = outbox.get("a")!
    assert.deepEqual([back.state, back.attempts, back.nextAttemptAt, back.lastError, back.leaseOwner], ["pending", 0, at + 30_000, "capacity unconfirmed", null])
    assert.equal(outbox.claim("me", at + 29_999, at + 60_000, 6), undefined, "not before its time")
  }
  const sent = outbox.claim("me", T0 + 300_000, T0 + 330_000, 6)!
  outbox.markSent(sent.id, "me", T0 + 300_001, T0 + 360_000)
  assert.equal(outbox.release("a", "me", T0 + 300_002, T0 + 330_000, "too late"), false, "a wake that went out is settled by its confirmation")
  assert.equal(outbox.get("a")?.state, "leased")
  storage.close()
})

test("adopt honours the attempt cap exactly as claim does", () => {
  const { storage, outbox } = store(0)
  outbox.enqueue(wake("a"), T0)
  assert.equal(outbox.adopt("a", "me", T0, T0 + 30_000, 0), undefined, "cap of zero: never")
  assert.equal(outbox.adopt("a", "me", T0, T0 + 30_000, 1)?.attempts, 1)
  storage.close()
})

test("pendingFor lists a thread's pending rows in creation order, held or not, and nothing else", () => {
  const { storage, outbox } = store()
  outbox.enqueue(wake("a"), T0)
  outbox.acknowledge(outbox.claim("me", T0, T0 + 30_000, 6)!.id, "me", T0)
  outbox.enqueue(wake("c"), T0 + 2_000)
  outbox.enqueue(wake("b"), T0 + 1_000)
  outbox.enqueue(wake("elsewhere", { slug: "other" }), T0 + 1_000)
  outbox.enqueue(wake("old-session", { sessionId: "sid-old" }), T0 + 1_000)
  assert.deepEqual(outbox.pendingFor("t", "sid").map((d) => d.id), ["b", "c"])
  outbox.adopt("b", "me", T0 + 3_000, T0 + 33_000, 6)
  assert.deepEqual(outbox.pendingFor("t", "sid").map((d) => d.id), ["c"], "a leased row is no longer pending")
  storage.close()
})

test("a repeat enqueue of the same fence returns the existing row and leaves its window alone", () => {
  const { storage, outbox } = store()
  outbox.enqueue(wake("a"), T0)
  outbox.acknowledge(outbox.claim("me", T0, T0 + 30_000, 6)!.id, "me", T0)
  const first = outbox.enqueue(wake("b"), T0 + 1_000)
  assert.equal(first.effect, "created")
  const again = outbox.enqueue(wake("b"), T0 + WAKE_QUIET_WINDOW_MS + 60_000)
  assert.equal(again.effect, "existing")
  assert.equal(again.delivery.nextAttemptAt, first.delivery.nextAttemptAt)
  assert.equal(again.delivery.createdAt, T0 + 1_000)
  storage.close()
})

test("a window of zero disables the hold", () => {
  const { storage, outbox } = store(0)
  outbox.enqueue(wake("a"), T0)
  outbox.acknowledge(outbox.claim("me", T0, T0 + 30_000, 6)!.id, "me", T0)
  assert.equal(outbox.enqueue(wake("b"), T0 + 1_000).delivery.nextAttemptAt, T0 + 1_000)
  assert.equal(outbox.claim("me", T0 + 1_000, T0 + 31_000, 6)?.id, "b")
  storage.close()
})

test("finished wakes past the cap are deleted a batch at a time, oldest first, and an open one never is", () => {
  const { storage, outbox } = store(0)
  outbox.enqueue(wake("open"), T0)
  const finish = (n: number) => {
    outbox.enqueue(wake(`w${n}`), T0 + n)
    outbox.confirm(`w${n}`, T0 + n)
  }
  for (let n = 1; n <= 2_101; n++) finish(n)
  assert.equal(outbox.list().length, 2_102, "a full batch is not past the cap yet when the last one is enqueued")
  finish(2_102)
  const kept = outbox.list().map((d) => d.id)
  assert.equal(kept.length, 2_002, "2,000 finished, the open one and the one just enqueued")
  assert.deepEqual(kept.slice(0, 2), ["open", "w102"])
  storage.close()
})

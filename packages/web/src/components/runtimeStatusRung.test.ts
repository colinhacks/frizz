import assert from "node:assert/strict"
import test from "node:test"
import type { ThreadView } from "@frizz/shared"
import { restingCardWins, runtimeStatusRung } from "./runtimeStatusRung.ts"

// IS THE RESTING CARD THE RUNG THAT WINS (2026-12-02, pullfrog on colinhacks/frizz#166)? The shell carries a
// kept sign-off's words into the resting card only then (lib/restatedFences restingStatement). A thread can
// be at rest on a fence, so `showsRestingCard` holds, while a rung above takes the slot, and the words would
// then go with a card nobody draws.

const resting = {
  id: "t", kind: "session", foreign: false, runtime: "turn-idle", awaitingBackground: true, snooze: undefined,
  lastFence: { kind: "awaiting", body: "", hints: [{ kind: "title", value: "Waits on the merge" }] },
} as unknown as ThreadView
const at = (patch: Record<string, unknown>) => ({ ...resting, ...patch }) as unknown as ThreadView
const rung = (thread: ThreadView, running = false) => runtimeStatusRung({ thread, showWorking: running, registeredDone: false, restedCard: false })

test("a thread at rest on its fence, with nothing above it, draws the resting card", () => {
  assert.equal(rung(resting), "resting")
  assert.equal(restingCardWins(resting, false), true)
})

test("every rung above the resting card takes the slot from it", () => {
  const above: [string, ThreadView, boolean][] = [
    ["snooze", at({ snooze: { kind: "until", until: new Date(Date.now() + 3_600_000).toISOString() } }), false],
    ["snooze", at({ snooze: { kind: "activity", since: new Date().toISOString() } }), false],
    ["pending-ask", at({ foreign: true, pendingAsk: { questions: [] } }), false],
    ["limit-pause", at({ limitPause: { backend: "claude", window: "five_hour", at: new Date().toISOString() } }), false],
    ["provider-fault", at({ providerFault: { backend: "claude", category: "authentication_required" } }), false],
    ["provider-error", at({ providerError: { message: "overloaded" } }), false],
    ["working", resting, true],
  ]
  for (const [name, thread, running] of above) {
    assert.equal(rung(thread, running), name, `${name} wins the slot`)
    assert.equal(restingCardWins(thread, running), false, `${name}: no resting card, so nothing is carried into it`)
  }
  // A snooze that has already run out is no snooze.
  assert.equal(restingCardWins(at({ snooze: { kind: "until", until: new Date(Date.now() - 60_000).toISOString() } }), false), true)
})

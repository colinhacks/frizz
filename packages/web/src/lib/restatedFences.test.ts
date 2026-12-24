import { test } from "node:test"
import assert from "node:assert/strict"
import { splitFenceBlocks } from "./fenceBlocks.ts"
import type { ThreadView } from "@frizz/shared"
import { type FenceLike, restOf, restatedByRestingCard, restatesFence, restingCardFence, restingStatement } from "./restatedFences.ts"

const fence = (body: string) => `\`\`\`awaiting\n${body}\n\`\`\``
// The fence the resting card draws, parsed the way the transcript parses a message's.
const parsed = (body: string): FenceLike => {
  const seg = splitFenceBlocks(fence(body)).find((s) => s.kind === "fence")
  if (!seg || seg.kind !== "fence") throw new Error("no fence")
  return { body: seg.body, hints: seg.hints }
}
const STEPS = "title: Add the staging DNS record\nsteps:\n  - In the DNS provider, add a CNAME record for staging.\n\n    The values are in the deploy notes.\n---\nThe provider emails a confirmation once the record resolves."
const human = (text: string) => ({ role: "user", text })
const wake = (text: string) => ({ role: "user", text, wake: true })
const say = (text: string) => ({ role: "assistant", text })

test("the resting card restates an earlier fence when it lists every one of that fence's steps", () => {
  assert.equal(restatesFence(parsed(STEPS), parsed(STEPS)), true)
  // The same steps under a new title and prose: the to-do list the earlier card showed is the same list.
  assert.equal(restatesFence(parsed(STEPS.replace("Add the staging DNS record", "Staging is next")), parsed(STEPS)), true)
  // A step the resting card no longer lists keeps the earlier card: it is the only place that step is shown.
  assert.equal(restatesFence(parsed("steps:\n  - Something else entirely."), parsed(STEPS)), false)
  // A fence with no steps is restated only by the same title and prose.
  const needs = "title: Merge acme/app#391\nstatus: needs_input\nfor: 1h\n---\nCI is green."
  assert.equal(restatesFence(parsed(needs), parsed(needs)), true)
  assert.equal(restatesFence(parsed(needs.replace("CI is green.", "CI is green again.")), parsed(needs)), false)
  assert.equal(restatesFence(parsed(STEPS), parsed(needs)), false)
  // An empty fence says nothing a card would show.
  assert.equal(restatesFence(parsed("status: needs_input\nfor: 1h"), parsed("status: needs_input\nfor: 1h")), false)
})

test("the repeated-card shape: the write-up's card goes, since the resting card restates it", () => {
  const messages = [
    wake("Answers to earlier questions:\n1. `keep-dns-provider` → Stay on the current DNS provider"),
    say(`The DNS provider stays.\n\n${fence(STEPS)}`),
    { role: "user", text: "Done, from the docs thread.", peerFrom: "docs" },
    say(fence(STEPS)),
  ]
  assert.deepEqual([...restatedByRestingCard(messages, 3, parsed(STEPS))], [1])
  // No resting card, nothing restated.
  assert.deepEqual([...restatedByRestingCard(messages, 3, undefined)], [])
})

test("only since the human last came in", () => {
  const messages = [human("Set staging up."), say(`First try.\n\n${fence(STEPS)}`), human("That failed, try again."), say(`Second try.\n\n${fence(STEPS)}`), wake("✅"), say(fence(STEPS))]
  assert.deepEqual([...restatedByRestingCard(messages, 5, parsed(STEPS))], [3])
})

test("a message keeps its fences unless the resting card restates every one", () => {
  const two = `Two waits.\n\n${fence(STEPS)}\n\n${fence("title: Other\nsteps:\n  - Approve the deploy.")}`
  assert.deepEqual([...restatedByRestingCard([human("Go."), say(two), say(fence(STEPS))], 2, parsed(STEPS))], [])
})

// Regression: a needs_input sign-off with a title and a body, a PR-watch wake
// with nothing new, and a re-rest on the same fence with no body.
const SIGN_OFF = "prs: [acme/atlas#160]\nstatus: needs_input\nfor: 180d\ntitle: Map filter drawer PR acme/atlas#160 waits on a maintainer's merge\n---\nThe review and checks passed after the last update. Only the merge is left."
const RE_REST = SIGN_OFF.slice(0, SIGN_OFF.indexOf("\n---"))
const kept = (text: string) => ({ role: "assistant", text, keptSignOff: "newest" as const })

// What the resting card draws, and which earlier messages draw nothing for it, while it takes the slot.
const card = (messages: Parameters<typeof restingCardFence>[0], cut: number, resting: FenceLike | undefined) => {
  const fence = restingCardFence(messages, cut, resting)
  return { carried: fence !== resting ? fence?.body : undefined, restated: [...restatedByRestingCard(messages, cut, fence)] }
}

test("a re-rest on the title alone carries the sign-off's body into the resting card, and the sign-off draws nothing", () => {
  const messages = [human("Ship the map filter drawer."), kept(`Opened #160.\n\n${fence(SIGN_OFF)}`), wake("CI passed"), say(fence(RE_REST))]
  assert.deepEqual(card(messages, 3, parsed(RE_REST)), { carried: parsed(SIGN_OFF).body, restated: [1] })
  assert.deepEqual(card(messages, 3, undefined), { carried: undefined, restated: [] })
})

test("quiet re-rests between them are stepped over, and draw nothing either", () => {
  const messages = [human("Go."), kept(fence(SIGN_OFF)), wake("CI passed"), say(fence(RE_REST)), wake("Review approved"), say(fence(RE_REST))]
  assert.deepEqual(card(messages, 5, parsed(RE_REST)), { carried: parsed(SIGN_OFF).body, restated: [3, 1] })
})

test("a title with no words is restated by the same title over any words", () => {
  assert.equal(restatesFence(parsed(SIGN_OFF), parsed(RE_REST)), true)
  assert.equal(restatesFence(parsed(RE_REST), parsed(SIGN_OFF)), false)
})

test("nothing is carried unless the two are one wait with nothing new", () => {
  const at = (earlier: string, resting: string, mark: "newest" | "earlier" | null = "newest") =>
    card([human("Go."), { role: "assistant", text: fence(earlier), keptSignOff: mark ?? undefined }, wake("CI passed"), say(fence(resting))], 3, parsed(resting))
  const none = { carried: undefined, restated: [] }
  // A different title is a new wait, and keeps its own card.
  assert.deepEqual(at(SIGN_OFF, RE_REST.replace("waits on a maintainer's merge", "needs a rebase")), none)
  // A re-rest with a body of its own says something new: both keep their words.
  assert.deepEqual(at(SIGN_OFF, `${RE_REST}\n---\nRebased onto main; still only the merge left.`), none)
  // No title on the resting fence: nothing names it as the same wait.
  assert.deepEqual(at("status: needs_input\n---\nWaiting on the merge.", "status: needs_input"), none)
  // An earlier fence with no body has nothing to carry, and the resting card restates it.
  assert.deepEqual(at(RE_REST, RE_REST), { carried: undefined, restated: [1] })
  // Steps on either side: the to-do list has its own rule (restatesFence).
  assert.deepEqual(at(`${RE_REST}\nsteps:\n  - Merge it.\n---\nGreen.`, RE_REST), none)
  assert.deepEqual(at(SIGN_OFF, `${RE_REST}\nsteps:\n  - Merge it.`), none)
  // A fence that names questions: its prose belongs beside the question cards.
  assert.deepEqual(at(`${RE_REST}\nquestions: [merge-now]\n---\nShould I merge?`, RE_REST), none)
  // Only the newest kept sign-off, the one whose card the resting card would repeat.
  assert.deepEqual(at(SIGN_OFF, RE_REST, "earlier"), none)
  assert.deepEqual(at(SIGN_OFF, RE_REST, null), none)
  // …and only since the human last came in.
  assert.deepEqual(card([kept(fence(SIGN_OFF)), human("Any news?"), say(fence(RE_REST))], 2, parsed(RE_REST)), none)
})

test("a new wait between them stops the walk", () => {
  const other = "status: needs_input\ntitle: Something else\n---\nA different wait."
  const messages = [human("Go."), kept(fence(SIGN_OFF)), wake("CI passed"), say(fence(other)), wake("ping"), say(fence(RE_REST))]
  assert.equal(card(messages, 5, parsed(RE_REST)).carried, undefined)
})

// The thread the transcript is at rest on, its resting fence the re-rest's or the pasted-back copy's.
const restingOn = (body: string, patch: Record<string, unknown> = {}) =>
  ({ id: "t", kind: "session", foreign: false, runtime: "turn-idle", awaitingBackground: true, lastFence: { kind: "awaiting", ...parsed(body) }, ...patch }) as unknown as ThreadView
const SNOOZES = [{ kind: "until", until: new Date(Date.now() + 3_600_000).toISOString() }, { kind: "activity", since: new Date().toISOString() }] as const

// What the shell hides for the thread at rest, as ThreadSurface asks it.
const hides = (messages: Parameters<typeof restingStatement>[0], thread: ThreadView) => {
  const rest = restOf(thread, false)
  return restingStatement(messages, messages.length - 1, rest.fence, rest.cardWins)
}

test("the handoff is carried only while the resting card takes the slot", () => {
  const messages = [human("Ship the map filter drawer."), kept(`Opened #160.\n\n${fence(SIGN_OFF)}`), wake("CI passed"), say(fence(RE_REST))]
  assert.deepEqual(restOf(restingOn(RE_REST), false).cardWins, true)
  assert.deepEqual(hides(messages, restingOn(RE_REST)), { restated: new Set([1]), handoff: parsed(SIGN_OFF).body })
  // A snooze in the slot instead (components/runtimeStatusRung restingCardWins): no resting card draws, so
  // nothing is carried and the sign-off keeps its own card and its words. The re-rest is still the same wait
  // with nothing new, so it folds into the sign-off's card rather than drawing a second one in place.
  // A re-rest with a different title is a new wait: it draws in place, beside the sign-off's card.
  const other = RE_REST.replace("waits on a maintainer's merge", "needs a rebase")
  for (const snooze of SNOOZES) {
    assert.deepEqual(restOf(restingOn(RE_REST, { snooze }), false).cardWins, false, snooze.kind)
    assert.deepEqual(hides(messages, restingOn(RE_REST, { snooze })), { restated: new Set([3]), handoff: undefined }, snooze.kind)
    assert.deepEqual(hides([...messages.slice(0, 3), say(fence(other))], restingOn(other, { snooze })), { restated: new Set(), handoff: undefined }, snooze.kind)
  }
})

test("a snoozed thread draws a pasted-back fence once, in place of the resting card", () => {
  // The repeated-card shape: the same to-do fence pasted back after a wake. At rest, the resting card states it
  // and the earlier copy goes. With a snooze in the slot, the last fence draws in place (FenceCard)
  // and states the same thing, so the earlier copy goes too: one card either way (pullfrog on #166).
  const messages = [wake("Answers to earlier questions:\n1. `keep-dns-provider` → Stay on the current DNS provider"), say(`The DNS provider stays.\n\n${fence(STEPS)}`), { role: "user", text: "Done, from the docs thread.", peerFrom: "docs" }, say(fence(STEPS))]
  assert.deepEqual([...hides(messages, restingOn(STEPS)).restated], [1])
  for (const snooze of SNOOZES) assert.deepEqual([...hides(messages, restingOn(STEPS, { snooze })).restated], [1], snooze.kind)
  // …and so does any rung above the resting card: a frozen ask on a foreign session, a provider fault.
  assert.deepEqual([...hides(messages, restingOn(STEPS, { foreign: true, pendingAsk: { questions: [] } })).restated], [1])
  assert.deepEqual([...hides(messages, restingOn(STEPS, { providerFault: { backend: "claude", category: "authentication_required" } })).restated], [1])
  // The fence the thread rests on is the same either way; only who states it differs.
  assert.deepEqual(restOf(restingOn(STEPS, { snooze: SNOOZES[0] }), false).fence, restOf(restingOn(STEPS), false).fence)
})

test("historical stretches deduplicate repeated same-stretch steps cards too, while preserving copies across human turns", () => {
  const MORE_STEPS = "title: Add staging\nsteps:\n  - In the DNS provider, add a CNAME record for staging.\n  - Send the launch email."
  // Two identical steps fences in an older stretch (only a wake between them), then the human replied:
  // the first sign-off keeps the card and the post-wake repeat is hidden.
  const sameStretch = [
    { role: "user", text: "Handle the DNS records." },
    { ...say(`Landed.\n\n${fence(STEPS)}`), signOff: true },
    wake("CI passed"),
    { ...say(fence(STEPS)), signOff: true },
    { role: "user", text: "Done 1 of 1:\n- [x] Add staging in the DNS provider." },
    { ...say("Got it."), signOff: true },
  ]
  assert.deepEqual([...restingStatement(sameStretch, 5, undefined, false).restated], [3])

  // A strict superset later in the same stretch supersedes the earlier subset.
  const superset = [
    { role: "user", text: "Handle the DNS records." },
    { ...say(`First step.\n\n${fence(STEPS)}`), signOff: true },
    wake("CI passed"),
    { ...say(`Two steps now.\n\n${fence(MORE_STEPS)}`), signOff: true },
    { role: "user", text: "Done" },
    { ...say("Thanks."), signOff: true },
  ]
  assert.deepEqual([...restingStatement(superset, 5, undefined, false).restated], [1])

  // Across a human turn (different stretches): both keep their cards.
  const acrossHuman = [
    { role: "user", text: "Handle the DNS records." },
    { ...say(fence(STEPS)), signOff: true },
    { role: "user", text: "Not yet." },
    { ...say(fence(STEPS)), signOff: true },
    { role: "user", text: "Done" },
    { ...say("Thanks."), signOff: true },
  ]
  assert.deepEqual([...restingStatement(acrossHuman, 5, undefined, false).restated], [])

  // Rigor with collapsing (`doneTurnStart`): a pre-`done` steps sign-off folded by collapsing yields to a
  // visible post-`done` sign-off carrying the same steps in the same stretch.
  const doneThenReopen = [
    { role: "user", text: "Handle the DNS records." },
    { ...say(`First.\n\n${fence(STEPS)}`), signOff: true },
    { role: "assistant", kind: "event", boundary: "rest", text: "Agent rested" },
    { ...say("Done.\n\n```done\n- Shipped.\n```"), signOff: true },
    { role: "assistant", kind: "event", boundary: "rest", text: "Agent rested" },
    wake("Peer steer: reverted"),
    { ...say(`Reopened.\n\n${fence(STEPS)}`), signOff: true },
    { role: "user", text: "Done" },
    { ...say("Thanks."), signOff: true },
  ]
  assert.deepEqual([...restingStatement(doneThenReopen, 8, undefined, false).restated], [1])
})

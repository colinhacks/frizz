import { test } from "node:test"
import assert from "node:assert/strict"
import { SIGNOFF_NUDGE_MESSAGE } from "@frizz/shared"
import { foldCounts, stretchFoldRanges, type FoldMsg } from "./stretchFolds.ts"

const human = (text: string): FoldMsg => ({ role: "user", text })
const wake = (text: string): FoldMsg => ({ role: "user", text, wake: true })
const say = (text: string, signOff?: true): FoldMsg => ({ role: "assistant", text, signOff })
const work = (text: string, calls = 1): FoldMsg => ({ role: "assistant", text, tools: Array.from({ length: calls }, () => ({})) })
const rest = (): FoldMsg => ({ role: "assistant", kind: "event", text: "Agent rested" })
const park = (): FoldMsg => say("```awaiting\nstatus: watching\nfor: 1d\n```")

// The reylo shape: narration between tool calls, a sign-off, then wakes the worker parked quietly on.
const reylo: FoldMsg[] = [
  human("Fix the geometry values."),
  work("Reading the converter.", 3), work("Found it; patching.", 2), work("Running the suite.", 4),
  say("**Fixed** — geometry values round-trip.", true), rest(),
  wake("CI passed"), park(), rest(),
  wake("Review comment"), work("Looking.", 1), park(), rest(),
]

test("a stretch keeps its first words and its sign-off, and folds the run between and, at rest, after", () => {
  assert.deepEqual(stretchFoldRanges(reylo, { running: false }), [{ from: 2, to: 3, lead: 1 }, { from: 5, to: 12 }])
})

test("while the thread runs, the newest stretch keeps its tail: that is the live work", () => {
  assert.deepEqual(stretchFoldRanges(reylo, { running: true }), [{ from: 2, to: 3, lead: 1 }])
  // An earlier stretch's tail still folds.
  const later = [...reylo, human("Also the polygons."), work("On it.")]
  assert.deepEqual(stretchFoldRanges(later, { running: true }), [{ from: 2, to: 3, lead: 1 }, { from: 5, to: 12 }])
})

test("the newest stretch with no sign-off folds nothing", () => {
  assert.deepEqual(stretchFoldRanges([human("Go."), work("Working."), work("Still working."), park(), rest()], { running: false }), [])
  assert.deepEqual(stretchFoldRanges([], { running: false }), [])
})

test("an older stretch with no sign-off, typed past, keeps its lead and folds the rest", () => {
  // Interrupted mid-turn, and parked quietly with nothing for the human: both are history once they typed.
  const messages = [human("Go."), work("Starting on it."), work("Working."), work("Still working."), park(), rest(), human("Actually, stop."), work("Stopping.")]
  assert.deepEqual(stretchFoldRanges(messages, { running: true }), [{ from: 2, to: 5, lead: 1 }])
  // A page that opens inside one has no lead to keep, and a stretch of the lead alone hides nothing.
  assert.deepEqual(stretchFoldRanges([work("Working."), work("Still working."), human("Stop."), work("Stopping.")], { running: false }), [{ from: 0, to: 1 }])
  assert.deepEqual(stretchFoldRanges([human("Go."), work("On it."), human("Stop.")], { running: false }), [])
})

test("the lead is the first message with words: a bare park fence or a tool-only turn is not", () => {
  const messages = [human("Go."), work("", 2), park(), work("Starting on it."), work("More.", 2), say("Done.", true)]
  assert.deepEqual(stretchFoldRanges(messages, { running: false }), [{ from: 4, to: 4, lead: 3 }])
  // With no words before the sign-off there is no lead, and the whole run folds.
  assert.deepEqual(stretchFoldRanges([human("Go."), work("", 2), work("", 1), say("Done.", true)], { running: false }), [{ from: 1, to: 2 }])
})

test("every sign-off of the stretch stays in view, and the work between them folds", () => {
  const messages = [human("Go."), work("Step one."), say("First hand-off.", true), rest(), wake("CI failed"), work("Fixing."), say("CI is green now.", true), rest()]
  assert.deepEqual(stretchFoldRanges(messages, { running: false }), [{ from: 3, to: 5 }, { from: 7, to: 7 }])
})

test("an earlier sign-off whose questions were all withdrawn folds once a later one follows it", () => {
  const messages = [human("Go."), work("Step one."), say("Which store?", true), rest(), wake("CI failed"), work("Fixing."), say("Went with SQLite.", true), rest()]
  const closed = (i: number) => i === 2
  assert.deepEqual(stretchFoldRanges(messages, { running: false, closedOnly: closed }), [{ from: 2, to: 5, lead: 1 }, { from: 7, to: 7 }])
  // The newest never folds, whatever its questions: it is what the thread rests on.
  assert.deepEqual(stretchFoldRanges(messages, { running: false, closedOnly: (i) => i === 6 }), [{ from: 3, to: 5 }, { from: 7, to: 7 }])
})

test("a sign-off answering Frizz's reminder keeps the write-up it points back to", () => {
  const messages = [human("Go."), work("Working."), say("The whole write-up.", true), rest(), wake(SIGNOFF_NUDGE_MESSAGE), say("```done\n- Fixed.\n```", true), rest()]
  // The lead sits right above the write-up, so nothing folds before it. The transcript folds runs of two
  // rows or more, so the reminder and its rest stay where they are.
  assert.deepEqual(stretchFoldRanges(messages, { running: false }), [{ from: 3, to: 4 }, { from: 6, to: 6 }])
})

test("a page opening mid-stretch folds that stretch too, with no lead: its first words are further up", () => {
  const page = [work("Patching."), work("Testing."), say("Fixed.", true), rest()]
  assert.deepEqual(stretchFoldRanges(page, { running: false }), [{ from: 0, to: 1 }, { from: 3, to: 3 }])
})

test("each stretch folds on its own", () => {
  const messages = [human("One."), work("a"), work("b"), say("Done one.", true), human("Two."), work("c"), say("Done two.", true)]
  assert.deepEqual(stretchFoldRanges(messages, { running: false }), [{ from: 2, to: 2, lead: 1 }])
})

test("Snooze and Mark as done split stretches and fold pre-action work", () => {
  const snoozed: FoldMsg = { role: "assistant", kind: "event", boundary: "human", text: "Snoozed" }
  const done: FoldMsg = { role: "assistant", kind: "event", boundary: "human", text: "Marked as done" }

  // A stretch with no sign-off (e.g. quiet park) folds once Snooze or Mark as done closes it.
  const quietBeforeSnooze = [human("Monitor CI."), work("Checking."), work("Still checking."), park(), rest(), snoozed]
  assert.deepEqual(stretchFoldRanges(quietBeforeSnooze, { running: false }), [{ from: 2, to: 4, lead: 1 }])

  // Two stretches separated by Mark as done: each keeps its own lead and sign-off, and folds its middle.
  const twoRounds = [
    human("Release v1."), work("Prep."), work("Publish."), say("v1 shipped.", true), rest(),
    done,
    wake("Peer steer: release v2"), work("Prep v2."), work("Publish v2."), say("v2 shipped.", true), rest(),
  ]
  assert.deepEqual(stretchFoldRanges(twoRounds, { running: false }), [
    { from: 2, to: 2, lead: 1 },
    { from: 4, to: 4 },
    { from: 8, to: 8, lead: 7 },
    { from: 10, to: 10 },
  ])

  // While the post-snooze stretch is running, the pre-snooze tail still folds while live work stays open.
  const runningAfterSnooze = [...reylo, snoozed, wake("PR updated"), work("Inspecting.")]
  assert.deepEqual(stretchFoldRanges(runningAfterSnooze, { running: true }), [
    { from: 2, to: 3, lead: 1 },
    { from: 5, to: 12 },
  ])
})

test("once the stretch signs off done, the sign-offs before the done fold; one after it stays", () => {
  const steer: FoldMsg = { role: "user", text: "Landed it.", sessionPeer: { thread: { slug: "integrator", title: "Integrator" } } }
  const messages = [
    human("Make history configurable."), work("Reading the history code.", 2), say("Fixed the history size.", true), rest(),
    steer, say("It landed as 9b917f0.", true), rest(),
    wake("Monitor passed"), work("Writing the ledger.", 1), say("The setting is on main.\n\n```done\n- Fixed it.\n- Added the setting.\n```", true), rest(),
  ]
  assert.deepEqual(stretchFoldRanges(messages, { running: false }), [{ from: 2, to: 8, lead: 1 }, { from: 10, to: 10 }])
  // `frizzctl done` registers it the same way, in a tool call before the turn's last words.
  const registered: FoldMsg = { role: "assistant", text: "", tools: [{ name: "Bash", status: "completed", command: "frizzctl done --body-file - <<'EOF'\n- Fixed it.\nEOF" }] }
  const viaCommand = [...messages.slice(0, 7), wake("Monitor passed"), registered, say("The setting is on main.", true), rest()]
  assert.deepEqual(stretchFoldRanges(viaCommand, { running: false }), [{ from: 2, to: 8, lead: 1 }, { from: 10, to: 10 }])
  // A sign-off after the done says something new, and stays in view beside it.
  const after = [...messages, steer, say("The integrator reverted it; reopening.", true), rest()]
  assert.deepEqual(stretchFoldRanges(after, { running: false }), [{ from: 2, to: 8, lead: 1 }, { from: 10, to: 11 }, { from: 13, to: 13 }])
  // A refused registration signed nothing off, so every sign-off stays.
  const refused: FoldMsg = { ...registered, tools: [{ name: "Bash", status: "failed", command: "frizzctl done --body-file -" }] }
  const viaRefused = [...messages.slice(0, 7), wake("Monitor passed"), refused, say("Two questions are still open.", true), rest()]
  assert.deepEqual(stretchFoldRanges(viaRefused, { running: false }), [{ from: 3, to: 4 }, { from: 6, to: 8 }, { from: 10, to: 10 }])
})

test("a hairline counts the rounds begun inside it and every tool call, the lead's included", () => {
  assert.deepEqual(foldCounts(reylo, { from: 2, to: 3, lead: 1 }), { rounds: 0, messages: 0, calls: 9 })
  assert.deepEqual(foldCounts(reylo, { from: 5, to: 12 }), { rounds: 2, messages: 0, calls: 1 })
  // A background task's return re-invokes the worker as a wake boundary, not a user message.
  const returned: FoldMsg = { role: "assistant", kind: "event", text: "Background command completed", boundary: "wake" }
  assert.deepEqual(foldCounts([human("Go."), work("a", 2), returned, work("b", 1)], { from: 1, to: 3 }), { rounds: 1, messages: 0, calls: 3 })
  // Another thread's steer is counted, so a hairline over three of them never reads as one tool call alone.
  const steer: FoldMsg = { role: "user", text: "Rebase onto main.", sessionPeer: { thread: { slug: "coordinator", title: "Coordinator" } } }
  const steered = [human("Go."), say("On it."), steer, steer, work("Rebasing.", 1), steer, say("**Fixed**", true)]
  assert.deepEqual(foldCounts(steered, stretchFoldRanges(steered, { running: false })[0]), { rounds: 0, messages: 3, calls: 1 })
})

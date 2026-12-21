import assert from "node:assert/strict"
import test from "node:test"
import { applyEvent, humanStepsAtOf, humanStepsOf, newTailState } from "./tailer.ts"
import {
  addHumanStep,
  commandHandoffAt,
  foldHumanSteps,
  humanStepId,
  humanStepsNow,
  humanTodoView,
  parseHumanSteps,
  removeHumanSteps,
  HUMAN_STEPS_MAX,
  type HumanStep,
  type HumanTodoTick,
  type RegisteredHumanSteps,
} from "./human-todos.ts"

// THE LIST, ONE STEP AT A TIME (human-todos.ts): `frizzctl todo` is the list's second writer, and the board
// holds whichever of it and the transcript's fences wrote last.

const SIGN_IN = "Sign in to npm"
const APPROVE = "Approve the publish"
const REPLY = "Reply to the new message from octocat"

const tick = (text: string, done_at: number | null, reported_at: number | null = null): HumanTodoTick => ({ item_id: humanStepId(text), done_at, reported_at })
const shown = (steps: readonly HumanStep[] | undefined, ticks: readonly HumanTodoTick[] = []) => humanTodoView(steps, ticks).map((t) => [t.text, t.done])
const registered = (at: number, steps: HumanStep[]): RegisteredHumanSteps => ({ at, steps })
const add = (list: readonly HumanStep[] | undefined, text: string, at: number, options?: { done?: boolean; reopen?: boolean; body?: string }) =>
  addHumanStep(list, { text, ...(options?.body ? { body: options.body } : {}) }, at, options)

test("adding a step appends it, handed over now, and leaves every other step as it was", () => {
  const fenced = foldHumanSteps([], [{ text: SIGN_IN }], 10)
  const { steps, outcome } = add(fenced, APPROVE, 20)
  assert.equal(outcome, "added")
  assert.deepEqual(steps.map((s) => [s.text, s.listedAt, s.listed]), [[SIGN_IN, 10, true], [APPROVE, 20, true]])
})

test("naming a step already on the list updates its body and hands nothing over again", () => {
  const first = add([], REPLY, 10, { body: "Ask about the invoice." }).steps
  const again = add(first, `${REPLY}  `, 50)
  assert.equal(again.outcome, "unchanged", "restating it after a wake changes nothing")
  assert.equal(again.steps[0].listedAt, 10, "and does not stand again as a new handoff")
  const edited = add(first, REPLY, 60, { body: "The invoice is INV-1042." })
  assert.equal(edited.outcome, "updated")
  assert.deepEqual([edited.steps[0].body, edited.steps[0].listedAt], ["The invoice is INV-1042.", 10])
  const kept = add(edited.steps, REPLY, 70)
  assert.equal(kept.steps[0].body, "The invoice is INV-1042.", "no body given keeps the one it has")
})

test("a step the human did is not reopened by naming it, only by `reopen`, as a fence listing it after their report", () => {
  const first = add([], SIGN_IN, 10).steps
  const reported = [tick(SIGN_IN, 20, 21)]
  assert.deepEqual(shown(first, reported), [[SIGN_IN, true]])
  const named = add(first, SIGN_IN, 30, { done: true })
  assert.equal(named.outcome, "done")
  assert.deepEqual(shown(named.steps, reported), [[SIGN_IN, true]], "naming it again changed nothing")
  const reopened = add(first, SIGN_IN, 40, { done: true, reopen: true })
  assert.equal(reopened.outcome, "reopened")
  assert.deepEqual(shown(reopened.steps, reported), [[SIGN_IN, false]], "the report it heard no longer stands")
  assert.deepEqual(shown(reopened.steps, [tick(SIGN_IN, 35)]), [[SIGN_IN, true]], "a tick it never heard about does")
  const closed = [{ ...first[0], closedAt: 15 }]
  assert.deepEqual(shown(add(closed, SIGN_IN, 40, { done: true, reopen: true }).steps), [[SIGN_IN, false]], "a typed Done's close goes too")
})

test("removing a step drops it unticked and keeps it ticked, as a fence leaving it out does, and re-adding hands it over anew", () => {
  const list = add(add([], SIGN_IN, 10).steps, APPROVE, 20).steps
  const removed = removeHumanSteps(list, [humanStepId(SIGN_IN), humanStepId(APPROVE)])
  assert.deepEqual(shown(removed), [])
  assert.deepEqual(shown(removed, [tick(APPROVE, 25, 26)]), [[APPROVE, true]], "what was done stays as the record")
  const back = add(removed, SIGN_IN, 30)
  assert.equal(back.outcome, "added", "a step nobody could see any more is a new handoff")
  assert.equal(back.steps.find((s) => s.text === SIGN_IN)?.listedAt, 30)
})

test("the command's list holds when it was written after the newest fence, and a fence written after it holds instead", () => {
  const fenced = foldHumanSteps([], [{ text: SIGN_IN }, { text: APPROVE }], 100)
  const mine = registered(200, add(fenced, REPLY, 200).steps)
  assert.deepEqual(shown(humanStepsNow({ humanSteps: fenced, humanStepsAt: 100 }, mine)), [[SIGN_IN, false], [APPROVE, false], [REPLY, false]], "nothing the fence listed is lost")
  // A later fence states the whole list: what it leaves out goes, the command's step included.
  const later = foldHumanSteps(fenced, [{ text: APPROVE }], 300)
  assert.deepEqual(shown(humanStepsNow({ humanSteps: later, humanStepsAt: 300 }, mine)), [[APPROVE, false]])
  assert.deepEqual(shown(humanStepsNow({ humanSteps: later, humanStepsAt: 300 }, mine), [tick(REPLY, 250, 260)]), [[REPLY, true], [APPROVE, false]], "a ticked step it dropped stays as the record")
  assert.equal(humanStepsNow({ humanSteps: later, humanStepsAt: 300 }, mine), humanStepsNow({ humanSteps: later, humanStepsAt: 300 }, mine), "the same inputs give the same array, for the board's memos")
})

test("a typed Done closing the fence's steps after the command wrote still closes them", () => {
  const fenced = foldHumanSteps([], [{ text: SIGN_IN }], 100)
  const mine = registered(200, add(fenced, REPLY, 200).steps)
  // The fold stamps the close with the fence's own instant, older than the command's write.
  const closedInFold = fenced.map((s) => ({ ...s, closedAt: 100 }))
  assert.deepEqual(shown(humanStepsNow({ humanSteps: closedInFold, humanStepsAt: 100 }, mine)), [[SIGN_IN, true], [REPLY, false]])
  // A step the command reopened after that close was listed again later, so the close is not its.
  const reopened = registered(300, add(humanStepsNow({ humanSteps: closedInFold, humanStepsAt: 100 }, mine), SIGN_IN, 300, { done: true, reopen: true }).steps)
  assert.deepEqual(shown(humanStepsNow({ humanSteps: closedInFold, humanStepsAt: 100 }, reopened)), [[SIGN_IN, false], [REPLY, false]])
})

test("a typed Done closes every step the command handed over before it, and none it hands over after", () => {
  const mine = registered(200, add(add([], SIGN_IN, 100).steps, REPLY, 200).steps)
  const done = "1970-01-01T00:00:00.250Z"
  assert.deepEqual(shown(humanStepsNow({ stepsDoneAt: done }, mine)), [[SIGN_IN, true], [REPLY, true]])
  assert.equal(humanStepsNow({ stepsDoneAt: done }, mine), humanStepsNow({ stepsDoneAt: done }, mine), "the same inputs give the same array")
  // An unticked box outranks the close; a step added after the Done is owed.
  assert.deepEqual(shown(humanStepsNow({ stepsDoneAt: done }, mine), [tick(REPLY, null)]), [[SIGN_IN, true], [REPLY, false]])
  const later = registered(300, add(humanStepsNow({ stepsDoneAt: done }, mine), APPROVE, 300).steps)
  assert.deepEqual(shown(humanStepsNow({ stepsDoneAt: done }, later)), [[SIGN_IN, true], [REPLY, true], [APPROVE, false]])
  // A fence after the command states the list itself, and the Done's closes stay above it as the record.
  const fenced = foldHumanSteps([], [{ text: APPROVE }], 400)
  assert.deepEqual(shown(humanStepsNow({ humanSteps: fenced, humanStepsAt: 400, stepsDoneAt: "1970-01-01T00:00:00.500Z" }, later)), [[SIGN_IN, true], [REPLY, true], [APPROVE, false]])
})

test("the step the command handed over is a handoff only while it is owed and newer than the fence's own", () => {
  const fenced = foldHumanSteps([], [{ text: SIGN_IN }], 100)
  const steps = add(fenced, REPLY, 200).steps
  const todos = (ticks: HumanTodoTick[] = []) => humanTodoView(steps, ticks)
  assert.equal(commandHandoffAt(steps, todos(), 100), 200)
  assert.equal(commandHandoffAt(fenced, humanTodoView(fenced, []), 100), undefined, "a fenced step is the fence's handoff")
  assert.equal(commandHandoffAt(steps, todos([tick(REPLY, 210)]), 100), undefined, "ticked, it no longer waits on the human")
  assert.equal(commandHandoffAt(steps, todos(), 250), undefined, "a newer fence handoff covers it")
  assert.equal(commandHandoffAt(removeHumanSteps(steps, [humanStepId(REPLY)]), todos(), 100), undefined, "taken off, it is owed by nobody")
})

test("a stored list reads back as written, and an unreadable one as no list", () => {
  const steps = add([], REPLY, 10, { body: "Ask about the invoice." }).steps
  assert.deepEqual(parseHumanSteps(JSON.stringify(steps)), steps)
  assert.equal(parseHumanSteps("{"), undefined)
  assert.equal(parseHumanSteps(JSON.stringify([{ id: "x", text: 3 }])), undefined)
})

test("a command adding past the cap trims what nothing lists any more first", () => {
  let steps: HumanStep[] = removeHumanSteps(add([], "gone", 1).steps, [humanStepId("gone")])
  for (let i = 0; i < HUMAN_STEPS_MAX; i++) steps = add(steps, `step ${i}`, i + 2).steps
  assert.equal(steps.length, HUMAN_STEPS_MAX)
  assert.ok(!steps.some((s) => s.text === "gone"))
})

// THE FOLD SAYS WHEN A FENCE LAST REPLACED THE LIST, through the same normalized events a Codex thread sends.
const assistant = (at: string, text: string) => ({ kind: "assistant-text", at, text, final: true }) as Parameters<typeof applyEvent>[1]
const human = (at: string, text: string) => ({ kind: "user-message", at, text, synthetic: false }) as Parameters<typeof applyEvent>[1]
const stepsFence = (...steps: string[]) => `\`\`\`awaiting\nsteps:\n${steps.map((s) => `  - ${s}`).join("\n")}\n\`\`\``
const ms = (iso: string) => Date.parse(iso)

test("the fold stamps a steps rest at its fence, a clear or a done at its message, and a typed Done not at all", () => {
  const state = newTailState("human-todos-command", "sid", "/nowhere.jsonl")
  applyEvent(state, assistant("2026-12-19T10:00:00.000Z", stepsFence(SIGN_IN)))
  applyEvent(state, human("2026-12-19T10:01:00.000Z", "Which account?"))
  assert.equal(state.humanStepsAt, ms("2026-12-19T10:00:00.000Z"))
  applyEvent(state, assistant("2026-12-19T10:02:00.000Z", "```awaiting\nstatus: watching\nmonitors: [cmw_1]\nfor: 1h\n```"))
  applyEvent(state, human("2026-12-19T10:03:00.000Z", `Done 1 of 1:\n- [x] ${SIGN_IN}`))
  assert.equal(state.humanStepsAt, ms("2026-12-19T10:00:00.000Z"), "a rest with no steps, and the Done answering it, replace nothing")
  applyEvent(state, assistant("2026-12-19T10:04:00.000Z", "```awaiting\nsteps: []\nstatus: working\nshells: [b1]\nfor: 1h\n```"))
  applyEvent(state, human("2026-12-19T10:05:00.000Z", "ok"))
  assert.equal(state.humanStepsAt, ms("2026-12-19T10:04:00.000Z"), "an empty `steps:` states the whole list")
  applyEvent(state, assistant("2026-12-19T10:06:00.000Z", "Finished.\n\n```done\n- shipped\n```"))
  applyEvent(state, human("2026-12-19T10:07:00.000Z", "thanks"))
  assert.equal(state.humanStepsAt, ms("2026-12-19T10:06:00.000Z"), "and so does a done")
})

test("the fence a thread is resting on is the list's newest writer before anything settles it", () => {
  const state = newTailState("human-todos-command-rest", "sid", "/nowhere.jsonl")
  applyEvent(state, assistant("2026-12-19T10:00:00.000Z", stepsFence(SIGN_IN)))
  state.turn = "idle"
  assert.equal(humanStepsAtOf(state), ms("2026-12-19T10:00:00.000Z"))
  assert.deepEqual(humanStepsOf(state)?.map((s) => s.text), [SIGN_IN])
  // A sub-agent adding a step while its parent rests on that fence writes after it, so its step stands.
  const mine = registered(ms("2026-12-19T10:05:00.000Z"), add(humanStepsOf(state), REPLY, ms("2026-12-19T10:05:00.000Z")).steps)
  assert.deepEqual(shown(humanStepsNow({ humanSteps: humanStepsOf(state), humanStepsAt: humanStepsAtOf(state) }, mine)), [[SIGN_IN, false], [REPLY, false]])
  // The human types Done: the fold closes the fence's step at the fence's instant, before the command
  // wrote, and the Done closes the command's step. Both read done.
  applyEvent(state, human("2026-12-19T10:06:00.000Z", "Done"))
  const tail = { humanSteps: humanStepsOf(state), humanStepsAt: humanStepsAtOf(state), stepsDoneAt: state.stepsDoneAt }
  assert.deepEqual(shown(humanStepsNow(tail, mine)), [[SIGN_IN, true], [REPLY, true]])
})

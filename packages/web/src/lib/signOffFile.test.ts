import { test } from "node:test"
import assert from "node:assert/strict"
import { signOffChat, signOffDiff, type SignOffChatMsg } from "./signOffFile.ts"

const human = (text: string): SignOffChatMsg => ({ role: "user", text })
const wake = (): SignOffChatMsg => ({ role: "user", text: "CI passed", wake: true })
const work = (calls = 1): SignOffChatMsg => ({ role: "assistant", text: "Working.", tools: Array.from({ length: calls }, () => ({})) })
const reply = (): SignOffChatMsg => ({ role: "assistant", text: "It reads both files.", signOff: true })
const save = (rev: number): SignOffChatMsg => ({ role: "assistant", kind: "event", text: "Added the third file", signOffSave: rev })
const file = (rev: number): SignOffChatMsg => ({ role: "assistant", text: "The importer reads both files.", signOff: true, signOffFile: rev })
const rest = (): SignOffChatMsg => ({ role: "assistant", kind: "event", boundary: "rest", text: "Agent rested" })
const pressed = (): SignOffChatMsg => ({ role: "assistant", kind: "event", boundary: "human", humanInteraction: "snooze", text: "Snoozed" })

/** What the closed chat draws, by index. */
const kept = (messages: SignOffChatMsg[], running = false) => [...signOffChat(messages, { running })!.kept].sort((a, b) => a - b)

test("a thread with no sign-off file has an ordinary chat", () => {
  assert.equal(signOffChat([human("Go."), work(), reply(), rest()], { running: false }), undefined)
})

test("at rest: the human's last message, what they were told since, and the sign-off", () => {
  const messages = [human("Go."), work(3), save(1), rest(), human("Which files?"), work(2), save(2), reply(), file(2), rest()]
  assert.deepEqual(kept(messages), [4, 7, 8])
  const chat = signOffChat(messages, { running: false })!
  assert.equal(chat.rounds, 2)
  assert.equal(chat.calls, 5)
})

test("a wake that went back to rest leaves the same rows in view, and only the counts move", () => {
  const before = [human("Go."), work(3), save(1), reply(), file(1), rest()]
  const after = [human("Go."), work(3), save(1), reply(), rest(), wake(), work(4), file(1), rest()]
  assert.deepEqual(kept(before), [0, 3, 4])
  assert.deepEqual(kept(after), [0, 3, 7])
  assert.deepEqual([...signOffChat(after, { running: false })!.wakes], [5, 6, 8])
  assert.equal(signOffChat(after, { running: false })!.calls, 7)
})

test("a reply given without touching the file stands under it, with the message it answers", () => {
  const messages = [human("Go."), work(), save(1), file(1), rest(), human("Is it fast?"), work(), reply(), rest()]
  assert.deepEqual(kept(messages), [3, 5, 7])
})

test("nothing has answered the human's message yet, so everything since it is in view", () => {
  // Stopped part-way through: the work is all there is to read.
  const messages = [human("Go."), work(), save(1), file(1), rest(), human("Is it fast?"), work(), rest()]
  assert.deepEqual(kept(messages), [3, 5, 6, 7])
})

test("two messages the human sent before anything answered are both in view", () => {
  const messages = [human("Go."), work(), save(1), file(1), rest(), human("Is it fast?"), work(), human("And is it safe?"), work()]
  assert.deepEqual(kept(messages, true), [3, 5, 7, 8])
  assert.deepEqual(kept(messages.slice(0, 6), true), [3, 5])
})

test("while it runs the turn under way is in view, and is in no count", () => {
  const messages = [human("Go."), work(3), save(1), file(1), rest(), wake(), work(5)]
  assert.deepEqual(kept(messages, true), [0, 3, 5, 6])
  const chat = signOffChat(messages, { running: true })!
  assert.equal(chat.calls, 3)
  assert.equal(chat.rounds, 1)
})

test("a save is never a row of the closed chat, even in the turn under way", () => {
  assert.deepEqual(kept([human("Go."), work(), save(1), file(1), rest(), human("More."), work(), save(2)], true), [3, 5, 6])
})

test("a harness that marks no rests keeps the last thing it said, unless a marked reply is there", () => {
  const messages = [human("Go."), save(1), file(1), human("Is it fast?"), work(2), work(0)]
  assert.ok(kept(messages).includes(5))
  // Nothing in this history ends a turn, so the reply is the only thing that says the message was answered.
  assert.deepEqual(kept([human("Go."), save(1), file(1), wake(), work(2), { role: "assistant", text: "CI is green." }]), [0, 2, 5])
})

test("why it stopped, and what the human last pressed, stay under the sign-off", () => {
  const failed: SignOffChatMsg = { role: "assistant", text: "", providerError: { kind: "overloaded" } as never }
  assert.deepEqual(kept([human("Go."), save(1), file(1), rest(), wake(), work(), failed, rest()]), [0, 2, 6])
  assert.deepEqual(kept([human("Go."), save(1), file(1), rest(), pressed()]), [0, 2, 4])
  // One pressed before the human wrote again is history.
  assert.deepEqual(kept([human("Go."), save(1), file(1), rest(), pressed(), human("Go on."), work(), reply(), rest()]), [2, 5, 7])
})

test("a send still waiting its turn is in view, beside the message being worked on", () => {
  assert.deepEqual(kept([human("Go."), save(1), file(1), rest(), { ...human("One more thing"), queued: true }]), [0, 2, 4])
})

test("wakes delivered together are one round", () => {
  assert.equal(signOffChat([human("Go."), save(1), file(1), rest(), wake(), wake(), work(), rest()], { running: false })!.rounds, 2)
})

test("a save opens to the lines it took out and put in", () => {
  assert.equal(signOffDiff("", "One.\n\nTwo.\n"), "+One.\n+Two.")
  assert.equal(signOffDiff("One.\n\nTwo.\n\nThree.\n", "One and a half.\n\nTwo.\n\nThree.\n\nFour.\n"), "-One.\n+One and a half.\n\n+Four.")
  assert.equal(signOffDiff("One.\n", "One.\n"), "")
})

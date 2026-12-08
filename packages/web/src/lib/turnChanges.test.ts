import { test } from "node:test"
import assert from "node:assert/strict"
import type { TranscriptEdit, TranscriptToolCall } from "@frizz/shared"
import type { ChatMessage } from "../hooks.ts"
import { coalesceToolActivityMessages, editedFileCount } from "./toolActivity.ts"
import { messageEditKeys, messageEdits, sentCommentEdit } from "./transcriptComments.ts"
import { turnChanges } from "./turnChanges.ts"

const edit = (file: string, old: string, next: string): TranscriptEdit => ({ file, old, new: next })
const editCall = (e: TranscriptEdit, over: Partial<TranscriptToolCall> = {}): TranscriptToolCall => ({ name: "Edit", detail: e.file, edit: e, status: "completed", ...over })
const call = (name: string, over: Partial<TranscriptToolCall> = {}): TranscriptToolCall => ({ name, status: "completed", ...over })

const human = (sourceId: string, text = "Do the thing."): ChatMessage => ({ sourceId, role: "user", text, tools: [], parts: [] })
const tools = (sourceId: string, calls: TranscriptToolCall[]): ChatMessage => ({ sourceId, role: "assistant", text: "", tools: calls, parts: [{ kind: "tools", tools: calls }] })
const narrated = (sourceId: string, text: string, calls: TranscriptToolCall[]): ChatMessage => ({
  sourceId,
  role: "assistant",
  text,
  tools: calls,
  parts: [{ kind: "text", text }, { kind: "tools", tools: calls }],
})
const say = (sourceId: string, text: string, signOff?: true): ChatMessage => ({ sourceId, role: "assistant", text, tools: [], parts: [{ kind: "text", text }], ...(signOff ? { signOff } : {}) })

/** The list the transcript draws, over the messages it is drawn from. */
const changes = (messages: ChatMessage[], running = false) => turnChanges(messages, coalesceToolActivityMessages(messages), { running })
const summary = (messages: ChatMessage[], running = false) =>
  changes(messages, running).map((turn) => ({ start: turn.start, signOff: turn.signOff, files: turn.files.map((f) => `${f.file}:${f.edits.map((e) => e.sourceId).join(",")}`) }))

// Two runs: resolver.ts and cache.ts, then a line of prose and resolver.ts again, then the sign-off.
const resolverA = edit("src/resolver.ts", "return lookup(key)", "return hit ?? lookup(key)")
const cacheA = edit("src/cache.ts", "export const cache", "/** The cache. */\nexport const cache")
const resolverB = edit("src/resolver.ts", "return hit ?? lookup(key)", "return hit ?? load(key)")
const turn: ChatMessage[] = [
  human("h1", "Cache the resolver."),
  tools("e0", [call("Read", { detail: "src/resolver.ts" }), editCall(resolverA)]),
  tools("e1", [editCall(cacheA)]),
  narrated("n1", "Now the follow-up.", [editCall(resolverB)]),
  say("s1", "Cached the resolver.", true),
]

test("a settled stretch lists every file it wrote, in the order it first touched them, each with every edit", () => {
  assert.deepEqual(summary(turn), [{ start: 0, signOff: 4, files: ["src/resolver.ts:e0,n1", "src/cache.ts:e0"] }])
  const [{ files }] = changes(turn)
  assert.deepEqual(files[0].edits.map((e) => e.edit), [resolverA, resolverB])
  // The number on the row is the digest's count over the stretch, by the same rule.
  assert.equal(files.length, editedFileCount(turn.flatMap((m) => m.tools)))
})

test("each edit carries the scope its own card does: the drawn message's id, key and place", () => {
  const drawn = coalesceToolActivityMessages(turn)
  const [{ files }] = changes(turn)
  for (const { edits } of files) {
    for (const scoped of edits) {
      // The message that DRAWS the edit: e1's tool-only batch is drawn inside e0's run (coalesced).
      const owner = drawn.find((entry) => messageEdits(entry.message).includes(scoped.edit))!
      assert.equal(scoped.sourceId, owner.message.sourceId)
      assert.deepEqual({ key: scoped.key, order: scoped.order }, messageEditKeys(messageEdits(owner.message)).get(scoped.edit))
    }
  }
  // `at` is known only where nothing in the message draws prose before the edit.
  assert.deepEqual(files[0].edits.map((e) => e.at), [0, undefined])
})

test("no row for a stretch with no sign-off, the live stretch, or a turn that edited nothing", () => {
  assert.deepEqual(summary(turn.slice(0, 4)), [], "no sign-off yet")
  assert.deepEqual(summary(turn, true), [], "the thread is still running the stretch")
  const later = [...turn, human("h2", "Thanks; now the docs."), tools("e9", [editCall(edit("README.md", "a", "b"))])]
  assert.deepEqual(summary(later, true), [{ start: 0, signOff: 4, files: ["src/resolver.ts:e0,n1", "src/cache.ts:e0"] }], "an earlier stretch still draws one")
  const nothing = [human("h1"), tools("r0", [call("Read", { detail: "a.ts" }), call("Bash", { command: "nub run test" })]), say("s1", "Read it.", true)]
  assert.deepEqual(summary(nothing), [])
})

test("a page that opens mid-stretch draws no row for that stretch: the rest of its edits are unloaded", () => {
  assert.deepEqual(summary(turn.slice(1)), [])
  const twoTurns = [...turn.slice(1), human("h2", "And the docs."), tools("d0", [editCall(edit("README.md", "a", "b"))]), say("s2", "Documented.", true)]
  assert.deepEqual(summary(twoTurns), [{ start: 4, signOff: 6, files: ["README.md:d0"] }])
})

test("the row goes under the stretch's NEWEST sign-off, and counts what came after it too", () => {
  const woke: ChatMessage[] = [
    ...turn,
    { sourceId: "w1", role: "user", text: "CI failed", tools: [], parts: [], wake: true },
    tools("f0", [editCall(edit("src/cache.test.ts", "a", "b"))]),
    say("s2", "CI is green.", true),
    { sourceId: "w2", role: "user", text: "Review comment", tools: [], parts: [], wake: true },
    tools("f1", [editCall(edit("src/index.ts", "a", "b"))]),
    say("p1", "```awaiting\nstatus: watching\nfor: 1d\n```"),
  ]
  assert.deepEqual(summary(woke), [{ start: 0, signOff: 7, files: ["src/resolver.ts:e0,n1", "src/cache.ts:e0", "src/cache.test.ts:f0", "src/index.ts:f1"] }])
})

test("a call with no diff to draw still counts its file, and keeps the call", () => {
  const patch = call("Edit", { detail: "src/gone.ts" })
  const messages = [human("h1"), tools("t0", [patch]), say("s1", "Tried.", true)]
  const [{ files }] = changes(messages)
  assert.deepEqual(files.map((f) => ({ file: f.file, edits: f.edits.length, tools: f.tools })), [{ file: "src/gone.ts", edits: 0, tools: [patch] }])
})

test("a failed or cancelled call wrote nothing: its file is not listed, and a retry that went through is", () => {
  const failed = editCall(edit("src/a.ts", "x", "y"), { status: "failed" })
  const cancelled = editCall(edit("src/b.ts", "x", "y"), { status: "cancelled" })
  const retried = editCall(edit("src/a.ts", "x ", "y"))
  assert.deepEqual(changes([human("h1"), tools("t0", [failed, cancelled]), say("s1", "Could not.", true)]), [])
  const [{ files }] = changes([human("h1"), tools("t0", [failed, cancelled, retried]), say("s1", "Fixed.", true)])
  assert.deepEqual(files.map((f) => ({ file: f.file, edits: f.edits.map((e) => e.edit), tools: f.tools })), [{ file: "src/a.ts", edits: [retried.edit], tools: [retried] }])
})

test("a sent comment's location finds the scope its card carries: the run's first message, not the one the edit arrived in", () => {
  // The cache edit arrived in e1, a tool-only message the transcript draws merged under e0.
  const sent = [...turn, human("u1", "One note.")]
  const lines = { quote: "Your edit to src/cache.ts, line 1", lines: [{ sign: "+" as const, text: "/** The cache. */" }] }
  const [{ files }] = changes(turn)
  const scoped = files.find((f) => f.file === "src/cache.ts")!.edits[0]
  assert.deepEqual(sentCommentEdit(coalesceToolActivityMessages(sent).map((e) => e.message), "u1", lines), { sourceId: scoped.sourceId, editKey: scoped.key })
  assert.equal(scoped.sourceId, "e0")
  // Read off the raw messages, it names e1, which no card is drawn for.
  assert.equal(sentCommentEdit(sent, "u1", lines)?.sourceId, "e1")
})

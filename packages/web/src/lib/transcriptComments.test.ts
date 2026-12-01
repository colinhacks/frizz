import assert from "node:assert/strict"
import { test } from "node:test"
import {
  buildMessageWithComments,
  commentsHeader,
  commentsWireText,
  diffEditKey,
  diffFence,
  diffLocationLabel,
  findPassage,
  inTranscriptOrder,
  messageEditKeys,
  parseSentComments,
  parseStoredComments,
  serializeStoredComments,
  trimOffsets,
  type DiffCommentLine,
  type TranscriptComment,
} from "./transcriptComments.ts"

const comment = (over: Partial<TranscriptComment>): TranscriptComment => ({ id: "c1", sourceId: "a1", start: 0, end: 5, quote: "hello", text: "why?", ...over })

test("the wire carries the note, a counted header, and each comment under its quoted passage", () => {
  const out = buildMessageWithComments("Looks right. Two things:", [
    { quote: "Removed the byName fast path", text: "Put it back." },
    { quote: "412 passed, 1 skipped", text: "Which test is skipped?\n\nNothing should skip." },
  ])
  assert.equal(
    out,
    [
      "Looks right. Two things:",
      "",
      commentsHeader(2),
      "",
      "> Removed the byName fast path",
      "",
      "Put it back.",
      "",
      "> 412 passed, 1 skipped",
      "",
      "Which test is skipped?",
      "",
      "Nothing should skip.",
    ].join("\n"),
  )
})

test("with no words typed the comments are the whole message, and with no comments the value is untouched", () => {
  assert.equal(buildMessageWithComments("", [{ quote: "a b", text: "c" }]), `${commentsHeader(1)}\n\n> a b\n\nc`)
  assert.equal(buildMessageWithComments("just words", []), "just words")
  assert.equal(commentsWireText([]), "")
})

test("the comments go above trailing attachment lines, which other surfaces find by position", () => {
  const out = buildMessageWithComments("see this\n/tmp/shot.png", [{ quote: "the passage", text: "the remark" }])
  assert.ok(out.endsWith("\n/tmp/shot.png"), out)
  assert.ok(out.includes(`see this\n\n${commentsHeader(1)}`), out)
})

test("a passage spanning lines is quoted on one line", () => {
  assert.equal(commentsWireText([{ quote: "first line\n\n  second   line", text: "x" }]), `${commentsHeader(1)}\n\n> first line second line\n\nx`)
})

test("a sent message reads back as its note and its comments, a comment of several paragraphs whole", () => {
  const sent = buildMessageWithComments("note on top", [
    { quote: "one", text: "first\n\nstill first" },
    { quote: "two", text: "second" },
  ])
  assert.deepEqual(parseSentComments(sent), {
    note: "note on top",
    items: [
      { quote: "one", text: "first\n\nstill first" },
      { quote: "two", text: "second" },
    ],
  })
  assert.deepEqual(parseSentComments(buildMessageWithComments("", [{ quote: "q", text: "t" }])), { note: "", items: [{ quote: "q", text: "t" }] })
})

test("anything that does not read back exactly keeps its plain-text rendering", () => {
  assert.equal(parseSentComments("no comments here"), null)
  // The header's count disagrees with the blocks.
  assert.equal(parseSentComments(`${commentsHeader(3)}\n\n> a\n\nb`), null)
  // A comment whose own paragraph opens with `>` splits into a block with no comment of its own.
  assert.equal(parseSentComments(`${commentsHeader(1)}\n\n> a\n\nb\n\n> quoting myself`), null)
  // The header mid-paragraph is someone quoting it, not the serialization.
  assert.equal(parseSentComments(`intro ${commentsHeader(1)}\n\n> a\n\nb`), null)
  // A quote with nothing under it.
  assert.equal(parseSentComments(`${commentsHeader(1)}\n\n> a`), null)
})

test("stored comments survive a round trip and anything malformed is dropped, not thrown", () => {
  const list = [comment({}), comment({ id: "c2", start: 3, end: 9 })]
  assert.deepEqual(parseStoredComments(serializeStoredComments(list)), list)
  assert.equal(serializeStoredComments([]), "")
  assert.deepEqual(parseStoredComments(""), [])
  assert.deepEqual(parseStoredComments("{not json"), [])
  assert.deepEqual(parseStoredComments(JSON.stringify([{ id: "x" }, comment({ start: 4, end: 4 }), comment({ id: "ok" })])), [comment({ id: "ok" })])
})

test("comments go out in transcript order, ones whose message is not drawn last in the order written", () => {
  const messages = [{ sourceId: "u1" }, { sourceId: "a1" }, { sourceId: "a2" }]
  const ordered = inTranscriptOrder(
    [
      comment({ id: "late", sourceId: "a2", start: 0 }),
      comment({ id: "gone1", sourceId: "zz" }),
      comment({ id: "second", sourceId: "a1", start: 40 }),
      comment({ id: "first", sourceId: "a1", start: 2 }),
      comment({ id: "gone2", sourceId: "yy" }),
    ],
    messages,
  )
  assert.deepEqual(ordered.map((c) => c.id), ["first", "second", "late", "gone1", "gone2"])
})

test("a passage is found again by its words, whitespace-insensitively, nearest the old place first", () => {
  const text = "alpha beta\n gamma. alpha beta gamma."
  assert.deepEqual(findPassage(text, "beta gamma"), [6, 17])
  assert.equal(text.slice(...findPassage(text, "beta gamma", 18)!), "beta gamma")
  assert.deepEqual(findPassage(text, "beta gamma", 18), [25, 35])
  assert.equal(findPassage(text, "delta"), null)
  assert.equal(findPassage(text, "   "), null)
})

test("a selection's ends are pulled in past whitespace", () => {
  assert.deepEqual(trimOffsets("  hello \n", [0, 9]), [2, 7])
  assert.deepEqual(trimOffsets("   ", [0, 3]), [3, 3])
})

// ── comments on an edit's lines ─────────────────────────────────────────────────────────────────────────

const RESOLVER_LINES: DiffCommentLine[] = [
  { sign: " ", text: "  const key = projectId", oldLine: 41, newLine: 41 },
  { sign: "-", text: "  return lookup(key)", oldLine: 42 },
  { sign: "+", text: "  const hit = cache.get(key)", newLine: 42 },
  { sign: "+", text: "  return hit ?? lookup(key)", newLine: 43 },
]
const diffComment = (over: Partial<TranscriptComment> = {}): TranscriptComment => ({
  id: "d1",
  sourceId: "a1",
  start: 3,
  end: 7,
  quote: diffLocationLabel("packages/server/src/resolver.ts", RESOLVER_LINES),
  text: "Put the miss path on one line.",
  diff: { editKey: "k1", file: "/repo/packages/server/src/resolver.ts", lines: RESOLVER_LINES, order: 0, at: 40 },
  ...over,
})

test("the wire carries a comment on an edit's lines as its location, the rows in a diff fence, then the words", () => {
  const out = buildMessageWithComments("Keep the miss path simple.", [
    { quote: "The resolver now caches by project id.", text: "Is this cache ever invalidated?" },
    diffComment(),
  ])
  assert.equal(
    out,
    [
      "Keep the miss path simple.",
      "",
      "Comments on your earlier messages (2), each under the passage it is about:",
      "",
      "> The resolver now caches by project id.",
      "",
      "Is this cache ever invalidated?",
      "",
      "> Your edit to packages/server/src/resolver.ts, lines 41-43 (old 41-42):",
      "",
      "```diff",
      "   const key = projectId",
      "-  return lookup(key)",
      "+  const hit = cache.get(key)",
      "+  return hit ?? lookup(key)",
      "```",
      "",
      "Put the miss path on one line.",
    ].join("\n"),
  )
})

test("the location names the file's lines the rows add or keep, the old ones they remove, or only the path", () => {
  const at = (lines: DiffCommentLine[]) => diffLocationLabel("src/a.ts", lines)
  const ctx = (o: number, n: number, text = "x"): DiffCommentLine => ({ sign: " ", text, oldLine: o, newLine: n })
  const add = (n: number): DiffCommentLine => ({ sign: "+", text: "y", newLine: n })
  const del = (o: number): DiffCommentLine => ({ sign: "-", text: "z", oldLine: o })
  assert.equal(at([add(42)]), "Your edit to src/a.ts, line 42")
  assert.equal(at([ctx(40, 41)]), "Your edit to src/a.ts, line 41")
  assert.equal(at([ctx(40, 40), add(41), add(42)]), "Your edit to src/a.ts, lines 40-42")
  assert.equal(at([ctx(41, 41), del(42), add(42), add(43)]), "Your edit to src/a.ts, lines 41-43 (old 41-42)")
  assert.equal(at([del(42), add(42)]), "Your edit to src/a.ts, line 42 (old 42)")
  assert.equal(at([ctx(40, 40), del(41)]), "Your edit to src/a.ts, line 40 (old 40-41)")
  assert.equal(at([del(41)]), "Your edit to src/a.ts, old line 41")
  assert.equal(at([del(41), del(42)]), "Your edit to src/a.ts, old lines 41-42")
  // An edit whose record did not say where it was in the file: the path alone, never the card's own count.
  assert.equal(at([{ sign: " ", text: "x" }, { sign: "+", text: "y" }]), "Your edit to src/a.ts")
  assert.equal(at([{ sign: "-", text: "z" }]), "Your edit to src/a.ts")
})

test("the fence is one backtick longer than the longest run in the rows, and never shorter than three", () => {
  assert.equal(diffFence([{ sign: "+", text: "plain" }]), "```diff\n+plain\n```")
  assert.equal(diffFence([{ sign: " ", text: "``inline``" }]), "```diff\n ``inline``\n```")
  assert.equal(diffFence([{ sign: " ", text: "```" }, { sign: "+", text: "a ```` b" }]), "`````diff\n ```\n+a ```` b\n`````")
  // A row that is itself a fence stays inside the block, and the block reads back whole.
  const sent = buildMessageWithComments("", [diffComment({ diff: { editKey: "k", file: "README.md", lines: [{ sign: " ", text: "```" }, { sign: "+", text: "````ts" }] }, start: 0, end: 2, quote: "Your edit to README.md, lines 3-4" })])
  assert.deepEqual(parseSentComments(sent)?.items[0].lines, [{ sign: " ", text: "```" }, { sign: "+", text: "````ts" }])
})

test("a sent message with comments on edits reads back, alone and mixed with passages", () => {
  const prose = { quote: "The resolver now caches by project id.", text: "Is this cache ever invalidated?\n\nIt never was before." }
  const lines = RESOLVER_LINES.map(({ sign, text }) => ({ sign, text }))
  assert.deepEqual(parseSentComments(buildMessageWithComments("", [diffComment()])), {
    note: "",
    items: [{ quote: "Your edit to packages/server/src/resolver.ts, lines 41-43 (old 41-42)", text: "Put the miss path on one line.", lines }],
  })
  assert.deepEqual(parseSentComments(buildMessageWithComments("note", [prose, diffComment({ text: "One.\n\nTwo." }), prose])), {
    note: "note",
    items: [
      prose,
      { quote: "Your edit to packages/server/src/resolver.ts, lines 41-43 (old 41-42)", text: "One.\n\nTwo.", lines },
      prose,
    ],
  })
  // With the path alone.
  const unknown = diffComment({ quote: "Your edit to src/a.ts", diff: { editKey: "k", file: "/r/src/a.ts", lines: [{ sign: "+", text: "y" }] }, start: 0, end: 1 })
  assert.deepEqual(parseSentComments(buildMessageWithComments("", [unknown]))?.items, [{ quote: "Your edit to src/a.ts", text: unknown.text, lines: [{ sign: "+", text: "y" }] }])
})

test("a broken fence keeps the plain-text rendering, and a passage that only looks like a location stays a passage", () => {
  const message = (...lines: string[]) => [commentsHeader(1), "", ...lines].join("\n")
  const location = "> Your edit to src/a.ts, line 3:"
  // Never closed.
  assert.equal(parseSentComments(message(location, "", "```diff", "+x", "", "words")), null)
  // A row without a sign.
  assert.equal(parseSentComments(message(location, "", "```diff", "x", "```", "", "words")), null)
  // No comment under the rows.
  assert.equal(parseSentComments(message(location, "", "```diff", "+x", "```")), null)
  // An older client sent the location as a plain quote: it reads back as one.
  assert.deepEqual(parseSentComments(message("> Your edit to src/a.ts, line 3", "", "words"))?.items, [{ quote: "Your edit to src/a.ts, line 3", text: "words" }])
  // A prose comment whose own words open with a fence, under a quote that is not a location.
  assert.deepEqual(parseSentComments(message("> a passage:", "", "```diff", "+x", "```", "", "words"))?.items, [{ quote: "a passage:", text: "```diff\n+x\n```\n\nwords" }])
})

test("messages sent before comments on edits read back exactly as they did", () => {
  // Verbatim shapes from the prose-only serialization (2026-10-01 onward), including a comment holding a fence.
  const before = [
    "Looks right.",
    "",
    commentsHeader(2),
    "",
    "> Removed the byName fast path",
    "",
    "Put it back:",
    "",
    "```ts",
    "byName(x)",
    "```",
    "",
    "> 412 passed, 1 skipped",
    "",
    "Which test is skipped?",
  ].join("\n")
  assert.deepEqual(parseSentComments(before), {
    note: "Looks right.",
    items: [
      { quote: "Removed the byName fast path", text: "Put it back:\n\n```ts\nbyName(x)\n```" },
      { quote: "412 passed, 1 skipped", text: "Which test is skipped?" },
    ],
  })
})

// The `isComment` every client before comments on edits shipped (lib/transcriptComments.ts at 67838dfd).
// An older tab with the thread open runs this over the list on its every write, and drops what fails it.
function legacyIsComment(value: unknown): boolean {
  if (!value || typeof value !== "object") return false
  const c = value as Record<string, unknown>
  return (
    typeof c.id === "string" && typeof c.sourceId === "string" && typeof c.quote === "string" && typeof c.text === "string" &&
    Number.isInteger(c.start) && Number.isInteger(c.end) && (c.start as number) >= 0 && (c.end as number) > (c.start as number)
  )
}

test("a stored comment on an edit's lines survives a round trip, and an older tab's checks keep it", () => {
  const list = [comment({}), diffComment()]
  assert.deepEqual(parseStoredComments(serializeStoredComments(list)), list)
  const stored: unknown[] = JSON.parse(serializeStoredComments(list))
  assert.equal(stored.every(legacyIsComment), true, "an older tab keeps it through its read-modify-write")
  // What that older tab sends for it: the location, as a quote.
  assert.equal(commentsWireText([{ quote: diffComment().quote, text: "x" }]), `${commentsHeader(1)}\n\n> Your edit to packages/server/src/resolver.ts, lines 41-43 (old 41-42)\n\nx`)
  // A diff whose rows disagree with its span, or are not rows, is dropped.
  assert.deepEqual(parseStoredComments(JSON.stringify([diffComment({ end: 5 })])), [])
  assert.deepEqual(parseStoredComments(JSON.stringify([diffComment({ diff: { editKey: "k", file: "f", lines: [{ sign: "*", text: "x" }] as never }, start: 0, end: 1 })])), [])
})

test("comments on one message go out as the page draws them: an edit's lines after the prose before it", () => {
  const messages = [{ sourceId: "a1" }]
  const at = (id: string, over: Partial<TranscriptComment>) => (over.diff ? diffComment({ id, ...over }) : comment({ id, ...over }))
  const edit = (order: number, prose: number | undefined) => ({ editKey: `k${order}`, file: "f", lines: RESOLVER_LINES, order, at: prose })
  const ordered = inTranscriptOrder(
    [
      at("after-edit", { start: 40, end: 45 }),
      at("second-edit", { diff: edit(1, 40), start: 0, end: 4 }),
      at("first-edit-late-row", { diff: edit(0, 40), start: 2, end: 6 }),
      at("unplaced-edit", { diff: edit(2, undefined), start: 0, end: 4 }),
      at("first-edit", { diff: edit(0, 40), start: 0, end: 4 }),
      at("before-edit", { start: 3, end: 9 }),
      at("last-prose", { start: 90, end: 95 }),
    ],
    messages,
  )
  assert.deepEqual(ordered.map((c) => c.id), ["before-edit", "first-edit", "first-edit-late-row", "second-edit", "after-edit", "last-prose", "unplaced-edit"])
})

test("an edit's key is stable for the same edit, and two identical edits in one message are told apart", () => {
  const a = { file: "/r/a.ts", old: "x", new: "y" }
  const b = { file: "/r/a.ts", old: "x", new: "z" }
  const again = { ...a }
  assert.equal(diffEditKey(a), diffEditKey({ ...a }))
  assert.notEqual(diffEditKey(a), diffEditKey(b))
  const keys = messageEditKeys([a, b, again])
  assert.deepEqual([keys.get(a), keys.get(b), keys.get(again)], [
    { key: diffEditKey(a), order: 0 },
    { key: diffEditKey(b), order: 1 },
    { key: `${diffEditKey(a)}.1`, order: 2 },
  ])
})

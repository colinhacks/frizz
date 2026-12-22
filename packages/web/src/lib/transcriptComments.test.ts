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
  editHoldsRows,
  inTranscriptOrder,
  isEditOf,
  messageEditKeys,
  messageEdits,
  pageSourceId,
  parseSentComments,
  parseStoredComments,
  sentCommentEdit,
  sentEditPath,
  serializeStoredComments,
  trimOffsets,
  type DiffCommentLine,
  type PageAnchor,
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
      "> Your edit to packages/server/src/resolver.ts, lines 41-43:",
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
  assert.equal(at([ctx(41, 41), del(42), add(42), add(43)]), "Your edit to src/a.ts, lines 41-43")
  assert.equal(at([del(42), add(42)]), "Your edit to src/a.ts, line 42")
  assert.equal(at([ctx(40, 40), del(41)]), "Your edit to src/a.ts, line 40")
  assert.equal(at([del(41)]), "Your edit to src/a.ts, old line 41")
  assert.equal(at([del(41), del(42)]), "Your edit to src/a.ts, old lines 41-42")
  // An edit whose record did not say where it was in the file: the path alone, never the card's own count.
  assert.equal(at([{ sign: " ", text: "x" }, { sign: "+", text: "y" }]), "Your edit to src/a.ts")
  assert.equal(at([{ sign: "-", text: "z" }]), "Your edit to src/a.ts")
  // The reader of a sent location gets back the path the writer put in, whatever the rows were.
  for (const lines of [[add(42)], [ctx(40, 40), add(41), add(42)], [del(41), del(42)], [{ sign: " ", text: "x" } as DiffCommentLine]]) {
    assert.equal(sentEditPath(diffLocationLabel("src/a, b.ts", lines)), "src/a, b.ts")
  }
  assert.equal(sentEditPath("The resolver now caches by project id."), null)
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
    items: [{ quote: "Your edit to packages/server/src/resolver.ts, lines 41-43", text: "Put the miss path on one line.", lines }],
  })
  assert.deepEqual(parseSentComments(buildMessageWithComments("note", [prose, diffComment({ text: "One.\n\nTwo." }), prose])), {
    note: "note",
    items: [
      prose,
      { quote: "Your edit to packages/server/src/resolver.ts, lines 41-43", text: "One.\n\nTwo.", lines },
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
  assert.equal(commentsWireText([{ quote: diffComment().quote, text: "x" }]), `${commentsHeader(1)}\n\n> Your edit to packages/server/src/resolver.ts, lines 41-43\n\nx`)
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

test("a sent location names its file, whatever lines it names, and a passage names none", () => {
  assert.equal(sentEditPath("Your edit to src/resolver.ts, lines 41-43"), "src/resolver.ts")
  assert.equal(sentEditPath("Your edit to src/cache.ts, line 14"), "src/cache.ts")
  assert.equal(sentEditPath("Your edit to src/cache.ts, old lines 3-4"), "src/cache.ts")
  assert.equal(sentEditPath("Your edit to src/index.ts"), "src/index.ts")
  assert.equal(sentEditPath("the cache is read before the lookup"), null)
  assert.equal(isEditOf("/repo/src/resolver.ts", "src/resolver.ts"), true)
  assert.equal(isEditOf("/elsewhere/a.ts", "/elsewhere/a.ts"), true, "a file outside the project is named whole")
  assert.equal(isEditOf("/repo/lib/resolver.ts", "src/resolver.ts"), false)
  assert.equal(isEditOf("/repo/xsrc/resolver.ts", "src/resolver.ts"), false, "a path matches at a separator only")
})

test("a sent comment's rows are looked for in the edit they were written on: the named file's newest edit before the send that holds them", () => {
  const original = { file: "/r/src/resolver.ts", old: "export function resolve(id) {\n  return lookup(id)\n}", new: "export function resolve(id) {\n  return cache.get(id) ?? lookup(id)\n}" }
  const cache = { file: "/r/src/cache.ts", old: "export function forget(key) {\n  cache.delete(key)\n}", new: "/** Drop one. */\nexport function forget(key) {\n  cache.delete(key)\n}" }
  const followUp = { file: "/r/src/resolver.ts", old: original.new, new: "export function resolve(id) {\n  return cache.get(id) ?? load(id)\n}" }
  const tools = (...edits: { file: string; old: string; new: string }[]) => edits.map((edit) => ({ edit }))
  const messages = [
    { sourceId: "a1", tools: tools(original, cache) },
    { sourceId: "u1", tools: [] },
    { sourceId: "a2", tools: tools(followUp) },
  ]
  const keyOf = (edit: typeof original, i: number) => messageEditKeys(messageEdits(messages[i])).get(edit)!.key
  const sent = (quote: string, ...rows: string[]) => ({ quote, lines: rows.map((r) => ({ sign: r[0] as DiffCommentLine["sign"], text: r.slice(1) })) })

  // Kept rows the agent's follow-up kept too: the edit before the send, not the newer one after it.
  const kept = sent("Your edit to src/resolver.ts, line 1", " export function resolve(id) {")
  assert.equal(editHoldsRows(followUp, kept.lines), true, "the follow-up holds the rows as well")
  assert.deepEqual(sentCommentEdit(messages, "u1", kept), { sourceId: "a1", editKey: keyOf(original, 0) })
  // A short row every edit has: only an edit in the file the location names, though another file's came later.
  const brace = sent("Your edit to src/resolver.ts, line 3", " }")
  assert.equal(editHoldsRows(cache, brace.lines), true, "the other file's edit holds a `}` too")
  assert.deepEqual(sentCommentEdit(messages, "u1", brace), { sourceId: "a1", editKey: keyOf(original, 0) })
  // A comment sent after the follow-up was written on it.
  assert.deepEqual(sentCommentEdit([...messages, { sourceId: "u2", tools: [] }], "u2", kept), { sourceId: "a2", editKey: keyOf(followUp, 2) })
  // A bubble the list does not name (an older server's message, with no id) looks back from the end.
  assert.deepEqual(sentCommentEdit(messages, undefined, kept), { sourceId: "a2", editKey: keyOf(followUp, 2) })
  // Nothing before the send holds them; a passage is not an edit's.
  assert.equal(sentCommentEdit(messages, "u1", sent("Your edit to src/resolver.ts, line 2", "+  return cache.get(id) ?? load(id)")), null)
  assert.equal(sentCommentEdit(messages, "u1", { quote: "the cache comes first" }), null)
})

test("a message's edits are keyed in the order it draws them, its parts where it has them", () => {
  const a = { file: "/r/a.ts", old: "x", new: "y" }
  const b = { file: "/r/b.ts", old: "x", new: "y" }
  assert.deepEqual(messageEdits({ tools: [{ edit: a }, {}, { edit: b }] }), [a, b])
  assert.deepEqual(messageEdits({ tools: [{ edit: a }, { edit: b }], parts: [{ kind: "tools", tools: [{ edit: b }] }, { kind: "text" }, { kind: "tools", tools: [{ edit: a }] }] }), [b, a])
  // Two identical edits in one message: the newer of the two is the one before the send.
  const twice = [{ sourceId: "a1", tools: [{ edit: a }, { edit: { ...a } }] }, { sourceId: "u1", tools: [] }]
  assert.deepEqual(sentCommentEdit(twice, "u1", { quote: "Your edit to a.ts", lines: [{ sign: "+", text: "y" }] }), { sourceId: "a1", editKey: `${diffEditKey(a)}.1` })
})

const onPage = (over: Partial<TranscriptComment>, page: Partial<PageAnchor> = {}): TranscriptComment => {
  const path = page.path ?? "/Users/me/repo/plans/options.html"
  return comment({ sourceId: pageSourceId(path), page: { path, file: "plans/options.html", kind: "text", selector: "#b > p", ...page }, ...over })
}

test("a comment on a page is sent with where it is, and reads back as the bubble draws it", () => {
  const list = [
    onPage({ quote: "Quiet beside\nthe summary", text: "Louder.\n\nMuch louder." }, { heading: "Option B" }),
    onPage({ quote: "Pay $42.00", text: "Rounder." }, { kind: "element", selector: "#b > button", tag: "button", heading: "Option B" }),
    onPage({ quote: "", text: "Swap this picture." }, { kind: "element", selector: "body > img", tag: "img" }),
    onPage({ quote: "Which one?", text: "Option A" }, { kind: "field", selector: "[data-feedback=pick]", field: "pick", state: "[true]" }),
  ]
  const wire = buildMessageWithComments("Go with A.", list)
  assert.equal(wire, [
    "Go with A.",
    "",
    commentsHeader(4, "page"),
    "",
    "> Your page plans/options.html, under “Option B”:",
    "> Quiet beside the summary",
    "",
    "Louder.",
    "",
    "Much louder.",
    "",
    "> Your page plans/options.html, at `#b > button` under “Option B”:",
    "> Pay $42.00",
    "",
    "Rounder.",
    "",
    "> Your page plans/options.html, at `body > img`:",
    "",
    "Swap this picture.",
    "",
    "> Your page plans/options.html, feedback box “pick”:",
    "",
    "Option A",
  ].join("\n"))
  const file = "plans/options.html"
  assert.deepEqual(JSON.parse(JSON.stringify(parseSentComments(wire))), {
    note: "Go with A.",
    items: [
      { quote: "Quiet beside the summary", text: "Louder.\n\nMuch louder.", page: { file, heading: "Option B" } },
      { quote: "Pay $42.00", text: "Rounder.", page: { file, heading: "Option B", selector: "#b > button" } },
      { quote: "", text: "Swap this picture.", page: { file, selector: "body > img" } },
      { quote: "", text: "Option A", page: { file, field: "pick" } },
    ],
  })
})

test("a send of both names both in its header, and one of messages alone reads as it always has", () => {
  const message = comment({ quote: "the passage", text: "why?" })
  const both = commentsWireText([message, onPage({ quote: "Pay", text: "Shorter." })])
  assert.ok(both.startsWith(commentsHeader(2, "both")))
  assert.equal(parseSentComments(both)?.items.length, 2)
  assert.ok(commentsWireText([message]).startsWith(commentsHeader(1)))
  const twoPages = [onPage({ text: "a" }), onPage({ text: "b" }, { path: "/Users/me/repo/plans/report.md", file: "plans/report.md" })]
  assert.ok(commentsWireText(twoPages).startsWith(commentsHeader(2, "both")))
})

test("pages come after the transcript, each page's comments together and in the order they stand on it", () => {
  const report = { path: "/Users/me/repo/report.md", file: "report.md" }
  const list = [
    onPage({ id: "options-late", start: 40, end: 45 }),
    onPage({ id: "report", start: 1, end: 5 }, report),
    onPage({ id: "options-early", start: 3, end: 9 }),
    comment({ id: "paged-out", sourceId: "gone" }),
    comment({ id: "message", sourceId: "a1" }),
  ]
  assert.deepEqual(inTranscriptOrder(list, [{ sourceId: "a1" }]).map((c) => c.id), ["message", "paged-out", "options-early", "options-late", "report"])
})

test("a stored comment on a page survives a round trip, and one whose place is malformed is dropped", () => {
  const good = onPage({ quote: "Pay", text: "Shorter." }, { heading: "Option B", prefix: "a ", suffix: " b" })
  assert.deepEqual(parseStoredComments(serializeStoredComments([good])), [good])
  for (const page of [{ selector: 3 }, { kind: "field" }, { kind: "other" }, { path: undefined }, { heading: 1 }]) {
    assert.deepEqual(parseStoredComments(JSON.stringify([{ ...good, page: { ...good.page, ...page } }])), [], JSON.stringify(page))
  }
})

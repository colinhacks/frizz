import assert from "node:assert/strict"
import test from "node:test"
import { buildMessageWithComments, DIAGRAM_CHANGE_ONLY, diagramCopyOf, inTranscriptOrder, isDiagramLocation, parseSentComments, parseStoredComments, serializeStoredComments, type TranscriptComment } from "./transcriptComments.ts"

const SOURCE = "flowchart LR\n    A[Cart] --> B{Paid?}\n    B -->|No| C[Cancel]"
const EDITED = "flowchart LR\n    A[Cart] --> B{Paid?}\n    B -->|No| C[Ask again]\n    C --> A"
const change = (over: Partial<TranscriptComment> = {}): TranscriptComment => ({
  id: "d1", sourceId: "m1", start: 0, end: 1, quote: "Your flowchart diagram, with the change suggested", text: "Offer another card.", diagram: { source: SOURCE, edited: EDITED, at: 40 }, ...over,
})

test("a suggested change to a diagram goes out as the whole source in one diff, and reads back", () => {
  const sent = buildMessageWithComments("Two things.", [change(), change({ id: "d2", text: "" })])
  assert.ok(sent.includes([
    "> Your flowchart diagram, with the change suggested:", "", "```diff", " flowchart LR", "     A[Cart] --> B{Paid?}",
    "-    B -->|No| C[Cancel]", "+    B -->|No| C[Ask again]", "+    C --> A", "```", "", "Offer another card.",
  ].join("\n")), sent)
  const read = parseSentComments(sent)
  assert.equal(read?.note, "Two things.")
  assert.deepEqual(read?.items.map((item) => item.text), ["Offer another card.", DIAGRAM_CHANGE_ONLY])
  assert.equal(read?.items[0].lines?.filter((line) => line.sign !== "-").map((line) => line.text).join("\n"), EDITED)
})

test("a pending change survives the draft store, and stands where its diagram does among the message's comments", () => {
  const passage = (id: string, start: number): TranscriptComment => ({ id, sourceId: "m1", start, end: start + 5, quote: "words", text: "x" })
  const stored = parseStoredComments(serializeStoredComments([passage("after", 60), change(), passage("before", 10)]))
  assert.deepEqual(stored[1].diagram, { source: SOURCE, edited: EDITED, at: 40 })
  assert.deepEqual(inTranscriptOrder(stored, [{ sourceId: "m1" }]).map((c) => c.id), ["before", "d1", "after"])
})

test("two diagrams drawn from one source keep a change each, through the draft store and the send", () => {
  const second = change({ id: "d2", diagram: { source: SOURCE, edited: EDITED, at: 90, copy: 1 } })
  assert.deepEqual(parseStoredComments(serializeStoredComments([change(), second])).map((c) => c.diagram?.copy), [undefined, 1])
  const items = parseSentComments(buildMessageWithComments("", [change(), second]))?.items ?? []
  assert.deepEqual(items.map((item) => [isDiagramLocation(item.quote), diagramCopyOf(item.quote), item.lines?.length]), [[true, 0, 5], [true, 1, 5]])
})

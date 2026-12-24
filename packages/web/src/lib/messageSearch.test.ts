import assert from "node:assert/strict"
import test from "node:test"
import { leadToMatch } from "./messageSearch.ts"

const marked = (s: { text: string; marks: Array<[number, number]> }) => s.marks.map(([a, b]) => s.text.slice(a, b))

test("a snippet whose match starts far in is cut at a word just before it, its marks moved with the text", () => {
  const text = "Fixed — every Chromium the harness starts now passes the mock keychain flag."
  const start = text.indexOf("mock")
  const cut = leadToMatch({ text, marks: [[start, start + 4], [start + 5, start + 13]] }, 20)
  assert.equal(cut.text, "…now passes the mock keychain flag.")
  assert.deepEqual(marked(cut), ["mock", "keychain"])
})

test("a snippet whose match is near its start, or that has no match, is left whole", () => {
  const near = { text: "The CI runner has no mock keychain configured", marks: [[21, 25]] as Array<[number, number]> }
  assert.equal(leadToMatch(near, 24), near)
  const none = { text: "no marks at all", marks: [] }
  assert.equal(leadToMatch(none), none)
})

test("a match inside one long word is cut at the match itself", () => {
  const text = `${"x".repeat(40)}needle`
  const cut = leadToMatch({ text, marks: [[40, 46]] }, 20)
  assert.equal(cut.text, "…needle")
  assert.deepEqual(marked(cut), ["needle"])
})

test("a search whose first page fails, or that has no board to ask, answers no rows rather than leaving the last query's", async () => {
  const { searchMessages, setMessageSource } = await import("./messageSearch.ts")
  setMessageSource("failing", { searchMessages: () => Promise.reject(new Error("offline")), key: ({ slug }) => slug })
  const failed = await new Promise<unknown[]>((resolve) => searchMessages("keychain", resolve, ["failing"]))
  assert.deepEqual(failed, [])
  const none = await new Promise<unknown[]>((resolve) => searchMessages("keychain", resolve, ["no-such-board"]))
  assert.deepEqual(none, [])
})

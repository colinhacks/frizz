import { test } from "node:test"
import assert from "node:assert/strict"
import { signalFenceBlocks, signalFenceOf, unclosedSignalFence } from "./signal-fence.ts"

// Which fence a message signals with. The server's fold and the web's renderer both read this, so these
// shapes are where the two used to disagree (2026-11-11): the web drew a card for every one the server
// ignored, and the server read a fence the web knew to be quoted.
const kind = (text: string) => signalFenceOf(text)?.kind ?? "none"
const T4 = "`".repeat(4)

test("the last fence signals when it closes the message", () => {
  assert.equal(kind("Shipped.\n\n```done\n- Fixed it.\n```"), "done")
  assert.equal(kind("Shipped.\n\n```done\n- Fixed it.\n```\n\n   \n"), "done", "trailing whitespace")
  assert.equal(kind("```done\r\n- Fixed it.\r\n```\r\n"), "done", "CRLF")
  assert.equal(kind("```awaiting\nhold\n```\nlater\n```done\nfinished\n```"), "done", "the last of several")
})

test("prose after the last fence means it was explanatory", () => {
  assert.equal(kind("```done\n- Fixed it.\n```\n\nAnything else?"), "none")
  assert.equal(signalFenceOf("```done\n- Fixed it.\n```\n\nAnything else?"), undefined)
})

test("```question fences may follow it, and nothing else may", () => {
  const park = "```awaiting\nshells: [b1]\nstatus: working\nfor: 1h\n```"
  assert.equal(kind(`${park}\n\n\`\`\`question\nid: settings-store\n\`\`\`\n`), "awaiting", "a reference")
  assert.equal(kind(`${park}\n\n\`\`\`question\nid: a\n\`\`\`\n\n\`\`\`question\nid: b\n\`\`\``), "awaiting", "two")
  assert.equal(kind(`${park}\n\n\`\`\`question\nid: a\n\`\`\`\n\nOne more thing.`), "none", "prose after them")
  assert.equal(kind(`${park}\n\n\`\`\`bash\nls\n\`\`\``), "none", "a code block is not a question")
})

test("a fence quoted inside another code block is not a fence", () => {
  assert.equal(kind(`Write it like this:\n\n${T4}\n\`\`\`done\n- Landed the fix.\n\`\`\`\n${T4}`), "none")
  assert.equal(kind(`Write it like this:\n\n${T4}\n\`\`\`done\n- Landed.\n\`\`\`\n${T4}\n\n\`\`\`done\n- Real.\n\`\`\``), "done")
  // An unclosed code block earlier runs to the end of the message, the way a renderer draws it.
  assert.equal(kind("Here:\n\n```ts\nconst x = 1\n\n```awaiting\nsteps:\n  - Sign in\n```"), "none")
})

test("a code block that closes the fence early leaves no signal", () => {
  assert.equal(kind("```awaiting\nsteps:\n  - Paste the email below\n---\n```\nHi Ana,\n```\n\nThanks.\n```"), "none")
  // …and a fence opened with four backticks holds one.
  assert.equal(kind(`${T4}awaiting\nsteps:\n  - Paste the email below\n---\n\`\`\`\nHi Ana,\n\`\`\`\n${T4}`), "awaiting")
})

test("an empty fence closes on its own closer, not a later code block's", () => {
  const text = "```done\n```\n\nOne more thing:\n\n```ts\nconst x = 1\n```"
  assert.deepEqual(signalFenceBlocks(text).map((f) => text.slice(f.start, f.end)), ["```done\n```"])
  assert.equal(kind(text), "none", "prose follows it")
  assert.equal(kind("Shipped.\n\n```done\n```"), "done")
  assert.equal(signalFenceOf("Shipped.\n\n```done\n```")?.raw, "")
})

// A CLOSING LINE WITH TEXT GLUED ON (2026-12-14). The shapes are Gemini 4 Neon's own, from the turns that
// drew raw code blocks on the human's board: a stray token stuck to the closing backticks.
const PARK = "```awaiting\nboards: [bdw_a1b2c3d4e5f6]\nstatus: watching\nfor: 30d"

test("a fence whose closing line carries text never closes, and says which line", () => {
  const atEnd = `Status as of this morning.\n\n${PARK}\n\`\`\`Bleach\n`
  assert.equal(kind(atEnd), "none")
  assert.deepEqual(unclosedSignalFence(atEnd), { kind: "awaiting", line: "```Bleach" })
  assert.deepEqual(unclosedSignalFence(`${PARK}\n\`\`\`吐\n\n(Watching the board.)`), { kind: "awaiting", line: "```吐" })
  assert.deepEqual(unclosedSignalFence("```done\n- Landed it."), { kind: "done" }, "no closer at all")
})

test("a later bare closer does not rescue it: the swallowed token and prose are no park", () => {
  const swallowed = `${PARK}\n\`\`\`Bleach\nWait, that token again!\n\`\`\``
  assert.equal(kind(swallowed), "none")
  assert.deepEqual(signalFenceBlocks(swallowed), [])
  assert.deepEqual(unclosedSignalFence(swallowed), { kind: "awaiting", line: "```Bleach" })
  // The worker re-sent the fence in the same message, but CommonMark draws it inside the first one.
  const resent = `${PARK}\n\`\`\`吐\n\n\n${PARK}\n\`\`\``
  assert.equal(kind(resent), "none")
  assert.deepEqual(unclosedSignalFence(resent), { kind: "awaiting", line: "```吐" })
})

test("a three-backtick fence holding a code block at the line start is caught the same way", () => {
  const nested = "```awaiting\nsteps:\n  - Run this\n```bash\nnpm i\n```\n```"
  assert.equal(kind(nested), "none")
  assert.deepEqual(unclosedSignalFence(nested), { kind: "awaiting", line: "```bash" })
})

test("fences that close are not unclosed", () => {
  assert.equal(unclosedSignalFence(`${PARK}\n\`\`\``), undefined)
  assert.equal(unclosedSignalFence("```done\n- Fixed it.\n```\n\nAnything else?"), undefined, "a stray fence is not this")
  assert.equal(unclosedSignalFence("No fence here."), undefined)
  assert.equal(unclosedSignalFence(`Write it like this:\n\n${T4}\n\`\`\`done\n- Landed.\n${T4}`), undefined, "a quoted opener")
  // Inner blocks shorter than the opener, or indented under a step, are the fence's own content.
  assert.equal(kind(`${T4}awaiting\nsteps:\n  - Paste it\n---\n\`\`\`ts\nx\n\`\`\`\n${T4}`), "awaiting")
  assert.equal(unclosedSignalFence(`${T4}awaiting\nsteps:\n  - Paste it\n---\n\`\`\`ts\nx\n\`\`\`\n${T4}`), undefined)
  assert.equal(kind("```awaiting\nsteps:\n  - Run this\n\n    ```bash\n    npm i\n    ```\n```"), "awaiting")
})

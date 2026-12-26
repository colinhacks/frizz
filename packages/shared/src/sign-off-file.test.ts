import { test } from "node:test"
import assert from "node:assert/strict"
import { applySignOffEdits, readSignOff, signOffHeadline, signOffProse, signOffSteps } from "./sign-off-file.ts"
import { runsSignOff } from "./sign-off.ts"
import { readSignedOff, signedOffMessage, signedOffOutput } from "./signed-off.ts"

const FILE = "The importer is fixed.\n\nIt skips rows with no date.\nTwo files are left.\n\n- [ ] Merge [the fix](https://example.com/1)\n"
const text = (file: string, ...edits: { at?: string; to?: string; text: string }[]) => {
  const out = applySignOffEdits(file, edits)
  assert.ok("text" in out, "error" in out ? out.error : "")
  return out.text
}

test("an edit names what it replaces by how it starts, and by how it ends when that is past the line", () => {
  assert.equal(text("", { text: "First version." }), "First version.\n")
  assert.equal(text(FILE, { at: "Two files", text: "One file is left." }), FILE.replace("Two files are left.", "One file is left."))
  assert.equal(text(FILE, { at: "It skips", to: "are left.", text: "All files are in." }), "The importer is fixed.\n\nAll files are in.\n\n- [ ] Merge [the fix](https://example.com/1)\n")
  assert.equal(text(FILE, { at: "- [ ] Merge", text: "" }), "The importer is fixed.\n\nIt skips rows with no date.\nTwo files are left.\n")
  // The end is looked for after the start: a question block opens and closes on the same three backticks.
  assert.equal(text("One.\n\n```question\nid: a\n```\n\nTwo.\n", { at: "```question", to: "```", text: "" }), "One.\n\nTwo.\n")
  assert.equal(text("One. Two.\n", { at: "One.", to: "One.", text: "1." }), "1. Two.\n")
  // Backticks alone are the line that closes a block, not the one the next block opens on.
  assert.equal(text("One.\n\n```question\nid: a\n```\n\nTwo.\n", { at: "One.", to: "```", text: "1." }), "1.\n\nTwo.\n")
  // Added at the end when nothing is named, and each edit reads the text the one before it left.
  assert.equal(text("One.\n", { text: "Two." }, { at: "Two.", text: "Three." }), "One.\n\nThree.\n")
})

test("the blank lines a worker writes around its words stand, once", () => {
  const list = "- One\n- Two\n- Three\n"
  assert.equal(text(list, { at: "- Two", text: "\n**Two.** It moved.\n" }), "- One\n\n**Two.** It moved.\n\n- Three\n")
  assert.equal(text("One.\n\nTwo.\n\nThree.\n", { at: "Two.", text: "\n\n\nTwo and a half.\n\n" }), "One.\n\nTwo and a half.\n\nThree.\n")
  assert.equal(text("One. Two.\n", { at: "Two.", text: "\n\nTwo and a half." }), "One. \n\nTwo and a half.\n")
})

test("an edit that would leave half a question behind changes nothing", () => {
  const file = "Above.\n\n```question\nid: store\nkind: text\nquestion: Which store?\n```\n\nBelow.\n"
  for (const edit of [{ at: "Above.", to: "id: store", text: "x" }, { at: "question: Which", to: "Below.", text: "x" }]) {
    const out = applySignOffEdits(file, [edit])
    assert.match("error" in out ? out.error : "", /half of the question `store`[^]*Nothing was changed/)
  }
  // A new wording of one end of it, and the whole of it with what stands around it, both fit.
  assert.match(text(file, { at: "```question", to: "kind: text", text: "```question\nid: store\nkind: secret" }), /kind: secret\nquestion: Which store/)
  assert.equal(text(file, { at: "Above.", to: "```", text: "Decided." }), "Decided.\n\nBelow.\n")
})

test("a name that fits nowhere, or in two places, changes nothing and hands the file back", () => {
  for (const edit of [{ at: "Not there", text: "x" }, { at: "The importer", to: "not there", text: "x" }, { at: "i", text: "x" }]) {
    const out = applySignOffEdits(FILE, [{ at: "Two files", text: "None left." }, edit])
    assert.ok("error" in out)
    // The first edit of a refused call never lands, so the file it is told about is the one it edits next.
    assert.ok(out.error.includes("Nothing was changed"))
  }
})

test("what the command prints reads back as the message the turn rested on", () => {
  const fence = "```awaiting\nshells: [\"bash_1\"]\nstatus: working\nfor: 2h\n```"
  for (const s of [
    { rev: 3, saved: true, note: "CI went green --> merged <b>", reply: "Yes, both files.\n\n```sh\nnub run test\n```", fence },
    { rev: 0, saved: false, reply: "", fence },
    // A turn another thread started, with nothing for the human: it rests on what it answered that thread.
    { rev: 2, saved: false, reply: "", fence: "" },
  ]) {
    const printed = signedOffOutput(s)
    assert.deepEqual(readSignedOff(printed), s)
    assert.deepEqual(readSignedOff(`Chunk ID: 1\nOutput:\n${printed}\n`), s, "a harness prints lines of its own above it")
    assert.ok(printed.includes(signedOffMessage(s)))
  }
})

test("a transcript that only quotes one is no sign-off", () => {
  const printed = signedOffOutput({ rev: 1, saved: true, note: "n", reply: "", fence: "```done\nLanded.\n```" })
  assert.equal(readSignedOff(`${printed}\nand more output`), undefined)
  assert.equal(readSignedOff(`  "text": "${printed.replaceAll("\n", "\\n")}"`), undefined)
  assert.equal(readSignedOff("nothing"), undefined)
})

test("a call known to run the command is read for what it printed, wherever that stands", () => {
  const s = { rev: 3, saved: true, note: "It's \"done\"", reply: "C:\\tmp\n\nok", fence: "```done\nLanded.\n```" }
  const printed = signedOffOutput(s)
  assert.deepEqual(readSignedOff(`[main 1a2b3c4] fix\n${printed}\nThe importer reads both files.\n`, true), s, "a worker that printed its file after saving it")
  // Codex runs shell calls from a script, which glues what each returned together as JSON.
  const result = (output: string) => JSON.stringify({ chunk_id: "9f70b4", exit_code: 0, output })
  assert.deepEqual(readSignedOff(`Script completed\nOutput:\n${result("[main 1a2b3c4] fix")}${result(printed)}`, true), s)
  assert.equal(readSignedOff("Nothing in the sign-off starts with \"x\".", true), undefined, "a refusal")
})

test("a command runs the sign-off, or only writes about it", () => {
  for (const runs of ["frizzctl signoff '{}'", "git commit -qam x && frizzctl signoff <<'EOF'\n{}\nEOF\ncat SIGNOFF.md", "text(await tools.exec_command({cmd:`frizzctl signoff <<'EOF'\n{}\nEOF`}))"]) assert.ok(runsSignOff(runs), runs)
  for (const names of ["cat <<'EOF' > notes.md\nthen frizzctl signoff\nEOF", "tail -3 signoff.log", "frizzctl done"]) assert.ok(!runsSignOff(names), names)
})

test("the file reads into prose, cards and steps in the order they stand", () => {
  const file = [
    "The **nightly digest** no longer sends twice.", "", "```question", "id: Stale-Subscribers", "kind: choice", "question: Unsubscribe them?", "options:", "  - Keep them", "  - Unsubscribe them", "```",
    "", "- [ ] Rotate [the key](https://example.com/keys)", "- [x] Sign in", "", "```md", "- [ ] quoted, not a step", "```",
  ].join("\n")
  assert.deepEqual(readSignOff(file).map((p) => p.kind), ["prose", "question", "step", "step", "prose"])
  assert.deepEqual(readSignOff(file)[1], { kind: "question", id: "stale-subscribers" })
  assert.deepEqual(signOffSteps(file), [{ text: "Rotate [the key](https://example.com/keys)", done: false }, { text: "Sign in", done: true }])
  assert.equal(signOffHeadline(file), "The nightly digest no longer sends twice.")
  assert.equal(signOffHeadline("---\n\n## [acme/app#12](https://example.com) is `ready`\n"), "acme/app#12 is ready")
  assert.equal(signOffHeadline(""), "")
})

test("a step's body is what is indented under it, and is no part of the prose around it", () => {
  const file = "Before.\n\n- [ ] Approve [the run](https://example.com/run/1)\n\n  It publishes at once.\n\n  ```sh\n  acme publish\n  ```\n\nAfter.\n"
  assert.deepEqual(signOffSteps(file), [{ text: "Approve [the run](https://example.com/run/1)", body: "It publishes at once.\n\n```sh\nacme publish\n```", done: false }])
  assert.equal(signOffProse(file), "Before.\n\nAfter.\n")
})

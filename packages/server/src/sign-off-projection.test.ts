// WHERE THE ONE SIGN-OFF STANDS IN THE CHAT, driven through each backend's real fold from the records its harness
// writes. `chat` spells what a reader sees, top to bottom.
import { test } from "node:test"
import assert from "node:assert/strict"
import { signedOffOutput, type TranscriptMessage } from "@frizz/shared"
import { projectSignOffFile } from "./sign-off-projection.ts"
import { projectSignOffs } from "./sign-offs.ts"
import { createBackendTranscriptFold } from "./transcript.ts"

const at = (s: number) => new Date(Date.UTC(2027, 0, 1, 0, 0, s)).toISOString()
const FENCE = "```awaiting\nstatus: needs_input\ntitle: x\n```"
let n = 0
const printed = (c: { note?: string; reply?: string; rev?: number }) => signedOffOutput({ rev: c.rev ?? 1, saved: c.note !== undefined, ...(c.note !== undefined ? { note: c.note } : {}), reply: c.reply ?? "", fence: FENCE })
const COMMAND = "frizzctl signoff <<'EOF'\n{\"edits\": [{\"text\": \"a; b && c | d\"}]}\nEOF"

type Step = { you: string } | { wake: string } | { says: string } | { narrates: string } | { runs: string } | { signs: { note?: string; reply?: string; rev?: number }; command?: string; uncut?: string }
const WAKE = (text: string) => `${text}\n\n<!-- frizz-wake:w${++n} -->`

function claude(steps: Step[]): object[] {
  return steps.flatMap((step): object[] => {
    const id = `t${++n}`
    const user = (content: unknown) => ({ type: "user", uuid: `u${n}`, timestamp: at(n), message: { role: "user", content } })
    const assistant = (stop: string, block: object) => ({ type: "assistant", uuid: `a${++n}`, timestamp: at(n), message: { id: `m${n}`, role: "assistant", model: "m", stop_reason: stop, content: [block] } })
    if ("you" in step) return [user(step.you)]
    if ("wake" in step) return [user(WAKE(step.wake))]
    if ("says" in step) return [assistant("end_turn", { type: "text", text: step.says })]
    if ("narrates" in step) return [assistant("tool_use", { type: "text", text: step.narrates })]
    const command = "runs" in step ? step.runs : step.command ?? COMMAND
    const call = assistant("tool_use", { type: "tool_use", id, name: "Bash", input: { command } })
    const result = user([{ type: "tool_result", tool_use_id: id, content: "runs" in step ? "ok" : printed(step.signs) }])
    if ("runs" in step) return [call, result]
    return [call, result, ...(step.uncut === undefined
      ? [{ type: "attachment", uuid: `h${n}`, timestamp: at(n), attachment: { type: "hook_stopped_continuation", message: "You rested here." } }]
      : [assistant("end_turn", { type: "text", text: step.uncut })])]
  })
}
function acp(steps: Step[]): object[] {
  return steps.flatMap((step): object[] => {
    const id = `t${++n}`
    if ("you" in step) return [{ kind: "user-message", at: at(n), text: step.you, synthetic: false }, { kind: "turn-start", at: at(n) }]
    if ("wake" in step) return [{ kind: "user-message", at: at(n), text: WAKE(step.wake), synthetic: false }, { kind: "turn-start", at: at(n) }]
    if ("says" in step) return [{ kind: "assistant-text", at: at(n), text: step.says, final: true }, { kind: "turn-end", at: at(n) }]
    if ("narrates" in step) return [{ kind: "assistant-text", at: at(n), text: step.narrates, final: true }]
    const command = "runs" in step ? step.runs : step.command ?? COMMAND
    const call = { kind: "tool-call", at: at(n), id, name: "Bash", input: { command }, acp: { kind: "execute", title: command } }
    const result = { kind: "tool-result", at: at(n), id, text: "runs" in step ? "ok" : printed(step.signs) }
    if ("runs" in step) return [call, result]
    return [call, result, ...(step.uncut === undefined ? [] : [{ kind: "assistant-text", at: at(n), text: step.uncut, final: true }]), { kind: "turn-end", at: at(n) }]
  })
}

function project(backend: "claude" | "acp", steps: Step[], file: string | undefined): TranscriptMessage[] {
  const fold = createBackendTranscriptFold(backend, "p")
  for (const rec of backend === "claude" ? claude(steps) : acp(steps)) fold.ingest(`${JSON.stringify(rec)}\n`)
  return projectSignOffFile(projectSignOffs([...fold.allMessages()]), file === undefined ? undefined : { rev: 1, text: file, at: at(0) })
}
const line = (m: TranscriptMessage): string => {
  if (m.signOffFile) return `[${m.text}]`
  if (m.signOffSave) return `saved: ${m.text}`
  if (m.boundary === "rest") return "--"
  if (m.role === "user") return `${m.wake ? "wake" : "you"}: ${m.text.split("\n")[0]}`
  return [m.text, ...m.tools.map((t) => `$ ${(t.command ?? t.detail ?? "").split("\n")[0]}`)].filter(Boolean).join(" ")
}
// An ACP file draws no rule at a turn's end, so it is compared without them.
const both = (steps: Step[], file: string | undefined, expected: string[]) => {
  assert.deepEqual(project("claude", steps, file).map(line), expected)
  assert.deepEqual(project("acp", steps, file).map(line), expected.filter((l) => l !== "--"))
}

test("the call is drawn as its note, its reply and the file, and never as a command", () => {
  both([{ you: "Fix it" }, { runs: "ls" }, { signs: { note: "First version", reply: "Two files." } }], "FILE",
    ["you: Fix it", "$ ls", "saved: First version", "Two files.", "[FILE]", "--"])
})

test("a wake with nothing new leaves the sign-off the last thing in the chat", () => {
  both([{ you: "Fix it" }, { signs: { note: "First" } }, { wake: "CI passed" }, { signs: {} }], "FILE",
    ["you: Fix it", "saved: First", "--", "wake: CI passed", "[FILE]", "--"])
})

test("a reply that left the file alone goes under it, however the worker gave it", () => {
  both([{ you: "Fix it" }, { signs: { note: "First" } }, { you: "Which region?" }, { signs: { reply: "Frankfurt." } }, { wake: "CI passed" }, { signs: {} }], "FILE",
    ["you: Fix it", "saved: First", "[FILE]", "--", "you: Which region?", "Frankfurt.", "--", "wake: CI passed", "--"])
  both([{ you: "Fix it" }, { signs: { note: "First" } }, { you: "Which region?" }, { says: "Frankfurt." }], "FILE",
    ["you: Fix it", "saved: First", "[FILE]", "--", "you: Which region?", "Frankfurt.", "--"])
})

test("a save after the human wrote brings it down under the reply, and there is still one", () => {
  both([{ you: "Fix it" }, { signs: { note: "First" } }, { you: "Accepted. The cost?" }, { signs: { note: "Step done", reply: "$41." } }], "FILE",
    ["you: Fix it", "saved: First", "--", "you: Accepted. The cost?", "saved: Step done", "$41.", "[FILE]", "--"])
})

const told = (steps: Step[]) => (["claude", "acp"] as const).map((backend) => project(backend, steps, "FILE").filter((m) => m.signOff).map((m) => m.text))

test("where the turn goes on past the command, the message it closes on is what the human was told", () => {
  const steps: Step[] = [{ you: "Fix it" }, { narrates: "Looking." }, { signs: { note: "First" }, uncut: "Two files were wrong." }]
  both(steps, "FILE", ["you: Fix it", "Looking.", "saved: First", "Two files were wrong.", "[FILE]", "--"])
  assert.deepEqual(told(steps), [["Two files were wrong.", "FILE"], ["Two files were wrong.", "FILE"]])
  // …unless the command said it, or the human had not written.
  assert.deepEqual(told([{ you: "Fix it" }, { signs: { note: "First", reply: "Two files." }, uncut: "Resting." }]), [["Two files.", "FILE"], ["Two files.", "FILE"]])
  assert.deepEqual(told([{ you: "Fix it" }, { signs: { note: "First" } }, { wake: "CI passed" }, { signs: { note: "Green" }, uncut: "CI is green." }]), [["FILE"], ["FILE"]])
})

test("a turn that had nothing to add says nothing, and leaves the sign-off the last thing in the chat", () => {
  both([{ you: "Fix it" }, { runs: "ls" }, { signs: { note: "First" }, uncut: "Nothing to add." }, { wake: "CI passed" }, { runs: "gh run view" }, { says: "Nothing to add." }], "FILE",
    ["you: Fix it", "$ ls", "saved: First", "--", "wake: CI passed", "$ gh run view", "[FILE]", "--"])
  // Somebody who asked and was told nothing else is told that.
  both([{ you: "Fix it" }, { signs: { note: "First" }, uncut: "Nothing to add." }, { you: "Anything else?" }, { says: "Nothing to add." }], "FILE",
    ["you: Fix it", "saved: First", "[FILE]", "--", "you: Anything else?", "Nothing to add.", "--"])
})

test("what the worker said on the way to the command is not what it told the human", () => {
  const steps: Step[] = [{ you: "Fix it" }, { narrates: "Checking the lockfile." }, { runs: "ls" }, { narrates: "Now the sign-off." }, { signs: { note: "First", reply: "Two files." } }]
  for (const backend of ["claude", "acp"] as const) assert.deepEqual(project(backend, steps, "FILE").filter((m) => m.signOff).map((m) => m.text), ["Two files.", "FILE"])
})

test("a command that ran something beside it keeps its row", () => {
  both([{ you: "Fix it" }, { signs: { note: "First" }, command: "git push && frizzctl signoff --input -" }], "FILE",
    ["you: Fix it", "$ git push && frizzctl signoff --input -", "saved: First", "[FILE]", "--"])
})

test("a thread that has written no file is an ordinary chat, and one it took over opens on the file it was handed", () => {
  both([{ you: "Which?" }, { signs: { reply: "Two." } }], undefined, ["you: Which?", "Two.", "--"])
  both([{ you: "Go on" }, { runs: "ls" }], "FILE", ["[FILE]", "you: Go on", "$ ls"])
})

test("what it said to the human and the file are kept in view, under ids that do not move", () => {
  const messages = project("claude", [{ you: "Fix it" }, { signs: { note: "First", reply: "Two files." } }], "FILE")
  assert.deepEqual(messages.filter((m) => m.signOff).map((m) => m.text), ["Two files.", "FILE"])
  assert.equal(new Set(messages.map((m) => m.sourceId)).size, messages.length)
})

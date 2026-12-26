// A TURN CAN END ON `frizzctl signoff`, WITH NO WORDS OF ITS OWN AFTER IT (tailer applyRecord / applyEvent). The
// record shapes are a real hook-stopped Claude turn's: the command's result, then two attachments, then nothing.
import { test } from "node:test"
import assert from "node:assert/strict"
import { signedOffOutput } from "@frizz/shared"
import { parseCodexLine } from "./backend/codex.ts"
import { applyEvent, applyRecord, computeTurn, newTailState } from "./tailer.ts"

const at = (s: number) => new Date(Date.UTC(2027, 0, 1, 0, 0, s)).toISOString()
const PARK = '```awaiting\nshells: ["bash_1"]\nstatus: working\nfor: 2h\n```'
const printed = (reply = "", fence = PARK) => signedOffOutput({ rev: 1, saved: true, note: "First version", reply, fence })

const user = (s: number, content: unknown) => ({ type: "user", uuid: `u${s}`, timestamp: at(s), message: { role: "user", content } })
const result = (s: number, id: string, text: string) => user(s, [{ type: "tool_result", tool_use_id: id, content: text }])
const call = (s: number, ...ids: string[]) => ({ type: "assistant", uuid: `a${s}`, timestamp: at(s), message: { role: "assistant", stop_reason: "tool_use", content: ids.map((id) => ({ type: "tool_use", id, name: "Bash", input: { command: "frizzctl signoff" } })) } })
const said = (s: number, text: string) => ({ type: "assistant", uuid: `a${s}`, timestamp: at(s), message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] } })
const fold = (...recs: object[]) => {
  const state = newTailState("t", "sid", "/dev/null")
  for (const rec of recs) applyRecord(state, rec as never)
  return { state, turn: computeTurn(state, Date.parse(at(3600))) }
}

test("a Claude turn stopped at the command rests on the message it printed", () => {
  const { state, turn } = fold(
    user(0, "Fix the importer"), call(1, "c1"), result(2, "c1", printed("Both files.")),
    { type: "attachment", timestamp: at(3), attachment: { type: "hook_stopped_continuation", message: "You rested here." } },
  )
  assert.equal(turn, "idle")
  assert.equal(state.lastFence?.kind, "awaiting")
  assert.equal(state.lastAssistantLine, "Both files.")
  assert.equal(state.lastAssistantAt, at(2))
  assert.equal(state.lastAssistantUuid, "a1", "the runtime names the turn by the worker's own record")
})

test("another tool's result from the same batch does not put the turn back to work", () => {
  assert.equal(fold(user(0, "go"), call(1, "c1", "c2"), result(2, "c1", printed()), result(3, "c2", "ok")).turn, "idle")
})

test("a session nothing stopped goes on to a closing line, and still rests on the command", () => {
  const { state, turn } = fold(user(0, "go"), call(1, "c1"), result(2, "c1", printed()), said(3, "Resting."))
  assert.equal(turn, "idle")
  assert.equal(state.lastFence?.kind, "awaiting")
  // …while one that signs off again in words of its own means those.
  assert.equal(fold(user(0, "go"), call(1, "c1"), result(2, "c1", printed()), said(3, "```done\nLanded.\n```")).state.lastFence?.kind, "done")
})

test("the next message opens a turn that owes a sign-off of its own", () => {
  const { state, turn } = fold(user(0, "go"), call(1, "c1"), result(2, "c1", printed()), user(3, "And now?"))
  assert.equal(turn, "in-flight")
  assert.equal(state.lastFence, undefined)
  const plain = fold(user(0, "go"), call(1, "c1"), result(2, "c1", printed()), user(3, "And now?"), said(4, "Nothing more."))
  assert.equal(plain.turn, "idle")
  assert.equal(plain.state.lastFence, undefined)
})

test("a call that printed something after the command still ends the turn", () => {
  const { state, turn } = fold(user(0, "go"), call(1, "c1"), result(2, "c1", `${printed()}\nThe file it saved.`))
  assert.deepEqual([turn, state.lastFence?.kind], ["idle", "awaiting"])
  const quoted = { type: "assistant", uuid: "a1", timestamp: at(1), message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "c1", name: "Bash", input: { command: "cat rollout.txt" } }] } }
  assert.equal(fold(user(0, "go"), quoted, result(2, "c1", `${printed()}\nmore of the transcript`)).turn, "in-flight", "one that only printed a transcript")
})

test("a refused command leaves the turn running", () => {
  assert.equal(fold(user(0, "go"), call(1, "c1"), result(2, "c1", "Nothing in the sign-off starts with \"x\".")).turn, "in-flight")
})

test("the fold knows whether the human typed in this turn", () => {
  const wake = "Your background shell finished.\n\n<!-- frizz-wake:w1 -->"
  assert.equal(fold(user(0, "Fix it")).state.humanInTurn, true)
  assert.equal(fold(user(0, "Fix it"), call(1, "c1"), result(2, "c1", printed()), user(3, wake)).state.humanInTurn, undefined)
  // Taken at a tool boundary, in a turn a wake opened: no user record carries it.
  const midTurn = { type: "attachment", timestamp: at(5), attachment: { type: "queued_command", prompt: "Use the other branch", commandMode: "prompt", source_uuid: "m1" } }
  assert.equal(fold(user(0, wake), call(1, "c0"), midTurn).state.humanInTurn, true)
  // Typed while the last turn ran, and delivered as the next one's opening message.
  const queued = { type: "queue-operation", operation: "enqueue", timestamp: at(1), content: "One more thing" }
  assert.equal(fold(user(0, wake), queued, call(2, "c1"), result(3, "c1", printed()), user(4, "One more thing")).state.humanInTurn, true)
})

test("the other backends rest on it too, cut short or not", () => {
  for (const end of [{ kind: "turn-end", at: at(4) }, { kind: "turn-end", at: at(4), finalText: "Resting.", successful: true }] as const) {
    const state = newTailState("t", "sid", "/dev/null")
    applyEvent(state, { kind: "user-message", at: at(0), text: "go", synthetic: false })
    applyEvent(state, { kind: "turn-start", at: at(0) })
    applyEvent(state, { kind: "tool-call", at: at(1), id: "c1", name: "shell", input: {} })
    applyEvent(state, { kind: "tool-result", at: at(2), id: "c1", text: `Exit code: 0\nOutput:\n${printed("Both files.")}` })
    applyEvent(state, end)
    assert.equal(state.turn, "idle")
    assert.equal(state.lastFence?.kind, "awaiting")
    assert.equal(state.lastAssistantLine, "Both files.")
    applyEvent(state, { kind: "user-message", at: at(5), text: "thanks", synthetic: false })
    applyEvent(state, { kind: "turn-end", at: at(6), finalText: "You're welcome." })
    assert.equal(state.lastFence, undefined)
  }
})

test("Codex hands the command's output back as JSON, and the turn rests on it all the same", () => {
  const state = newTailState("t", "sid", "/dev/null")
  const lines = [
    { type: "event_msg", payload: { type: "task_started", turn_id: "t1" } },
    { type: "response_item", payload: { type: "custom_tool_call", call_id: "c1", name: "exec", input: "text(await tools.exec_command({cmd:`frizzctl signoff <<'EOF'\n{}\nEOF`}))" } },
    { type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c1", output: [{ type: "input_text", text: "Script completed\nWall time 0.2 seconds\nOutput:\n" }, { type: "input_text", text: JSON.stringify({ exit_code: 0, output: `${printed()}\n` }) }] } },
    { type: "event_msg", payload: { type: "task_complete", turn_id: "t1", last_agent_message: "Both files." } },
  ]
  for (const [i, l] of lines.entries()) for (const ev of parseCodexLine(JSON.stringify({ timestamp: at(i), ...l }))) applyEvent(state, ev)
  assert.deepEqual([state.turn, state.lastFence?.kind], ["idle", "awaiting"])
})

test("a turn that had nothing to add and ran no command rests where the last one left the thread", () => {
  const start = () => {
    const state = newTailState("t", "sid", "/dev/null")
    applyEvent(state, { kind: "user-message", at: at(0), text: "go", synthetic: false })
    applyEvent(state, { kind: "tool-call", at: at(1), id: "c1", name: "shell", input: { command: "frizzctl signoff --input -" } })
    applyEvent(state, { kind: "tool-result", at: at(2), id: "c1", text: printed() })
    applyEvent(state, { kind: "turn-end", at: at(3), finalText: "Nothing to add." })
    return state
  }
  const next = (text: string, finalText: string, state = start()) => {
    applyEvent(state, { kind: "user-message", at: at(4), text, synthetic: false })
    applyEvent(state, { kind: "turn-end", at: at(5), finalText })
    return state.lastFence?.kind
  }
  const wake = "Your background shell finished.\n\n<!-- frizz-wake:w1 -->"
  assert.equal(start().lastFence?.kind, "awaiting")
  const quiet = start()
  assert.deepEqual([next(wake, "Nothing to add.", quiet), quiet.restedQuietly], ["awaiting", true])
  assert.deepEqual([next(wake, "CI went red.", quiet), quiet.restedQuietly], [undefined, undefined])
  assert.equal(next(wake, "CI went red."), undefined, "one that had something to say is the human's to read")
  assert.equal(next("Which region?", "Frankfurt."), undefined)
})

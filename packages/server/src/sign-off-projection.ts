// WHERE A THREAD'S SIGN-OFF STANDS IN ITS CHAT (plans/sign-off-file.md), on a thread that keeps one in a file
// (shared sign-off-file.ts). The transcript holds the calls that wrote it; this turns those calls into what a
// reader sees, once, over the whole projection, so every page and every push says the same:
//
//   · a call that saved is one row, the worker's own line for what changed, which opens to that version's diff;
//   · what it said to the human is an ordinary message of the worker's, marked as said to them;
//   · the call itself, a shell command holding JSON, is drawn nowhere;
//   · and THE CURRENT FILE is one message, wherever its newest save rested. There is only ever one, under one
//     stable id, so an open card in it is the same card after the file has moved.
//
// WHERE IT STANDS. At the rest of the turn that last saved it. A later turn that ended on the command without
// saving, a wake with nothing new, carries it down to its own rest, so it stays the last thing in the chat. Once
// the human has written it stays put: a reply that left the file alone goes under it, and the reader sees their
// question answered below what was already true.
import { readSignedOff, runsSignOff, saysNothingToAdd, withoutHeredocBodies, type SignedOff, type TranscriptMessage, type TranscriptPart, type TranscriptToolCall } from "@frizz/shared"
import { humanCameIn } from "./sign-offs.ts"

/** The file as it stands, from the store (storage signOffVersion). */
export interface CurrentSignOff {
  rev: number
  text: string
  at: string
}

/** One per thread, so the message is named the same in every projection of it. */
export const SIGN_OFF_MESSAGE_ID = "sign-off-file"

// What each call printed, read off its whole result before the fold cuts that to an excerpt. On the call object, which
// a retained fold keeps for as long as its message, and never on the wire: nothing past this file reads it.
const signedOffCalls = new WeakMap<TranscriptToolCall, SignedOff>()

/** A shell call's result arrived. True when it signed the turn off. */
export function noteSignedOff(call: TranscriptToolCall, result: string | null | undefined): boolean {
  const signed = result ? readSignedOff(result, runsSignOff(call.command ?? call.detail ?? "")) : undefined
  if (!signed) return false
  signedOffCalls.set(call, signed)
  return true
}

// The command alone, however its input reaches it. One that ran anything beside it keeps its row: the reader
// would otherwise never see the rest of it.
const ONLY_SIGNS_OFF = /^frizzctl[ \t]+signoff(?:[ \t]+[^;&|\n]*)?$/
const onlySignsOff = (call: TranscriptToolCall) => ONLY_SIGNS_OFF.test(withoutHeredocBodies(call.command ?? call.detail ?? "").trim())

/** The message cut after its last sign-off call. One harness keeps a message per turn (Codex), so what the worker wrote
 *  after the command, its closing message, is the tail of the message the command is in. */
function cutAtCall(m: TranscriptMessage): [TranscriptMessage, TranscriptMessage?] {
  const call = m.parts.findLastIndex((part) => part.kind === "tools" && part.tools.some((tool) => signedOffCalls.has(tool)))
  const after = m.parts.slice(call + 1)
  if (call < 0 || !after.some((part) => part.kind === "text")) return [m]
  const half = (parts: TranscriptPart[]) => ({
    text: parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n\n"),
    tools: parts.flatMap((part) => (part.kind === "tools" ? part.tools : [])),
    parts,
  })
  return [{ ...m, ...half(m.parts.slice(0, call + 1)) }, { ...m, ...half(after), sourceId: `${m.sourceId}#closing` }]
}

/** The message without its sign-off calls, or undefined when it held nothing else. */
function withoutCalls(m: TranscriptMessage): TranscriptMessage | undefined {
  const kept = (call: TranscriptToolCall) => !(signedOffCalls.has(call) && onlySignsOff(call))
  const tools = m.tools.filter(kept)
  if (tools.length === m.tools.length) return m
  if (tools.length === 0 && !m.text.trim()) return undefined
  const parts = m.parts.flatMap((part): TranscriptPart[] => {
    if (part.kind !== "tools") return [part]
    const left = part.tools.filter(kept)
    return left.length > 0 ? [{ ...part, tools: left }] : []
  })
  return { ...m, tools, parts }
}

// What a worker writes in a turn it ends on the command is its own talk ("Updating the sign-off"): the command
// carries what it says to the human. Where Frizz cannot stop the turn there, its closing message does (closingAt).
const unsaid = (m: TranscriptMessage): TranscriptMessage => {
  if (!m.signOff) return m
  const { signOff: _, ...talk } = m
  return talk
}

const said = (sourceId: string, text: string, at: string | undefined): TranscriptMessage =>
  ({ sourceId, role: "assistant", text, tools: [], parts: [{ kind: "text", text }], signOff: true, ...(at ? { at } : {}) })

// Prose of the worker's, as against a row the projection made.
const speaks = (m: TranscriptMessage) => m.role === "assistant" && !m.kind && !m.boundary && m.text.trim() !== ""

export function projectSignOffFile(messages: readonly TranscriptMessage[], current: CurrentSignOff | undefined): TranscriptMessage[] {
  const out: TranscriptMessage[] = []
  let home = -1 // where in `out` the file goes: just before the rest that closed the turn it stands at
  let humanSince = false
  let turn: "open" | "signed" | "saved" = "open"
  let began = 0 // where in `out` this turn started
  const replies = new Set<TranscriptMessage>()
  let signedAt = 0 // where in `out` this turn's last command left it
  let humanCalled = false // the human wrote in this turn
  const closeTurn = () => {
    // A HARNESS FRIZZ CANNOT STOP goes on to one more message, so there that message is what the worker says to the
    // human (workerPromptSignOff.ts), unless its command said it. "Nothing to add." is drawn nowhere, except to
    // somebody who asked and was told nothing else.
    const last = out.findLastIndex((m, i) => i >= began && speaks(m))
    const closing = last >= (turn === "open" ? began : signedAt) ? out[last] : undefined
    if (closing && saysNothingToAdd(closing.text) && !(turn === "open" && humanCalled)) {
      if (closing.tools.length > 0) out[last] = unsaid({ ...closing, text: "", parts: closing.parts.filter((p) => p.kind !== "text") })
      else out.splice(last, 1)
      if (turn === "open") turn = "signed"
    } else if (closing && turn !== "open" && humanCalled && !out.some((m, i) => i >= began && replies.has(m))) {
      out[last] = { ...closing, signOff: true }
      replies.add(out[last])
    }
    if (turn !== "open") for (let i = began; i < out.length; i++) if (!replies.has(out[i])) out[i] = unsaid(out[i])
    if (turn === "saved" || (turn === "signed" && home >= 0 && !humanSince)) {
      home = out.length
      humanSince = false
    }
    turn = "open"
    began = out.length
    humanCalled = false
  }
  for (const m of messages) {
    if (m.boundary === "rest" || (m.role === "user" && !m.kind)) closeTurn()
    if (humanCameIn(m)) humanSince = humanCalled = true
    const calls = m.tools.filter((call) => signedOffCalls.has(call))
    if (calls.length === 0) {
      out.push(m)
      continue
    }
    const [upToCall, closing] = cutAtCall(m)
    const rest = withoutCalls(upToCall)
    if (rest) out.push(rest)
    calls.forEach((call, i) => {
      const signed = signedOffCalls.get(call)!
      const id = `${m.sourceId}#signoff${i ? `-${i}` : ""}`
      if (signed.saved) {
        out.push({ sourceId: `${id}-save`, role: "assistant", kind: "event", text: signed.note ?? "", signOffSave: signed.rev, tools: [], parts: [], ...(m.at ? { at: m.at } : {}) })
      }
      if (signed.reply) {
        const reply = said(id, signed.reply, m.at)
        replies.add(reply)
        out.push(reply)
      }
      turn = signed.saved || turn === "saved" ? "saved" : "signed"
    })
    signedAt = out.length
    if (closing) out.push(closing)
  }
  closeTurn()
  if (!current?.text.trim()) return out
  // A file no turn here has saved came from the thread this one took over, and was true before any of it.
  out.splice(home < 0 ? 0 : home, 0, { ...said(SIGN_OFF_MESSAGE_ID, current.text.trim(), current.at), signOffFile: current.rev })
  return out
}

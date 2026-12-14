// WHICH ```done / ```awaiting FENCE A MESSAGE SIGNALS WITH — one rule, read by the server's fold (tailer
// parseSignalFence: does the thread park, finish, owe steps?) and the web's renderer (fenceBlocks: does the
// message draw a card?).
//
// They were two implementations until 2026-11-11, and they disagreed: the server took the last fence only
// when it closed the message, and the web drew the last fence wherever it sat. So a fence followed by prose,
// or by a ```question reference, or cut short by a code block inside it, drew a live card — tickable steps,
// a Mark as done — for a rest the server read as BARE: no steps on the to-do list, the thread queued as a
// bare rest, and the worker told "You rested without a fence" while the human looked at its fence (17 real
// rests on this Mac, one that day: a 12-step handoff whose email-to-paste code block closed the fence
// early). And the server read a fence the web knew to be QUOTED inside another code block.
//
// THE RULE
//
//   · A signal fence opens on a line that is a run of three or more backticks and the bare word `done` or
//     `awaiting`, and closes on a line that is a run at least as long and nothing else (CommonMark's rule,
//     so a fence whose steps carry code blocks opens with four).
//   · One sitting inside another code block is being QUOTED (a worker showing the human what a fence looks
//     like), and is not a fence at all (code-fences.ts insideFence).
//   · Only the LAST one signals, and only when it closes the message: nothing may follow it but whitespace
//     and ```question fences. Prose after a fence means it was explanatory, not a sign-off.
//
// WHY ```question FENCES MAY FOLLOW IT. The contract asks for questions above the signal fence, and a
// worker that puts its standing questions' `id:` references under it instead still plainly signed off:
// those were 11 of the 17 disagreements above, ten rests of one thread. Reading that rest as bare told the
// worker it had not fenced, which it had, and changed nothing about the questions, which register from
// wherever they are written.
//
// A CLOSING LINE WITH TEXT GLUED ON IS NOT A CLOSER, AND A FENCE HOLDING ONE IS NOT A FENCE (2026-12-14).
// Gemini 4 Neon ends a quiet park with a stray token stuck to its closing backticks (```Bleach, ```Ble,
// ```吐): 31 of 1,453 finished turns across its threads on the maintainer's Mac, none on Claude or Codex.
// Under CommonMark that line closes nothing, so the human sees the fence as a raw code block. Two things
// went wrong on the server. With nothing after it, the rest read as bare and the worker was told "You
// rested without a fence". When a later bare ``` line closed it, the fence swallowed the token and the
// prose after it, parsed with no hints, and the worker was told its park "names nothing to wait on". Both
// were false, and the worker spent its next turns guessing at the cause. So a fence whose body holds a
// line that opens like its own closer, a run at least as long at the start of the line, with text after
// it, is broken rather than read: the server and the web both treat it as the code block it renders as,
// and `unclosedSignalFence` names that line for the sign-off reminder (scheduler SOURCE 9). The same rule
// catches a three-backtick fence holding a ```bash block at the start of a line, which CommonMark also
// closes early; the reminder's fix covers both.

import { insideFence } from "./code-fences.ts"
import { questionFenceBlocks } from "./question-fence.ts"

// The body and its newline are one LAZY optional group, so a fence with nothing in it closes on the very next
// line. Required, it made an empty fence skip its own closer and run on to a later code block's, taking the
// prose between (Pullfrog, on colinhacks/frizz#216).
const SIGNAL_FENCE = /^(`{3,})(done|awaiting)[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??\1`*[ \t]*$/gm

export interface SignalFenceBlock {
  kind: "done" | "awaiting"
  /** The text between the opening and closing lines. */
  raw: string
  /** Offset of the opening line's first character. */
  start: number
  /** Offset just past the closing line (its newline not included). */
  end: number
}

/** Every signal fence a message writes, in order, leaving out one quoted inside another code block and
 *  one broken by a glued closing line. */
export function signalFenceBlocks(text: string): SignalFenceBlock[] {
  const quoted = insideFence(text)
  const out: SignalFenceBlock[] = []
  const re = new RegExp(SIGNAL_FENCE.source, SIGNAL_FENCE.flags)
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (quoted(m.index) || gluedCloser((m[3] ?? "").split("\n"), m[1].length) !== undefined) {
      re.lastIndex = m.index + 1
      continue
    }
    out.push({ kind: m[2] as "done" | "awaiting", raw: m[3] ?? "", start: m.index, end: m.index + m[0].length })
  }
  return out
}

/** The first of `lines` that starts like the closer of a fence opened with `ticks` backticks, a run at
 *  least that long at the very start of the line, but carries text after the run (```Bleach). */
function gluedCloser(lines: readonly string[], ticks: number): string | undefined {
  for (const line of lines) {
    const m = /^(`{3,})(.*)$/.exec(line.replace(/\r$/, ""))
    if (m && m[1].length >= ticks && m[2].trim() !== "") return m[0]
  }
  return undefined
}

/** A signal fence a message opened and never closed. */
export interface UnclosedSignalFence {
  kind: "done" | "awaiting"
  /** The line that stood where the closer belongs, text glued after its backticks. Absent when nothing
   *  that looks like a closer follows the opener at all. */
  line?: string
}

const SIGNAL_OPENER = /^(`{3,})(done|awaiting)[ \t]*$/

/** The message's last signal fence opener, when the fence it opens never closes: the first line after it
 *  shaped like its closer carries text (```Bleach), or there is no such line. Undefined when that opener's
 *  fence does close, so a fence followed by prose is `signalFenceBlocks`'s stray fence, not this. */
export function unclosedSignalFence(text: string): UnclosedSignalFence | undefined {
  const quoted = insideFence(text)
  const lines = text.split("\n")
  let opener: { at: number; kind: "done" | "awaiting"; ticks: number } | undefined
  for (let i = 0, offset = 0; i < lines.length; offset += lines[i].length + 1, i++) {
    const m = SIGNAL_OPENER.exec(lines[i].replace(/\r$/, ""))
    if (m && !quoted(offset)) opener = { at: i, kind: m[2] as "done" | "awaiting", ticks: m[1].length }
  }
  if (!opener) return undefined
  for (const line of lines.slice(opener.at + 1)) {
    const m = /^(`{3,})(.*)$/.exec(line.replace(/\r$/, ""))
    if (!m || m[1].length < opener.ticks) continue
    if (m[2].trim() === "") return undefined
    return { kind: opener.kind, line: m[0].length > 80 ? `${m[0].slice(0, 79)}…` : m[0] }
  }
  return { kind: opener.kind }
}

/** Does nothing follow `end` but whitespace and ```question fences? */
function closesMessage(text: string, end: number): boolean {
  const rest = text.slice(end)
  if (!rest.trim()) return true
  let left = rest
  for (const block of questionFenceBlocks(rest).reverse()) left = left.slice(0, block.start) + left.slice(block.end)
  return !left.trim()
}

/** The fence the message signals with: its last signal fence, when that closes the message. */
export function signalFenceOf(text: string): SignalFenceBlock | undefined {
  const last = signalFenceBlocks(text).at(-1)
  return last && closesMessage(text, last.end) ? last : undefined
}

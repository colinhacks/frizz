// WHAT `frizzctl signoff` PRINTS, and every reader of a rest reads (plans/sign-off-file.md, sign-off-file.ts). A turn
// that ends on a tool call has no closing message, and every reader of a rest (the tailer's fold, the transcript's
// projection, the scheduler's park check) reads a closing message. So the command prints one, between two marker
// lines, and those readers take a tool result that ends on them as the message the turn rested on. It lives in the
// transcript like any other message, so it outlasts a restart and is copied by a fork.
//
// A file of its own that imports nothing, because the agent host reads it too (claude-worker-hooks.ts), and that
// daemon keeps its whole bundle in memory for as long as it lives (scripts/build-package.test.mjs).

const OPEN = "<!-- frizz:signed-off "
const CLOSE = "<!-- frizz:signed-off end -->"
/** On every result that signed a turn off: what a reader scanning raw transcript bytes looks for first. */
export const SIGNED_OFF_MARK = "frizz:signed-off end"

export interface SignedOff {
  /** The version the file stands at after this call; 0 when the thread has none. */
  rev: number
  /** Did this call change the file? */
  saved: boolean
  /** The worker's own line for what changed, on a call that saved. */
  note?: string
  /** What it said to the human, or "". */
  reply: string
  /** The ```awaiting or ```done fence saying where the thread stands, or "" for a turn another thread's message
   *  started that left nothing for the human: it rests like any prose reply to that thread. */
  fence: string
}

/** The message the turn rested on: what it said, then where the thread stands. */
export const signedOffMessage = (s: Pick<SignedOff, "reply" | "fence">): string => [s.reply, s.fence].filter(Boolean).join("\n\n") || "Nothing new."

/** What a worker closes on when the sign-off already says everything, on a harness Frizz cannot stop at the call. Such
 *  a turn always costs one more message, so that message is what it says to the human, and this is it saying nothing:
 *  drawn nowhere, and on a turn that ran no command, a rest that leaves the thread where it was. */
export const NOTHING_TO_ADD = "Nothing to add."
export const saysNothingToAdd = (text: string): boolean => /^[\s*_`]*nothing to add[\s.*_`]*$/i.test(text)

/** `next` is what the worker does once it has read this. Claude Code never gets to: its turn has ended. */
export function signedOffOutput(s: SignedOff, next = "You are resting. Write nothing more."): string {
  // A `-->` in the note would close the comment early, and a `<` spelled out keeps it from reading as one.
  const head = JSON.stringify({ rev: s.rev, saved: s.saved, ...(s.note ? { note: s.note } : {}) }).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e")
  return `${next}\n${OPEN}${head} -->\n${signedOffMessage(s)}\n${CLOSE}`
}

/** What a shell call printed, read as a sign-off, or undefined. `ranIt` says the call is known to run the command
 *  (shared sign-off.ts runsSignOff), and then the last one it printed counts, whatever the same call printed after it.
 *  Without that it has to END on the closing marker, which is what tells the command from a worker printing a
 *  transcript that holds one. */
export function readSignedOff(output: string, ranIt = false): SignedOff | undefined {
  if (!output.includes(SIGNED_OFF_MARK)) return undefined
  const text = ranIt ? throughItsEnd(output) ?? throughItsEnd(inJson(output)) : output.trimEnd()
  if (!text?.endsWith(CLOSE)) return undefined
  const from = text.lastIndexOf(OPEN + "{")
  if (from < 0 || (from > 0 && text[from - 1] !== "\n")) return undefined
  const headEnd = text.indexOf(" -->\n", from)
  if (headEnd < 0) return undefined
  try {
    const head = JSON.parse(text.slice(from + OPEN.length, headEnd)) as { rev?: unknown; saved?: unknown; note?: unknown }
    if (typeof head.rev !== "number") return undefined
    const body = text.slice(headEnd + 5, text.length - CLOSE.length).trim()
    const cut = Math.max(body.lastIndexOf("```awaiting\n"), body.lastIndexOf("```done\n"))
    const signed = { rev: head.rev, saved: head.saved === true, ...(typeof head.note === "string" && head.note ? { note: head.note } : {}) }
    if (cut < 0) return body === signedOffMessage({ reply: "", fence: "" }) ? { ...signed, reply: "", fence: "" } : undefined
    return { ...signed, reply: body.slice(0, cut).trim(), fence: body.slice(cut) }
  } catch {
    return undefined
  }
}

function throughItsEnd(text: string): string | undefined {
  const end = text.lastIndexOf(`\n${CLOSE}`)
  return end < 0 ? undefined : text.slice(0, end + 1 + CLOSE.length)
}

/** Codex runs a shell call from a script, and a script that hands back the whole result prints it as JSON:
 *  `{"exit_code":0,"output":"…"}`, glued to whatever else it printed. */
function inJson(output: string): string {
  const key = '"output":'
  const from = output.lastIndexOf(`${key}"`, output.lastIndexOf(SIGNED_OFF_MARK)) + key.length
  if (from < key.length) return ""
  let end = from + 1
  while (end < output.length && output[end] !== '"') end += output[end] === "\\" ? 2 : 1
  try {
    return JSON.parse(output.slice(from, end + 1)) as string
  } catch {
    return ""
  }
}

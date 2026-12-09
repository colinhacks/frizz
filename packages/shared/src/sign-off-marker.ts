// THE SIGN-OFF MARKER — a worker's own word that a message is for the human (2026-12-09).
//
// A worker opens every message it writes for the human with this line (the worker contract, § End-of-turn
// signals), and Frizz keeps those messages in view and folds the rest of the work behind a hairline (web
// lib/stretchFolds). Until then Frizz guessed which messages those were from their fences (server
// sign-offs.ts), and a guess cannot tell a sign-off from a worker woken with nothing new that writes a line
// anyway: on colinhacks/frizz#257's review a review wake drew the merge question a second time under a
// bare reference, and the merge wake added "I already recorded this merge; nothing new to report." as one
// more sign-off (maintainer: "i'm still seeing a lot of repeated questions...when a thread prints one then
// gets bumps/awokedn a bunch of times"; his proposal: "mark a signoff message as a 'Signoff' with a secret
// marker (html comment)").
//
// PRODUCER AND STRIPPER LIVE TOGETHER, as the wake token's do: the marker is machine plumbing, and the chat
// renders an HTML comment as literal text, so the server strips it from every message it projects and from
// the tailer's reading of the newest one (the board's preview, the fence readers).
//
// Only ON A LINE OF ITS OWN, and never inside a fenced code block: a worker explaining the marker quotes it
// mid-sentence or in a code sample, and neither marks the message nor loses its words.

import { insideFence } from "./code-fences.ts"

export const SIGN_OFF_MARKER = "<!-- frizz:sign-off -->"

const MARKER_LINE = /^[ \t]*<!--[ \t]*frizz:sign-off[ \t]*-->[ \t]*\r?$/

/** The [start, end) offsets of each marker line, its newline included, outside every code fence. */
function markerLines(text: string): [number, number][] {
  if (!text.includes("frizz:sign-off")) return []
  const out: [number, number][] = []
  let fenced: ((index: number) => boolean) | undefined
  for (let start = 0; start <= text.length;) {
    const nl = text.indexOf("\n", start)
    const end = nl === -1 ? text.length : nl
    if (MARKER_LINE.test(text.slice(start, end))) {
      fenced ??= insideFence(text)
      if (!fenced(start)) out.push([start, nl === -1 ? end : end + 1])
    }
    if (nl === -1) break
    start = nl + 1
  }
  return out
}

/** Does this message carry the marker on a line of its own? */
export function carriesSignOffMarker(text: string): boolean {
  return markerLines(text).length > 0
}

/** The message as the human reads it: every marker line gone, and the blank lines it leaves at either end.
 *  The same string back when there is no marker. */
export function stripSignOffMarker(text: string): string {
  const lines = markerLines(text)
  if (lines.length === 0) return text
  let out = ""
  let from = 0
  for (const [start, end] of lines) {
    out += text.slice(from, start)
    from = end
  }
  return (out + text.slice(from)).replace(/^\s*\n/, "").replace(/\n\s*$/, "")
}

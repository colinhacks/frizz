// THE SIGN-OFF FILE — `SIGNOFF.md` in the thread's own folder, kept true by its worker, drawn by Frizz in the chat
// (plans/sign-off-file.md). Only on a thread dispatched while the "One living sign-off" experiment was on.
//
// A worker writes it in plain Markdown, and there is no grammar of its own: a ```question block is a card, a
// `- [ ]` item is a step for the human, and everything else is prose. It writes it with one command,
// `frizzctl signoff`, which carries what changed, what it says to the human, and where the thread stands, and
// which ends the turn.
//
// This module holds what both sides of that must agree on: how an edit names the text it replaces, and how the file
// reads into the parts Frizz draws. What the command prints is signed-off.ts.

import { z } from "zod"
import { questionFenceBlocks } from "./question-fence.ts"

export const SIGN_OFF_FILE = "SIGNOFF.md"
/** A sign-off is what is true now, not a report: past this it is a document, and belongs in one it links. */
export const SIGN_OFF_MAX_CHARS = 40_000
export const SIGN_OFF_REPLY_MAX_CHARS = 8_000
export const SIGN_OFF_NOTE_MAX_CHARS = 160

// ── What a worker sends ──────────────────────────────────────────────────────────────────────────────────

/** `at` names the text an edit replaces by how it starts, and `to` by how it ends when it runs past that line, so
 *  nothing being replaced is written out again. Without `at` the text is added at the end. */
export const SignOffEdit = z.object({ at: z.string().optional(), to: z.string().optional(), text: z.string() }).strict()
export type SignOffEdit = z.infer<typeof SignOffEdit>

const Names = z.array(z.string().trim().min(1)).optional()
/** The running work a rest waits on, by the keys the ```awaiting fence names them with. */
export const SignOffWaiting = z.object({
  status: z.enum(["working", "watching"]),
  for: z.string().trim().min(1),
  shells: Names, agents: Names, timers: Names, prs: Names, issues: Names, runs: Names, monitors: Names, threads: Names, boards: Names,
}).strict()
export type SignOffWaiting = z.infer<typeof SignOffWaiting>
export const SIGN_OFF_WAITING_KEYS = ["shells", "agents", "timers", "prs", "issues", "runs", "monitors", "threads", "boards"] as const
export type SignOffWaitNames = Pick<SignOffWaiting, (typeof SIGN_OFF_WAITING_KEYS)[number]>

export const SaveSignOffInput = z.object({
  slug: z.string().min(1),
  edits: z.array(SignOffEdit).optional(),
  note: z.string().optional(),
  reply: z.string().optional(),
  waiting: SignOffWaiting.optional(),
  done: z.boolean().optional(),
}).strict()
export type SaveSignOffInput = z.infer<typeof SaveSignOffInput>
/** `output` is what the command prints: the closing message, between its marker lines (signedOffOutput). */
export const SaveSignOffResult = z.object({ output: z.string() }).strict()
export type SaveSignOffResult = z.infer<typeof SaveSignOffResult>

/** One saved version, as the row in the opened chat shows it: the text before it and after. */
export const SignOffVersionInput = z.object({ slug: z.string().min(1), rev: z.number().int().positive() }).strict()
export type SignOffVersionInput = z.infer<typeof SignOffVersionInput>
export const SignOffVersionResult = z.object({ before: z.string(), after: z.string() }).strict()
export type SignOffVersionResult = z.infer<typeof SignOffVersionResult>

/** The file after `edits`, or why one of them does not fit. All or nothing: a miss changes nothing. */
export function applySignOffEdits(file: string, edits: readonly SignOffEdit[]): { text: string } | { error: string } {
  let text = file
  const now = () => (file.trim() ? ` Nothing was changed. The file reads:\n\n${file}` : " Nothing was changed. The file is empty: leave `at` out to write it.")
  for (const edit of edits) {
    const at = edit.at?.trim()
    if (!at) {
      if (edit.text.trim()) text = `${text.trimEnd()}\n\n${edit.text.trim()}\n`
      continue
    }
    const from = text.indexOf(at)
    if (from < 0) return { error: `Nothing in the sign-off starts with ${JSON.stringify(at)}.${now()}` }
    if (text.indexOf(at, from + 1) >= 0) return { error: `More than one place starts with ${JSON.stringify(at)}. Give more of it.${now()}` }
    const to = edit.to?.trim()
    let end: number
    if (to) {
      // Past the start it was given: a question block opens and closes on the same three backticks, so backticks alone
      // name the line they close, never the one another block opens on.
      const past = /^(`{3,}|~{3,})$/.test(to) ? closingLine(text, to, from + at.length) : text.indexOf(to, from + at.length)
      const hit = past < 0 && at.endsWith(to) ? from + at.length - to.length : past
      if (hit < 0) return { error: `Nothing after ${JSON.stringify(at)} ends with ${JSON.stringify(to)}.${now()}` }
      end = hit + to.length
    } else {
      const newline = text.indexOf("\n", from)
      end = newline < 0 ? text.length : newline
    }
    const next = replaceIn(text, from, end, edit.text)
    const cut = cutQuestion(text, from, end)
    if (cut && !questionIds(next).includes(cut)) return { error: `That would leave half of the question \`${cut}\` behind. End the edit on the last line of its block, or before the block starts.${now()}` }
    text = next
  }
  return { text: tidySignOff(text) }
}

const closingLine = (text: string, fence: string, from: number): number => {
  const line = new RegExp(`\\n[ \\t]*${fence}[ \\t]*(?=\\r?\\n|$)`, "g")
  line.lastIndex = from
  const hit = line.exec(text)
  return hit ? hit.index + hit[0].indexOf(fence) : -1
}

const questionIds = (text: string) => questionFenceBlocks(text).flatMap(({ read }) => (read.form === "invalid" ? [] : [read.id.toLowerCase()]))

/** The question an edit takes one end of and leaves the other, when there is one. */
function cutQuestion(text: string, from: number, end: number): string | undefined {
  for (const block of questionFenceBlocks(text)) {
    const last = block.start + text.slice(block.start, block.end).trimEnd().length
    if (block.read.form === "invalid" || end <= block.start || from >= last) continue
    if (from <= block.start !== end >= last) return block.read.id.toLowerCase()
  }
  return undefined
}

/** `text` with `put` in place of `from`..`end`. The blank lines `put` starts or ends with stand, once, because they are
 *  how a worker sets its words apart from what is around them. Taking a passage out takes its line and the blank line it
 *  stood between, so nothing is left behind and a list stays one list. */
export function replaceIn(text: string, from: number, end: number, put: string): string {
  const before = text.slice(0, from)
  let after = text.slice(end)
  const words = put.trim()
  if (words) {
    const newlines = (run: RegExpExecArray | null) => (run?.[0].split("\n").length ?? 1) - 1
    const gap = (wanted: number, there: number) => "\n".repeat(Math.max(0, Math.min(wanted, 2 - there)))
    const above = before && gap(newlines(/^\s*/.exec(put)), newlines(/\n*$/.exec(before)))
    const below = after && gap(newlines(/\s*$/.exec(put)), newlines(/^\n*/.exec(after)))
    return before + above + words + below + after
  }
  if (before && !before.endsWith("\n")) return before + after
  if (after.startsWith("\n")) after = after.slice(1)
  return before + (!before || before.endsWith("\n\n") ? after.replace(/^\n+/, "") : after)
}

/** As it is stored: one newline at its end, or nothing at all. */
export const tidySignOff = (text: string): string => (text.trim() ? `${text.replace(/^\s*\n/, "").trimEnd()}\n` : "")

// ── How the file reads ───────────────────────────────────────────────────────────────────────────────────

export type SignOffPart =
  | { kind: "prose"; md: string }
  | { kind: "question"; id: string }
  | ({ kind: "step" } & SignOffStep)

/** A `- [ ]` item: something only the human can do. `body` is what is written under its first paragraph. */
export interface SignOffStep {
  text: string
  body?: string
  done: boolean
}

const STEP = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+\[( |x|X)\]\s+(.*)$/
const FENCE = /^\s*(`{3,}|~{3,})/

/** The file as the parts Frizz reads, in the order they stand. */
export function readSignOff(text: string): SignOffPart[] {
  const parts: SignOffPart[] = []
  let from = 0
  for (const block of questionFenceBlocks(text)) {
    readProse(text.slice(from, block.start), parts)
    if (block.read.form !== "invalid") parts.push({ kind: "question", id: block.read.id.toLowerCase() })
    from = block.end
  }
  readProse(text.slice(from), parts)
  return parts
}

/** Markdown with no question in it, as its prose and its steps in order: what a page draws between two cards. */
export function readSignOffSteps(text: string): Exclude<SignOffPart, { kind: "question" }>[] {
  const parts: SignOffPart[] = []
  readProse(text, parts)
  return parts.filter((part) => part.kind !== "question")
}

function readProse(text: string, parts: SignOffPart[]): void {
  const lines = text.split("\n")
  let held: string[] = []
  const flush = () => {
    const md = held.join("\n").replace(/^\s*\n/, "").trimEnd()
    if (md) parts.push({ kind: "prose", md })
    held = []
  }
  // Inside a code block nothing is a step, wherever the block stands.
  let fence: string | undefined
  const inFence = (line: string): boolean => {
    const mark = FENCE.exec(line)?.[1]
    if (fence === undefined) {
      if (mark) fence = mark
      return mark !== undefined
    }
    if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = undefined
    return true
  }
  for (let i = 0; i < lines.length; i++) {
    const step = inFence(lines[i]!) ? null : STEP.exec(lines[i]!)
    if (!step) {
      held.push(lines[i]!)
      continue
    }
    flush()
    // What belongs to the item is indented past its marker: the rest of its first paragraph, then its body.
    const indent = step[1]!.length
    const title = [step[3]!]
    const body: string[] = []
    let blank = false
    for (; i + 1 < lines.length; i++) {
      const next = lines[i + 1]!
      if (next.trim() === "") blank = true
      else if (/^\s*/.exec(next)![0].length <= indent || (fence === undefined && STEP.test(next))) break
      else if (inFence(next)) blank = true
      ;(blank ? body : title).push(next)
    }
    const pad = Math.min(...body.filter((line) => line.trim()).map((line) => /^\s*/.exec(line)![0].length))
    const under = body.map((line) => line.slice(Math.min(pad, /^\s*/.exec(line)![0].length))).join("\n").trim()
    parts.push({ kind: "step", text: title.join(" ").replace(/\s+/g, " ").trim(), ...(under ? { body: under } : {}), done: step[2] !== " " })
  }
  flush()
}

/** The steps in the file, ticked and not, in order. */
export const signOffSteps = (text: string): SignOffStep[] =>
  readSignOff(text).flatMap(({ kind, ...step }) => (kind === "step" ? [step as SignOffStep] : []))

/** What the file says, without what it asks: no question, and no step. A fork starts from this, because its
 *  original's questions and steps are still its original's. */
export const signOffProse = (text: string): string =>
  tidySignOff(readSignOff(text).flatMap((part) => (part.kind === "prose" ? [part.md] : [])).join("\n\n"))

const plainWords = (line: string) => line.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|\*|`|~~)/g, "").trim()

/** The first line of the sign-off that says something, with its emphasis and links: what a row in a list says about
 *  the thread. */
export function signOffFirstLine(text: string): string {
  for (const part of readSignOff(text)) {
    if (part.kind !== "prose") continue
    for (const line of part.md.split("\n")) {
      const said = line.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?(?:\[![A-Z]+\]\s*)?)/, "").trim()
      if (plainWords(said) && !/^(?:-{3,}|`{3,}.*|~{3,}.*|\|.*)$/.test(said)) return said
    }
  }
  return ""
}

/** The same line as plain words, for a card's heading. */
export const signOffHeadline = (text: string): string => plainWords(signOffFirstLine(text))

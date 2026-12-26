// A SAVE OF `SIGNOFF.md` (`frizzctl signoff`, plans/sign-off-file.md): the file on disk, and what the text it now
// holds means for the thread's open questions, the human's steps, and where the thread rests. Read once and judged
// whole before anything is written, so a refused save changes nothing. The router owns the call and the writes
// (saveSignOff); this module decides.
//
// THE FILE IS THE LIST. A question is open while its block stands in the file, and a step is owed while its
// `- [ ]` does, so taking one out is how a worker takes it back and nothing has to name it twice. The rows behind
// them (thread_question, thread_human_steps) are the ones every other surface already reads.
import { closeSync, constants, openSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  assembleQuestionFences, questionFenceBlocks, questionHandles, replaceIn, SIGN_OFF_FILE, SIGN_OFF_WAITING_KEYS, signOffHeadline, tidySignOff,
  type AskedQuestion, type QuestionAnswer, type SignOffStep, type SignOffWaiting,
} from "@frizz/shared"
import { detached } from "./detached-string.ts"
import { scratchDirPath } from "./dispatch.ts"
import { HUMAN_STEPS_MAX, humanStepId, type HumanStep } from "./human-todos.ts"
import { handleIndex, sameNode } from "./question-fences.ts"
import type { Storage, ThreadQuestionRow } from "./storage.ts"

// ── The file ─────────────────────────────────────────────────────────────────────────────────────────────

/** What the worker's own copy reads, or undefined when there is none. It may have edited it by hand, so this is what
 *  its next edit starts from; the store holds every version Frizz has drawn. */
export function readSignOffFile(projectDir: string, sessionId: string): string | undefined {
  let fd: number | undefined
  try {
    fd = openSync(join(scratchDirPath(projectDir, sessionId), SIGN_OFF_FILE), constants.O_RDONLY | constants.O_NOFOLLOW)
    return readFileSync(fd, "utf8")
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** Written beside itself and moved into place, so a reader never meets half of it, and a link planted under the name
 *  is replaced rather than followed. */
export function writeSignOffFile(projectDir: string, sessionId: string, text: string): void {
  const dir = scratchDirPath(projectDir, sessionId)
  const next = join(dir, `.${SIGN_OFF_FILE}.${process.pid}`)
  writeFileSync(next, text)
  renameSync(next, join(dir, SIGN_OFF_FILE))
}

/** Give a thread that has none yet the sign-off of the one it goes on from, on its rows and on disk: a fork, at the
 *  instant it was cut, or a takeover. `words` is what it keeps of the text. True when there was one. */
export function carrySignOff(
  storage: Pick<Storage, "signOffVersion" | "copySignOffs" | "saveSignOff">,
  projectDir: string,
  move: { from: string; to: { slug: string; sessionId: string }; untilMs?: number; words: (text: string) => string },
): boolean {
  if (storage.signOffVersion(move.to.slug)) return false
  storage.copySignOffs(move.from, move.to.slug, move.untilMs)
  const was = storage.signOffVersion(move.to.slug)
  if (!was) return false
  const text = tidySignOff(move.words(was.text))
  if (text !== was.text) storage.saveSignOff(move.to.slug, { atMs: was.at, note: "", text })
  writeSignOffFile(projectDir, move.to.sessionId, text)
  return true
}

/** The text with its question blocks under the ids a takeover gave them (storage takeOverThread). */
export function renameSignOffQuestions(text: string, renames: ReadonlyMap<string, string>): string {
  if (renames.size === 0) return text
  let out = text
  for (const { read, start, end } of questionFenceBlocks(text).reverse()) {
    if (read.form !== "ask") continue
    const block = out.slice(start, end).replace(/^(\s*(?:id|when)\s*:\s*)([\w.-]+)/gm, (line, key: string, id: string) => {
      const to = renames.get(id.toLowerCase())
      return to ? key + to : line
    })
    out = out.slice(0, start) + block + out.slice(end)
  }
  return out
}

// ── Its questions ────────────────────────────────────────────────────────────────────────────────────────

export interface SignOffQuestions {
  /** The file without the questions that are already settled. */
  text: string
  /** Those questions' ids. */
  settled: string[]
  ask: { id: string; spec: AskedQuestion }[]
  /** Open questions whose words changed under the same id. The human's card is the same card. */
  change: { row: ThreadQuestionRow; spec: AskedQuestion }[]
  withdraw: ThreadQuestionRow[]
  /** The ids that will be open once this is written. */
  open: string[]
  faults: string[]
}

const specOf = (row: Pick<ThreadQuestionRow, "spec">): AskedQuestion | undefined => {
  try {
    return JSON.parse(row.spec) as AskedQuestion
  } catch {
    return undefined
  }
}

/** What `text` asks, against the rows as they stand and the `previous` version of the file.
 *
 *  A QUESTION THE HUMAN HAS SETTLED COMES OUT BY ITSELF. The worker is told to delete it, and forgets; read as the
 *  text says, a block whose question was answered would ask it again. The words it was answered in, or the ones the
 *  file already had for it, are that question. Other words are a new one: an id is free once its question is settled
 *  (question-fences.ts). */
export function readSignOffQuestions(text: string, previous: string, rows: readonly ThreadQuestionRow[]): SignOffQuestions {
  const index = handleIndex(rows)
  const settled = new Set<string>()
  const blocks = questionFenceBlocks(text)
  const had = new Map(questionFenceBlocks(previous).flatMap(({ read }) => (read.form === "ask" ? [[read.id, read.spec] as const] : [])))
  for (const { read } of blocks) {
    if (read.form !== "ask" || read.when) continue
    const row = index.get(read.id)
    const spec = row && row.state !== "open" && row.handle?.toLowerCase() === read.id ? specOf(row) : undefined
    const was = had.get(read.id)
    if (spec && (sameNode(spec, read.spec) || (was && sameNode(was, read.spec)))) for (const handle of questionHandles(spec)) settled.add(handle.toLowerCase())
  }
  const out: SignOffQuestions = { text, settled: [], ask: [], change: [], withdraw: [], open: [], faults: [] }
  const standing = blocks.filter(({ read }) => !(read.form === "ask" && settled.has(read.id)))
  for (const block of [...blocks].reverse()) {
    if (standing.includes(block)) continue
    out.text = replaceIn(out.text, block.start, block.end, "")
    if (block.read.form === "ask" && !block.read.when) out.settled.unshift(block.read.id)
  }
  out.text = tidySignOff(out.text)

  const seen = new Set<string>()
  for (const { read } of standing) {
    if (read.form === "ref") out.faults.push(`\`${read.id}\`: \`id:\` alone asks nothing here. The sign-off is where a question is written, once and in full`)
    if (read.form !== "ask") continue
    if (seen.has(read.id)) out.faults.push(`\`${read.id}\`: two questions use this id. Every question has its own`)
    seen.add(read.id)
  }
  const assembled = assembleQuestionFences(standing.map((b) => b.read))
  for (const f of assembled.faults) for (const fault of f.faults) out.faults.push(f.id ? `\`${f.id}\`: ${fault}` : fault)
  for (const f of assembled.followUps) out.faults.push(`\`${f.id}\`: \`when: ${f.parent} = ${f.option}\` names a question that is not open in the sign-off. Ask it without the \`when:\` line`)
  const asked = new Set(assembled.asks.map((a) => a.id))
  for (const ask of assembled.asks) {
    const row = rows.findLast((q) => q.state === "open" && q.handle?.toLowerCase() === ask.id)
    if (!row) out.ask.push(ask)
    else if (row.spec !== JSON.stringify(ask.spec)) out.change.push({ row, spec: ask.spec })
    out.open.push(ask.id)
  }
  // Only what the file itself was asking. A question this thread took over from another stays open until the worker
  // has written it here (storage takeOverThread).
  const before = new Set(questionFenceBlocks(previous).flatMap(({ read }) => (read.form === "ask" ? [read.id] : [])))
  for (const row of rows) {
    const id = row.handle?.toLowerCase()
    if (row.state !== "open" || !id || asked.has(id)) continue
    if (before.has(id)) out.withdraw.push(row)
    else out.open.push(id)
  }
  return out
}

/** Whether `answer` was given to these words: the same question, and every pick one of its options. */
function answers(spec: AskedQuestion, answer: QuestionAnswer): boolean {
  if (spec.question !== answer.question) return false
  const picked = answer.chosen.map((label) => spec.options?.find((option) => option.label === label))
  if (picked.includes(undefined)) return false
  const under = picked.flatMap((option) => option?.followUps ?? [])
  return (answer.followUps ?? []).every((said) => under.some((child) => answers(child, said)))
}

/** THE WORDS THE HUMAN ANSWERED, when the file has reworded the question since they started: their card kept the
 *  earlier ones (web lib/heldQuestions), and an answer read against the new ones would name options that are not
 *  there. Undefined when the row already asks what they answered, or no version did. */
export function wordsAnswered(row: Pick<ThreadQuestionRow, "spec" | "handle">, answer: QuestionAnswer, version: (rev?: number) => { rev: number; text: string } | undefined): AskedQuestion | undefined {
  const now = specOf(row)
  const id = row.handle?.toLowerCase()
  if (!now || !id || answers(now, answer)) return undefined
  for (let at = version(); at; at = at.rev > 1 ? version(at.rev - 1) : undefined) {
    const { asks } = assembleQuestionFences(questionFenceBlocks(at.text).map((block) => block.read))
    const spec = asks.find((ask) => ask.id === id)?.spec
    if (spec && answers(spec, answer)) return spec
  }
  return undefined
}

// ── The human's steps ────────────────────────────────────────────────────────────────────────────────────

/** The human's list once the file reads this way: what it leaves unticked, in its order. A step already on the list
 *  is the same step, with whatever tick it has: unlike a fence naming one again (foldHumanSteps), a file that still
 *  holds it has said nothing new about it. Everything else is the record of what was done. */
export function signOffHumanSteps(list: readonly HumanStep[], steps: readonly SignOffStep[], atMs: number): HumanStep[] {
  const known = new Map(list.map((step) => [step.id, step]))
  const owed = steps.filter((step) => !step.done).slice(0, HUMAN_STEPS_MAX).map(({ text, body }): HumanStep => {
    const id = humanStepId(text)
    const was = known.get(id)
    const under = body ? { body: detached(body) } : {}
    if (was?.listed) return { id, text: was.text, ...under, listedAt: was.listedAt, listed: true, ...(was.closedAt !== undefined ? { closedAt: was.closedAt } : {}) }
    return { id, text: detached(text), ...under, listedAt: atMs, listed: true }
  })
  const named = new Set(owed.map((step) => step.id))
  return [...list.filter((step) => !named.has(step.id)).map((step) => (step.listed ? { ...step, listed: false } : step)), ...owed]
}

// ── Where the thread rests ───────────────────────────────────────────────────────────────────────────────

/** Where a thread rests, as its worker last said (session.sign_off_rest). `human` is the plain case: it is the human's
 *  move, on whatever the sign-off says. `was` is where it stood before a wait that left the sign-off as it was. */
export type SignOffRest = { kind: "human" } | { kind: "done" } | { kind: "waiting"; waiting: SignOffWaiting; was?: "human" | "done" }

/** Where a thread stands once what it waited on is over and its worker had nothing to say about it: where it stood
 *  before. Undefined for a wait the sign-off was changed for: its words may be about that wait, so its worker says. */
export function afterWait(rest: SignOffRest): SignOffRest | undefined {
  if (rest.kind !== "waiting") return rest
  return rest.was && { kind: rest.was }
}

/** A finished thread's completion (storage markThreadDone), as `frizzctl done` writes one. */
export const signOffDoneBody = (text: string, reply = "") =>
  `title: ${signOffHeadline(text) || signOffHeadline(reply) || "Done"}\n---\n${text || reply}`

export function parseSignOffRest(raw: string | null | undefined): SignOffRest {
  try {
    const rest = raw ? (JSON.parse(raw) as SignOffRest) : undefined
    if (rest?.kind === "done" || rest?.kind === "waiting") return rest
  } catch {
    // an unreadable row is the human's move: the queue is where a thread is never lost
  }
  return { kind: "human" }
}

/** The closing fence the turn rests on, in the grammar every reader of a rest already has. A title is one line. */
export function signOffFence(rest: SignOffRest, says: { text: string; reply: string }): string {
  // A file of nothing but steps has no first line, and a rest on a fence that says nothing is corrected as no rest.
  const title = (signOffHeadline(says.text) || signOffHeadline(says.reply) || "Sign-off").slice(0, 240)
  if (rest.kind === "done") return `\`\`\`done\ntitle: ${title}\n---\n- ${title}\n\`\`\``
  if (rest.kind === "human") return `\`\`\`awaiting\nstatus: needs_input\ntitle: ${title}\n\`\`\``
  const { waiting } = rest
  const names = SIGN_OFF_WAITING_KEYS.flatMap((key) => (waiting[key]?.length ? [`${key}: ${JSON.stringify(waiting[key])}`] : []))
  return ["```awaiting", ...names, `status: ${waiting.status}`, `for: ${waiting.for}`, "```"].join("\n")
}

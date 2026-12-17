import {
  AskedQuestionSchema,
  QuestionAnswerSchema,
  type AskedQuestion,
  type Decision,
  type FindDecisionsResult,
  type QuestionAnswer,
} from "@frizz/shared"
import type { ThreadQuestionRow } from "./storage.ts"
import { nameWords, wordMatches } from "./thread-listing.ts"

// `frizzctl decisions` — the question cards the human has answered, searchable by the agent about to ask
// again (2026-12-17). Pure: the router hands it each board's question rows and thread titles, so the
// search is pinned here without a server.
//
// A query matches a decision when EVERY word in it starts a word somewhere in it, with the same prefix and
// plural rule as `threads --find` (thread-listing.ts wordMatches). Unlike a thread's name, a decision is
// mostly prose, so the words around a call ("should", "the", "it") are dropped first. Ranked by how many
// query words the question, the answer, the thread's title or the fence's id carry — what the call WAS —
// over those found only in the options and the context, then newest first.

const FILLER = new Set(["the", "a", "an", "to", "of", "and", "or", "for", "in", "on", "is", "be", "it", "this", "that", "should", "we", "i"])
const DEFAULT_LIMIT = 20

export interface DecisionSource {
  project: Decision["project"]
  /** Every question row on the board, by thread (storage.threadQuestionsBySlug). */
  questions: ReadonlyMap<string, readonly ThreadQuestionRow[]>
  /** The title the sidebar shows, by thread; a thread no longer on the board keeps its slug. */
  titles: ReadonlyMap<string, string>
}

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, raw: string | null): T | undefined {
  if (!raw) return undefined
  try {
    const parsed = schema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/** An answer that says something: a pick, a typed note, or a follow-up that does. */
function decided(answer: QuestionAnswer): boolean {
  return answer.chosen.length > 0 || Boolean(answer.text?.trim()) || (answer.followUps ?? []).some(decided)
}

/** One answered row as a decision, or null for a row that decided nothing or no longer parses. */
export function decisionOf(row: ThreadQuestionRow, project: Decision["project"], title: string | undefined): Decision | null {
  if (row.state !== "answered" || row.settled_at == null) return null
  const spec = parse<AskedQuestion>(AskedQuestionSchema, row.spec)
  const answer = parse<QuestionAnswer>(QuestionAnswerSchema, row.answer)
  if (!spec || !answer || spec.secret || !decided(answer)) return null
  return {
    id: row.id,
    ...(spec.handle ? { handle: spec.handle } : {}),
    project,
    thread: { slug: row.thread_slug, title: title ?? row.thread_slug },
    askedAt: new Date(row.asked_at).toISOString(),
    answeredAt: new Date(row.settled_at).toISOString(),
    question: spec.question,
    ...(spec.context ? { context: spec.context } : {}),
    options: (spec.options ?? []).map((o) => ({
      label: o.label,
      ...(o.description ? { description: o.description } : {}),
      ...(o.recommended ? { recommended: true as const } : {}),
    })),
    answer,
  }
}

/** The words of a query that say which call: everything but the filler, unless that is all there is. */
function decisionQueryWords(query: string): string[] {
  const all = nameWords(query)
  const meant = all.filter((w) => !FILLER.has(w))
  return meant.length ? meant : all
}

// THE SEARCH READS THE ROWS AS PLAIN JSON, and validates only what it returns. Run over every project on
// this machine (4,622 answered cards, 2026-12-17), validating each spec and answer against its schema took
// 415ms of the call's 450ms, on the one server every project shares; JSON.parse took 19ms. So a row is
// matched on its parsed JSON, read defensively, and only the rows the call returns go through decisionOf.

type Raw = Record<string, unknown>
const isRaw = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === "string" ? v : "")
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [])
const raws = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter(isRaw) : [])

function rawJson(raw: string | null): Raw | undefined {
  if (!raw) return undefined
  try {
    const v: unknown = JSON.parse(raw)
    return isRaw(v) ? v : undefined
  } catch {
    return undefined
  }
}

/** `decided`, on an answer not yet validated. */
function rawDecided(a: Raw): boolean {
  return strs(a.chosen).length > 0 || str(a.text).trim() !== "" || raws(a.followUps).some(rawDecided)
}

function rawAnswerText(a: Raw): string[] {
  return [str(a.question), ...strs(a.chosen), str(a.text), ...raws(a.followUps).flatMap(rawAnswerText)]
}

/** How many query words the call itself carries — the question, the answer, the thread's title, the
 *  fence's id — or null when some word is nowhere in the decision. The options and the context, most of
 *  a card's text, are read only for a word the call does not carry. */
function score(spec: Raw, answer: Raw, title: string, query: readonly string[]): number | null {
  const strong = nameWords([str(spec.question), title, str(spec.handle), ...rawAnswerText(answer)].join(" "))
  let weak: string[] | undefined
  let hits = 0
  for (const q of query) {
    if (wordMatches(q, strong)) { hits++; continue }
    weak ??= nameWords([str(spec.context), ...raws(spec.options).flatMap((o) => [str(o.label), str(o.description)])].join(" "))
    if (!wordMatches(q, weak)) return null
  }
  return hits
}

/** The decisions on `sources` (the caller's board first) that `query` names, best first; with no query,
 *  every decision, newest first. Capped at `limit`. */
export function findDecisions(query: string | undefined, sources: readonly DecisionSource[], opts: { limit?: number } = {}): FindDecisionsResult {
  const words = query ? decisionQueryWords(query) : []
  const found: { row: ThreadQuestionRow; source: DecisionSource; score: number; at: number; board: number }[] = []
  sources.forEach((source, board) => {
    for (const rows of source.questions.values()) {
      for (const row of rows) {
        if (row.state !== "answered" || row.settled_at == null) continue
        const spec = rawJson(row.spec)
        const answer = rawJson(row.answer)
        if (!spec || !answer || spec.secret === true || !rawDecided(answer)) continue
        const s = words.length ? score(spec, answer, source.titles.get(row.thread_slug) ?? row.thread_slug, words) : 0
        if (s === null) continue
        found.push({ row, source, score: s, at: row.settled_at, board })
      }
    }
  })
  found.sort((a, b) => b.score - a.score || b.at - a.at || a.board - b.board || a.row.id.localeCompare(b.row.id))
  const limit = opts.limit ?? DEFAULT_LIMIT
  const decisions: Decision[] = []
  let invalid = 0
  for (const f of found) {
    if (decisions.length >= limit) break
    const decision = decisionOf(f.row, f.source.project, f.source.titles.get(f.row.thread_slug))
    if (decision) decisions.push(decision)
    else invalid++
  }
  return {
    ...(query ? { query } : {}),
    decisions,
    total: found.length - invalid,
    projects: sources.length,
  }
}

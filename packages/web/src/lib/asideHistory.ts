// A THREAD'S RECENT ASIDES (2026-12-04), kept in the browser's draft store beside its pending comments,
// so closing the Ask aside dialog never loses an answer: the dialog lists them under its question box,
// and one reopens with its actions. An aside closed while it was still answering reopens on the server's
// run, which outlives the dialog by an hour (server aside.ts).
//
// The server keeps no record of an aside on purpose (it is a question that must not change the thread),
// so this list is the only one, and it is this browser's.

/** How many asides a thread keeps, newest first. */
export const ASIDE_HISTORY_LIMIT = 8
/** An answer longer than this is cut when it is kept: the draft store holds text the size of a message. */
const MAX_ANSWER_CHARS = 20_000

export interface KeptAside {
  /** The server's run id. */
  id: string
  question: string
  /** When it was asked (ISO). */
  at: string
  /** The passage it was asked about, with where it is, for Keep as comment. */
  passage?: { sourceId: string; start: number; end: number; quote: string }
  status: "running" | "done" | "failed"
  answer?: string
  steps?: string[]
  error?: string
}

export function parseKeptAsides(raw: string): KeptAside[] {
  if (!raw) return []
  try {
    const list: unknown = JSON.parse(raw)
    if (!Array.isArray(list)) return []
    return list.filter((a): a is KeptAside =>
      Boolean(a) && typeof a.id === "string" && typeof a.question === "string" && typeof a.at === "string" && ["running", "done", "failed"].includes(a.status))
  } catch {
    return []
  }
}

/** Add an aside, or replace the one with its id, keeping the newest ASIDE_HISTORY_LIMIT, newest first. */
export function keepAside(list: readonly KeptAside[], aside: KeptAside): KeptAside[] {
  const kept = aside.answer && aside.answer.length > MAX_ANSWER_CHARS ? { ...aside, answer: `${aside.answer.slice(0, MAX_ANSWER_CHARS)}…` } : aside
  const rest = list.filter((a) => a.id !== aside.id)
  const at = list.findIndex((a) => a.id === aside.id)
  // An update keeps its place; a new aside goes first.
  const next = at >= 0 ? [...rest.slice(0, at), kept, ...rest.slice(at)] : [kept, ...rest]
  return next.slice(0, ASIDE_HISTORY_LIMIT)
}

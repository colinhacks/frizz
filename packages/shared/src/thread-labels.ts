import { z } from "zod"
import { ThreadSlug } from "./thread-slug.ts"

// THREAD LABELS (2026-12-08): names the human or a worker attaches to a thread, as GitHub attaches labels
// to an issue, so a board can be narrowed to one kind of work ("bug", "release", "reylo"). A label is its
// name and nothing else: there is no catalog to create one in first, so the first thread that carries a
// name creates it and the last one to drop it removes it. Its color comes from the name (web
// lib/threadLabels.ts), the same on every surface and every machine.
//
// ONE SPELLING PER LABEL. A name is folded to lower case with its whitespace collapsed, so "Bug", "bug "
// and "BUG" are one label rather than three the filter would have to list side by side. A comma is
// refused because `frizzctl label add a,b` reads as two labels, and a label that held one could never be
// named on the command line again.

/** The longest label, in characters, after folding. A chip in the filter menu or the thread header holds it on one line. */
export const THREAD_LABEL_MAX = 32
/** How many labels one thread may carry. */
export const THREAD_LABELS_PER_THREAD = 20

/** `raw` as the label it names, or null when it names none (empty, too long, a comma or a control character). */
export function normalizeThreadLabel(raw: string): string | null {
  const folded = raw.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase()
  if (!folded || folded.length > THREAD_LABEL_MAX) return null
  // eslint-disable-next-line no-control-regex
  if (/[,\u0000-\u001f\u007f]/.test(folded)) return null
  return folded
}

/** Why `raw` is not a label, for the refusal a caller shows. Assumes normalizeThreadLabel returned null. */
export function threadLabelProblem(raw: string): string {
  const folded = raw.replace(/\s+/g, " ").trim()
  if (!folded) return "a label needs a name"
  if (folded.length > THREAD_LABEL_MAX) return `"${folded.slice(0, 40)}…" is longer than ${THREAD_LABEL_MAX} characters`
  if (folded.includes(",")) return `"${folded}" has a comma in it; name each label separately`
  return `"${folded}" has a character a label cannot hold`
}

/** A thread's labels in their one order: alphabetical, each once. */
export function sortThreadLabels(labels: Iterable<string>): string[] {
  return [...new Set(labels)].sort((a, b) => a.localeCompare(b))
}

// Add and remove, never a whole-list write: a tab still showing yesterday's labels, or a worker labeling
// its own thread while the human labels it in the header, each changes only the names it means to.
export const EditThreadLabelsInput = z.object({
  /** The thread: its slug or session id, resolved as every command that takes a thread resolves one. */
  slug: ThreadSlug,
  /** Another project's board, for `frizzctl label --thread` handed a link into that board. */
  project: z.string().trim().min(1).optional(),
  add: z.array(z.string().max(200)).max(THREAD_LABELS_PER_THREAD).optional(),
  remove: z.array(z.string().max(200)).max(200).optional(),
}).strict()
export type EditThreadLabelsInput = z.infer<typeof EditThreadLabelsInput>

export const EditThreadLabelsResult = z.object({
  slug: ThreadSlug,
  title: z.string(),
  labels: z.array(z.string()),
}).strict()
export type EditThreadLabelsResult = z.infer<typeof EditThreadLabelsResult>

// One label in a board's catalog: every name some thread of the project carries, Done threads included
// (a page's board may hold only the newest of those, BoardSnapshot.olderDone), with how many carry it.
export const BoardLabel = z.object({
  name: z.string(),
  count: z.number().int().min(0),
}).strict()
export type BoardLabel = z.infer<typeof BoardLabel>

/** The catalog of `threads`' labels, most-used first and then by name. */
export function boardLabelCatalog(threads: readonly { labels?: readonly string[] }[]): BoardLabel[] {
  const counts = new Map<string, number>()
  for (const t of threads) for (const name of t.labels ?? []) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

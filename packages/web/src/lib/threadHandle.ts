// A THREAD'S NAME IN THE ADDRESS BAR: `<number>-<title>`, e.g. `142-improve-the-add-project-flow`.
//
// The slug is the thread's key everywhere else — the database, a worker's environment, `frizzctl steer`,
// the links workers write — and it is minted once, from the opening words of the prompt, and never
// follows a rename. So it made a poor address: `?thread=i-d-like-to-improve-the-add` named a thread long
// since titled something else, cut off mid-word, with the prompt's first words in every shared link.
//
// The address names the thread by its NUMBER instead (the server assigns one per project, in spawn
// order: storage.ts ensureThreadNumbers), followed by its CURRENT title. Only the number is read back;
// the title is decoration, rewritten whenever the title changes, so a renamed thread's old links still
// open it. The pattern is Stack Overflow's `/questions/<id>/<title>`.
//
// Translation happens at the address bar and nowhere else: everything in the store keeps the slug (or
// the Console's `<project>~<slug>` key, lib/threadKey.ts), the router writes `threadHandle(slug)`, and
// every reader of a URL passes what it read through `resolveThreadHandle` before comparing it to a slug.
//
// AN OLD SLUG LINK STILL OPENS ITS THREAD. A token that IS a thread's slug wins over the number reading,
// so `/thread/2026-roadmap` is the thread with that slug, not thread #2026. A thread the board does not
// know (a legacy file thread has no number, a server older than the column sends none) keeps its slug.

import { displayTitle, SPINNING_UP_TITLE, UNTITLED_THREAD_TITLE, type ThreadView } from "@frizz/shared"
import { slugify } from "@frizz/shared/slug"
import { splitThreadKey, threadKey } from "./threadKey.ts"

/** Where the handles are looked up: the live board. Registered by store.ts, which this must not import. */
export interface ThreadHandleSource {
  /** The live board's thread with this id (a slug, or a key on the Console). */
  bySlug(id: string): ThreadView | undefined
  /** Every thread of the live board, or undefined before one has landed. */
  all(): readonly ThreadView[] | undefined
}

let source: ThreadHandleSource = { bySlug: () => undefined, all: () => undefined }

export function registerThreadHandleSource(next: ThreadHandleSource): void {
  source = next
}

// Long enough to recognize the thread, short enough that the address stays readable.
const TITLE_TAIL_MAX = 48

const HANDLE = /^(\d+)(?:-[a-z0-9-]*)?$/

/** The title as an address segment: slugified, cut at a word boundary. Empty when nothing survives. */
export function titleTail(title: string): string {
  const s = slugify(title)
  if (s === "thread" && !/thread/i.test(title)) return "" // slugify's own fallback for an empty title
  if (s.length <= TITLE_TAIL_MAX) return s
  const cut = s.slice(0, TITLE_TAIL_MAX + 1)
  const at = cut.lastIndexOf("-")
  return (at > 0 ? cut.slice(0, at) : s.slice(0, TITLE_TAIL_MAX)).replace(/-+$/, "")
}

/** `thread`'s address-bar name: `<number>-<title>`, keyed like its id on the Console; its id without a number. */
export function handleFor(thread: Pick<ThreadView, "id" | "number" | "title" | "aiTitle" | "titleAuto" | "titleLocked" | "spawnedAt" | "backend" | "runtime" | "foreign">): string {
  if (!thread.number) return thread.id
  // A placeholder is not a title: "Spinning up a thread…" while a new thread names itself, "Untitled
  // thread", or the slug itself when nothing better exists. The bare number until a real title arrives,
  // rather than a link copied in those seconds carrying the placeholder (or the prompt's opening words).
  const title = displayTitle(thread)
  const placeholder = title === SPINNING_UP_TITLE || title === UNTITLED_THREAD_TITLE || title === thread.id || title === splitThreadKey(thread.id)?.slug
  const tail = placeholder ? "" : titleTail(title)
  const handle = tail ? `${thread.number}-${tail}` : String(thread.number)
  const parts = splitThreadKey(thread.id)
  return parts ? threadKey(parts.project, handle) : handle
}

/** The address-bar name of the thread with this slug (or Console key), or the slug itself if unknown. */
export function threadHandle(slug: string): string {
  const thread = source.bySlug(slug)
  return thread ? handleFor(thread) : slug
}

/**
 * The slug (or Console key) an address-bar token names. A token that is already a thread's id is
 * returned as is; `<number>[-<anything>]` is the thread with that number (in the key's project on the
 * Console); anything the board cannot place yet is returned unchanged, to be asked again once it can.
 */
export function resolveThreadHandle(token: string): string {
  if (source.bySlug(token)) return token
  const parts = splitThreadKey(token)
  const match = HANDLE.exec(parts ? parts.slug : token)
  if (!match) return token
  const threads = source.all()
  if (!threads) return token
  const number = Number(match[1])
  // Numbers are per project: a key's number is looked up in its project, and a bare one only among
  // bare ids, so a bare number on the Console (where every id is a key) never lands in a random project.
  const hit = threads.find((t) => t.number === number && splitThreadKey(t.id)?.project === parts?.project)
  return hit ? hit.id : token
}

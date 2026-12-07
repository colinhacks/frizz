import type { FolderListing, FolderRow } from "@frizz/shared"

// THE ADD DIALOG'S FOLDER BROWSER, the part that is not drawing (components/AddProjectDialog.tsx): how the
// field reads, and what Enter does. Pure, so each case is a unit test rather than a tap on a real stack.

/** A path, not a search: `~`, `~/…`, `/…`, `C:\…`, `\\server\…`. `~foo` is a search. */
export function isPathQuery(query: string): boolean {
  return /^(?:~$|~[\\/]|\/|[A-Za-z]:[\\/]|\\\\)/u.test(query)
}

/**
 * A path typed into the field, split where a listing ends and a name begins: `~/code/ap` lists `~/code/`
 * and narrows it to names starting `ap`. Either separator, so a Windows path splits too.
 */
export function splitPathQuery(query: string): { folder: string; name: string } {
  if (query === "~") return { folder: "~", name: "" }
  const cut = Math.max(query.lastIndexOf("/"), query.lastIndexOf("\\"))
  return { folder: query.slice(0, cut + 1), name: query.slice(cut + 1) }
}

/**
 * WHETHER THE FOLDER SHOWN IS ONE TO ADD. Not home: it is a built-in project already (server
 * ensureHomeProject), so the footer drawn there only ever read "Open home folder", an exit out of a dialog for
 * adding one. Not the root either, whose name is empty, so its footer read "Add ". The server names home `~`
 * (folder-browse.ts listFolder).
 */
export function addsAProject(listing: FolderListing): boolean {
  return listing.adds.name !== "~" && listing.adds.name !== ""
}

/**
 * The same, before the listing is back, from the folder asked for: so the footer's place is kept for a folder
 * that will have one, and not for home or the root, which will not.
 */
export function mayAddAProject(display: string): boolean {
  const bare = display.replace(/[\\/]+$/u, "")
  return bare !== "~" && bare !== "" && !/^[A-Za-z]:$/u.test(bare)
}

/** What Enter in the field does. */
export type FolderSubmit = { kind: "choose"; row: FolderRow } | { kind: "add"; path: string } | null

/**
 * ENTER ADDS ONLY WHAT IS ON SCREEN, AND ONLY WHAT IS MEANT. One row left by the field is that row, as a tap
 * would take it. A path typed in is added as typed, never the folder listed above it: while the next folder
 * loads, the last one is still drawn (keepPreviousData), and Go added `~/code` for `~/code/app/`. A search
 * that leaves none or several rows adds nothing, where it used to add the folder being searched. With the
 * field empty, Enter is the footer's Add, on a listing that is the folder's own and not a stand-in.
 */
export function folderSubmit({
  query,
  rows,
  shown,
  placeholder,
}: {
  query: string
  /** The rows the field has left. */
  rows: readonly FolderRow[]
  /** The listing drawn, when a folder is drawn rather than the suggestions. */
  shown: FolderListing | null | undefined
  /** `shown` is the last folder, still up while the one asked for loads. */
  placeholder: boolean
}): FolderSubmit {
  const path = isPathQuery(query)
  const name = (path ? splitPathQuery(query).name : query).trim()
  if (name && rows.length === 1) return { kind: "choose", row: rows[0]! }
  if (path) return { kind: "add", path: query.trim() }
  if (name || !shown || placeholder || !addsAProject(shown)) return null
  return { kind: "add", path: shown.adds.path }
}

const CHECKOUTS: Record<string, string> = {
  ".git": "is a Git repository",
  ".jj": "is a Jujutsu repository",
  ".hg": "is a Mercurial repository",
  ".svn": "is a Subversion checkout",
}

/**
 * WHY A FOLDER COUNTS AS ONE PROJECT, for the ask an add answers with when the folder chosen sits inside it
 * (server project-root.ts containingProject): "is a Git repository", or "has a" and the manifest's file name,
 * which the dialog sets in the mono it uses for paths. Saying what was found is the point: a stray empty
 * `package.json` made a whole folder of projects one project, and nothing on screen said so.
 */
export function insideReason(marker: string): { text: string; file: string | null } {
  const checkout = CHECKOUTS[marker]
  return checkout ? { text: checkout, file: null } : { text: "has a", file: marker }
}

import { PROJECT_PREFIX, projectSlug } from "./base-path.ts"

// A PROJECT RENAMED IN THIS TAB KEEPS ITS OLD ADDRESS WORKING, FOR THIS TAB'S HISTORY (2026-12-03). A rename
// moves the project's slug, and every history entry under the page still names the old one: on a phone, the
// board's title pushes the Projects page over the board, the project is renamed there, and Back landed on
// `/project/<old>`, which the server no longer knows (every request 404s and the page fell back to "No
// project named …").
//
// So a Back or Forward onto such an entry is rewritten to the new slug BEFORE the router reads it: this
// module's `popstate` listener is added ahead of createBrowserRouter's (routes.tsx imports it first), and
// listeners run in the order they were added. Rewriting it in a route instead let the page draw the old
// address once, and anything reading the address in that render asked the old slug (PageFrame's settings
// read did).
//
// Per tab: it answers only for history this tab made. Kept in sessionStorage, which a reload keeps and a new
// tab does not, so a reload of the Projects page still finds the board under it. A slug the registry names
// again (renamed back, or a new project took it) is that project's, and the list's every read forgets it here
// (lib/projectsQueries.ts). Any Projects page in the history reads the board it came from through this too
// (lib/phoneScope.ts projectsPageFrom), so an older one checks the renamed row.

const STORAGE_KEY = "frizz:renamedProjects"
const renamed = new Map<string, string>(readKept())

function readKept(): [string, string][] {
  try {
    const raw = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string") : []
  } catch {
    return []
  }
}

function keep(): void {
  try {
    if (typeof sessionStorage === "undefined") return
    if (renamed.size) sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...renamed]))
    else sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // A private window or blocked storage keeps the renames for this document only.
  }
}

/** Record that `from` is now `to`, and re-point anything renamed to `from` earlier. */
export function noteProjectRenamed(from: string, to: string): void {
  if (from === to) return
  renamed.delete(to)
  for (const [old, current] of renamed) if (current === from) renamed.set(old, to)
  renamed.set(from, to)
  keep()
}

/** The slug a project this tab renamed from `slug` has now, or null. */
export function renamedSlug(slug: string): string | null {
  return renamed.get(slug) ?? null
}

/** `pathname` with its `/project/<from>` prefix moved to `/project/<to>`. */
export function renamedPath(pathname: string, from: string, to: string): string {
  const prefix = `${PROJECT_PREFIX}/${from}`
  return pathname === prefix || pathname.startsWith(`${prefix}/`) ? `${PROJECT_PREFIX}/${to}${pathname.slice(prefix.length)}` : pathname
}

/** Forget every rename whose old slug names a live project again. */
export function forgetLiveSlugs(live: readonly string[]): void {
  let changed = false
  for (const slug of live) changed = renamed.delete(slug) || changed
  if (changed) keep()
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    const slug = projectSlug(location.pathname)
    const to = slug ? renamedSlug(slug) : null
    if (!slug || !to) return
    // The entry's own state stays: the router keeps its index and key there (lib/historyEntryKey.ts).
    history.replaceState(history.state, "", `${renamedPath(location.pathname, slug, to)}${location.search}${location.hash}`)
  })
}

/** For tests: forget every rename. */
export function resetRenamedProjects(): void {
  renamed.clear()
  keep()
}

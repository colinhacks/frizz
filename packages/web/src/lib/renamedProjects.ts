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
// Per tab and in memory: it answers only for history this tab made. A slug the registry names again (renamed
// back, or a new project took it) is that project's, and the list's every read forgets it here
// (lib/projectsQueries.ts).

const renamed = new Map<string, string>()

/** Record that `from` is now `to`, and re-point anything renamed to `from` earlier. */
export function noteProjectRenamed(from: string, to: string): void {
  if (from === to) return
  renamed.delete(to)
  for (const [old, current] of renamed) if (current === from) renamed.set(old, to)
  renamed.set(from, to)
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
  for (const slug of live) renamed.delete(slug)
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
}

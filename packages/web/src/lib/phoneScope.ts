import type { ProjectCard } from "@frizz/shared"
import { hasAllProjects } from "./allProjects.ts"
import { CONSOLE_PATH, projectHref } from "./base-path.ts"

// WHERE A PHONE OPENS: the board it last showed (colinhacks/frizz#91).
//
// The Projects page is not the phone's front door: a bare `/` forwards to the board the phone was last on
// — All projects (the Console) or one project. With nothing remembered, or a project since removed, it is
// All projects once there are two open projects for it to gather, the one project when there is one, and
// the Projects page only when there is none (routes.tsx GridRoute).
//
// THE BOARD'S ‹ OPENS THE PROJECTS PAGE (2026-12-02, colinhacks/frizz#175). It was a tab of the board's
// bottom bar from colinhacks/frizz#91 until then; the maintainer moved it back to the header, as the ←
// it had been before #91, so the bar holds lists alone. The ‹ pushes `/` with PROJECTS_PAGE state naming
// the board it came from, which keeps that `/` from forwarding back to the board (a reload of the page
// keeps the state, so it stays the page too) and has that board's row go Back to it.
//
// A DESKTOP WITH THE PROJECT RAIL ON OPENS THE SAME WAY (2026-12-05): the rail shows every project's queue
// beside the board, so the grid is not where it looks first. Every board records its scope here, on both
// shells (App.tsx), so "last showed" means this browser's last board whichever shell showed it.
//
// Remembered per browser, like the kept home (lib/homeView.ts), which it does not replace: that one says
// where a desktop's bare `/` goes while the rail is OFF, and the phone never followed it, because its
// board's ← came back to the Projects page. Separate keys, so opening a project does not move that home.

/** A phone board's scope: a project's slug, or the Console. */
export type PhoneScope = string

/** The Console's scope. A project slug is a slugify() result, so it can never be this. */
export const CONSOLE_SCOPE: PhoneScope = "@console"

const KEY = "frizz:phone-scope"

export function rememberPhoneScope(scope: PhoneScope): void {
  try {
    if (localStorage.getItem(KEY) !== scope) localStorage.setItem(KEY, scope)
  } catch {
    // Storage refused (a private window): the phone opens on its default next time.
  }
}

export function rememberedPhoneScope(): PhoneScope | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

/** The board a phone's bare `/` opens, or null for the Projects page itself. */
export function phoneHome(projects: readonly ProjectCard[], remembered: PhoneScope | null): string | null {
  const open = projects.filter((p) => !p.stale)
  const console = hasAllProjects(projects) ? CONSOLE_PATH : null
  if (remembered === CONSOLE_SCOPE && console) return console
  const kept = open.find((p) => p.slug === remembered)
  if (kept) return projectHref(kept.slug)
  if (console) return console
  return open.length === 1 ? projectHref(open[0]!.slug) : null
}

/**
 * Does this arrival at `/` open the board this browser last showed (`phoneHome`), rather than the grid? On a
 * phone, and on a desktop with the project rail on, for a BARE `/` alone: anything in the query is for the
 * grid to read (PROJECTS_HREF's marker, the launcher's `?add=`), and an entry marked as the Projects page
 * (`projectsPageState`) was asked for. `railOn` is the rail ON SCREEN: the server's setting, and a window
 * wide enough to show it (routes.tsx GridRoute).
 */
export function opensLastBoard(arrival: { phone: boolean; railOn: boolean; search: string; state: unknown }): boolean {
  return (arrival.phone || arrival.railOn) && arrival.search === "" && projectsPageFrom(arrival.state) === null
}

/** The history state the board's ‹ opens the Projects page with: the board it came from. */
export function projectsPageState(from: PhoneScope | null): { phoneProjectsFrom: PhoneScope } {
  return { phoneProjectsFrom: from ?? "" }
}

/** The board a Projects page entry was opened from, "" for one whose scope was not known yet, or null for
 *  an entry the ‹ did not open. */
export function projectsPageFrom(state: unknown): PhoneScope | null {
  if (typeof state !== "object" || state === null) return null
  const from = (state as { phoneProjectsFrom?: unknown }).phoneProjectsFrom
  return typeof from === "string" ? from : null
}

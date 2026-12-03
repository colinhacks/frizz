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
// keeps the state, so it stays the page too) and checks that board's row.
//
// Remembered per browser, like the kept home (lib/homeView.ts), which it does not replace: that one says
// where a DESKTOP's bare `/` goes, and the phone never followed it, because its board's ← came back to the
// Projects page. Separate keys, so a phone opening a project does not move a desktop's home.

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

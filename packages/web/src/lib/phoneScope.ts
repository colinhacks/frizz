import type { ProjectCard } from "@frizz/shared"
import { CONSOLE_PATH, projectHref } from "./base-path.ts"

// WHERE A PHONE OPENS: the Queue of the board it last showed (colinhacks/frizz#91).
//
// The phone board's bottom bar carries Projects as a tab, so the Projects page is no longer the phone's
// front door: a bare `/` forwards to the board the phone was last on — All projects (the Console) or one
// project — and opens on its Queue. With nothing remembered, or a project since removed, it is All projects
// once there are two open projects for it to gather, the one project when there is one, and the Projects
// page only when there is none (routes.tsx GridRoute).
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

/**
 * Whether there are enough open projects for All projects to gather: two. With one, it is that board again.
 * The one rule for the places that offer All projects on a phone: the Projects list's row, and where a
 * bare `/` goes.
 */
export function hasAllProjects(projects: readonly ProjectCard[] | undefined): boolean {
  return (projects ?? []).filter((p) => !p.stale).length >= 2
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

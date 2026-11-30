import type { ProjectCard } from "@frizz/shared"
import { CONSOLE_PATH, projectHref } from "./base-path.ts"

// WHERE A BARE `/` OPENS, on a phone and a desktop alike: the board this browser last showed — All
// projects (the Console) or one project — and only when there is none, the welcome page.
//
// The phone's rule first (colinhacks/frizz#91): its board's bottom bar carries Projects as a tab, so the
// Projects page stopped being its front door and a bare `/` forwarded to the board it was last on. A
// desktop kept a page of project tiles at `/` until 2026-11-30, with a "kept home" (lib/homeView.ts) that
// sent a bare `/` to the Console instead once the operator chose it. The tiles were the only desktop way to
// the Console and the only place to rename or delete a project, and a phone had neither; once both lived
// elsewhere (the status row's project dropdown, the rail's top button, ProjectActions.tsx) the page had
// nothing left that no other page did, and the desktop took the phone's rule.
//
// With nothing remembered, or a project since removed, it is All projects once there are two open projects
// for it to gather, the one project when there is one, and the welcome page only when there is none
// (routes.tsx HomeRoute).
//
// Remembered per browser. The storage key still says "phone" because phones have been writing it since
// 2026-11-29, and renaming it would send each of them back to the default once.

/** A board's scope: a project's slug, or the Console. */
export type HomeScope = string

/** The Console's scope. A project slug is a slugify() result, so it can never be this. */
export const CONSOLE_SCOPE: HomeScope = "@console"

const KEY = "frizz:phone-scope"

export function rememberHomeScope(scope: HomeScope): void {
  try {
    if (localStorage.getItem(KEY) !== scope) localStorage.setItem(KEY, scope)
  } catch {
    // Storage refused (a private window): `/` opens on its default next time.
  }
}

export function rememberedHomeScope(): HomeScope | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

/** Whether there are enough open projects for All projects to gather: two. With one, it is that board again. */
export function hasAllProjects(projects: readonly ProjectCard[] | undefined): boolean {
  return (projects ?? []).filter((p) => !p.stale).length >= 2
}

/** The board a bare `/` opens, or null for the welcome page. */
export function homeDestination(projects: readonly ProjectCard[], remembered: HomeScope | null): string | null {
  const open = projects.filter((p) => !p.stale)
  const console = hasAllProjects(projects) ? CONSOLE_PATH : null
  if (remembered === CONSOLE_SCOPE && console) return console
  const kept = open.find((p) => p.slug === remembered)
  if (kept) return projectHref(kept.slug)
  if (console) return console
  return open.length === 1 ? projectHref(open[0]!.slug) : null
}

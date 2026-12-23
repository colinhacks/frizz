// What a parked tab carries from the board to the parked page, in the tab's own sessionStorage. Written by
// lib/parking.ts; read by the script in parked.html, which puts the address and the title back, and by
// src/parked.ts, which listens for notifications. Addresses arrive spelled out, with `{project}` and `{slug}`
// to fill in, so the parked page needs none of the app's routing.

export const PARKED_PAGE = "/parked.html"
/** Also spelled in parked.html's own script, which runs before any module. */
const PARKED_KEY = "frizz-parked"

export interface ParkedTab {
  /** The page's address and `history.state`, put back on the entry the parked page took. */
  url: string
  state: unknown
  title: string
  /** The tab's icon while it is a drawn one (lib/faviconBadge.ts); absent for the plain mark. */
  icon?: string
  /** The projects whose notifications this page was raising. */
  projects: string[]
  /** All projects: the list follows the machine's open projects, read from these two. */
  everyProject?: { list: string; open: string }
  /** A project's socket, and a thread's address on this page. */
  socket: string
  thread: string
}

export function keepParkedTab(tab: ParkedTab): boolean {
  try {
    sessionStorage.setItem(PARKED_KEY, JSON.stringify(tab))
    return true
  } catch {
    return false
  }
}

export function readParkedTab(): ParkedTab | null {
  try {
    return JSON.parse(sessionStorage.getItem(PARKED_KEY) ?? "null") as ParkedTab | null
  } catch {
    return null
  }
}

export function dropParkedTab(): void {
  try {
    sessionStorage.removeItem(PARKED_KEY)
  } catch {
    // Storage refused: nothing was kept either.
  }
}

/** `template` with its `{project}` and `{slug}` filled in. */
export function fillAddress(template: string, names: { project: string; slug?: string }): string {
  return template.replace("{project}", encodeURIComponent(names.project)).replace("{slug}", encodeURIComponent(names.slug ?? ""))
}

// The app's only way to reload this document or send it to another address. Every call goes through the
// gate index.html defines before any module runs (`frizzNavigate`), which counts the moves no click or
// keypress is behind and stops a page that keeps sending itself somewhere: past five in a minute or twelve
// in half an hour it offers a Reload button instead of going. navigation.guard.test.ts fails on a
// `location.reload`, `.replace`, `.assign` or `location.href =` anywhere else in the app.
//
// The gate exists because one did not: on 2026-11-18 a board on frizz.sh reloaded itself every two
// seconds for as long as it was open, through a path that reset its own backoff each time it booted.

type Gate = (to: string | null, options: { replace?: boolean; reason: string }) => boolean

export interface NavigateOptions {
  /** Replace this history entry rather than adding one. */
  replace?: boolean
  /** Why the page is moving, said in the console if the gate refuses. */
  reason: string
}

const MOVED_KEY = "frizz-moved-itself"

/** When this tab last sent itself somewhere, or 0. The next document reads it to tell a tab that moved
 *  itself from one the browser restored (lib/notifications.ts). */
export function movedItselfAt(): number {
  try {
    return Number(sessionStorage.getItem(MOVED_KEY)) || 0
  } catch {
    return 0
  }
}

/**
 * Load `to`, or this page again when `to` is null. False when the gate refused: the page stays where it
 * is, under a panel that says so.
 */
export function navigate(to: string | null, options: NavigateOptions): boolean {
  try {
    sessionStorage.setItem(MOVED_KEY, String(Date.now()))
  } catch {
    // No storage (or a test with none): nothing is handed to the next document.
  }
  const gate = typeof window === "undefined" ? undefined : (window as { frizzNavigate?: Gate }).frizzNavigate
  if (gate) return gate(to, options)
  // No index.html behind this module: a test's stand-in `location`, where nothing actually loads.
  if (typeof location === "undefined") return false
  if (to === null) location.reload()
  else if (options.replace) location.replace(to)
  else location.assign(to)
  return true
}

// THE APP'S NAVIGATOR, reachable without router context. react-router's `useNavigate` is a hook, and
// the components that need to change the URL in place — the fullscreen door on a sidebar row, the
// back arrow on the fullscreen page — render in unit tests and fixtures with no <Router> above them,
// where the hook throws. The route tree registers its navigate here (routes.tsx, both shells) and
// leaves call there (lib/router.ts re-exports both); with nothing registered (a bare test render) it
// falls back to a document load, which is what the underlying <a href> would have done anyway.
// `viewTransition` rides through to react-router's navigate, which wraps the route swap in
// `document.startViewTransition` where the browser has it and falls back to an instant swap where it
// doesn't. Both halves of the fullscreen door pass it today; react-router re-arms
// it on its own for the browser-Back POP of a pair that transitioned.
export type SpaNavigateOptions = { replace?: boolean; viewTransition?: boolean }

let registeredNavigate: ((path: string, options?: SpaNavigateOptions) => void) | null = null

export function registerNavigate(navigate: ((path: string, options?: SpaNavigateOptions) => void) | null): void {
  registeredNavigate = navigate
}

export function spaNavigate(path: string, options?: SpaNavigateOptions): void {
  if (registeredNavigate) registeredNavigate(path, options)
  else navigate(path, { replace: options?.replace, reason: "a link with no router mounted" })
}

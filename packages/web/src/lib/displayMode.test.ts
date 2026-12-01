import assert from "node:assert/strict"
import test, { afterEach } from "node:test"
import { APP_WINDOW_QUERY, isAppWindow } from "./displayMode.ts"
import { resetMediaQueriesForTest, subscribeMedia } from "./mediaQuery.ts"

// WHICH WINDOWS ARE AN APP WINDOW (lib/displayMode.ts): standalone, window-controls-overlay and minimal-ui
// are an installed app's tabless windows and count; a tab, in the browser's full screen or not, does not.
// `window.matchMedia` is stubbed with a display mode the "browser" is in, which a test can change under a
// page that is already open, as installing the app from its tab does.

type Listener = () => void
let mode = "browser"
const lists: { query: string; listeners: Set<Listener> }[] = []

/** The display modes a query names, answered against `mode`, the way a browser evaluates a media list. */
function matches(query: string): boolean {
  return query.split(",").some((part) => part.trim() === `(display-mode: ${mode})`)
}

function install(): void {
  ;(globalThis as { window?: unknown }).window = {
    matchMedia(query: string) {
      const entry = { query, listeners: new Set<Listener>() }
      lists.push(entry)
      return {
        get matches() { return matches(query) },
        addEventListener: (_: string, listener: Listener) => entry.listeners.add(listener),
        removeEventListener: (_: string, listener: Listener) => entry.listeners.delete(listener),
      }
    },
  }
}

function switchTo(next: string): void {
  mode = next
  for (const entry of lists) for (const listener of entry.listeners) listener()
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window
  resetMediaQueriesForTest()
  lists.length = 0
  mode = "browser"
})

test("an installed app's tabless windows count, and a tab does not, full screen or not", () => {
  install()
  for (const [display, app] of [["standalone", true], ["window-controls-overlay", true], ["minimal-ui", true], ["browser", false], ["fullscreen", false], ["tabbed", false]] as const) {
    resetMediaQueriesForTest()
    mode = display
    assert.equal(isAppWindow(), app, `display-mode: ${display}`)
  }
})

test("the answer follows a page that moves from a tab into an app window and back", () => {
  install()
  assert.equal(isAppWindow(), false)
  let heard = 0
  const stop = subscribeMedia(APP_WINDOW_QUERY, () => heard++)
  switchTo("standalone")
  assert.equal(isAppWindow(), true, "installed from its tab, the page is in a window now")
  assert.equal(heard, 1, "and the subscribers were told")
  switchTo("browser")
  assert.equal(isAppWindow(), false, "'Open in browser' moves it back")
  stop()
  switchTo("standalone")
  assert.equal(heard, 2, "an unsubscribed listener hears nothing more")
  // One MediaQueryList for the query however many ask.
  assert.equal(lists.filter((entry) => entry.query === APP_WINDOW_QUERY).length, 1)
})

test("with no matchMedia at all (a server render, a bare test) it is a tab", () => {
  assert.equal(isAppWindow(), false)
})

import { test } from "node:test"
import assert from "node:assert/strict"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import { holdThreads, markDrawerClosing, openThread, pushDrawer, resolveRoutedThread, showInPane, store } from "../store.ts"
import { forgetDoneHistory, noteBoardKeyframe, setDoneSource } from "./doneHistory.ts"
import { appPushedCurrentEntry, applyLocation, boardThreadHref, isGridAddress, openInPlace, paneThreadHref, primeRoute, queueDestination, questionsHref, routerSettled, startRouter, threadParam, withThreadParam } from "./router.ts"
import { columnsWhenFolded, columnsWithRail, paneProto, paneRailWanted, setPaneFolded, setPaneRailShown } from "./threadPane.ts"
import { labelFilter } from "./labelFilter.ts"

/** No Done thread of these boards has a resting child. */
const NO_CHILDREN = { boardChildren: async () => ({ threads: [] }), put: () => {}, threads: () => [] }

// A stubbed address bar for a URL the router wrote: its path and its query, as the browser splits them.
function at(url: string): Location {
  const query = url.indexOf("?")
  return (query === -1 ? { pathname: url, search: "" } : { pathname: url.slice(0, query), search: url.slice(query) }) as unknown as Location
}

function resetStore(): void {
  store.drawers = []
  store.paneSlug = null
  store.paneQuestions = false
  store.view = "todos"
  store.routeThreadSlug = null
  store.board = null
  paneProto.folded = false
  paneProto.artifacts = "default"
  labelFilter.board = null
  labelFilter.labels = []
}

// A board carrying exactly the fields the routing decision reads.
function boardWith(threads: Array<{ id: string; needsYou?: boolean }>): void {
  store.board = { threads: threads.map((t) => ({ ...t, needsYou: t.needsYou ?? false })) } as unknown as BoardSnapshot
}

// A stubbed page for the router to run in. With `phone` the viewport is a phone's, where a thread is a
// drawer: with an address bar to read, a desktop board shows threads in its one-thread pane instead
// (store.ts paneEnabled).
function mountPage({ phone = false, width }: { phone?: boolean; width?: number } = {}): () => void {
  const globals = globalThis as typeof globalThis & { window?: Window; document?: Document; CSS?: typeof CSS }
  const previous = { window: globals.window, document: globals.document, CSS: globals.CSS }
  globals.CSS = { escape: (value: string) => value } as typeof CSS
  globals.document = {
    querySelector: () => null,
  } as unknown as Document
  globals.window = {
    scrollY: 0,
    scrollTo: () => {},
    clearTimeout: () => {},
    setTimeout: () => 0,
    ...(phone ? { matchMedia: () => ({ matches: true, addEventListener: () => {} }) } : null),
    // A desktop window this wide: a minimum-width query matches up to it, and nothing else does. The
    // queries are lib/breakpoints.ts's, in range syntax (`(width >= 1360px)`).
    ...(width !== undefined
      ? { matchMedia: (query: string) => ({ matches: Number(/width\s*>=\s*(\d+)px/.exec(query)?.[1] ?? Infinity) <= width, addEventListener: () => {} }) }
      : null),
  } as unknown as typeof window
  return () => Object.assign(globals, previous)
}

test("primeRoute parks a direct thread route until the board can settle it", () => {
  resetStore()
  primeRoute("/", "?thread=cold-load")
  // No board yet, so no drawer — deciding blind is what stacked a second panel over a queued
  // thread's card. The slug is held instead, and the address bar stays on it.
  assert.equal(store.routeThreadSlug, "cold-load")
  assert.equal(store.drawers.length, 0)
  assert.equal(store.view, "todos")
})

test("a parked route opens the chat drawer once the board says the thread is not queued", () => {
  resetStore()
  primeRoute("/", "?thread=cold-load")
  boardWith([{ id: "cold-load" }])
  const restore = mountPage()
  try {
    resolveRoutedThread()
  } finally {
    restore()
  }
  assert.deepEqual(
    store.drawers.map(({ kind, slug, routed }) => ({ kind, slug, routed })),
    [{ kind: "thread", slug: "cold-load", routed: true }],
  )
  assert.equal(store.routeThreadSlug, null)
})

test("a queued thread opens in the drawer too where there is no pane", () => {
  resetStore()
  primeRoute("/", "?thread=queued-thread")
  boardWith([{ id: "queued-thread", needsYou: true }])
  const restore = mountPage()
  try {
    resolveRoutedThread()
  } finally {
    restore()
  }
  assert.equal(store.drawers.length, 1)
  assert.equal(store.drawers[0]?.slug, "queued-thread")
})

test("resolveRoutedThread is inert without a board or a parked slug", () => {
  resetStore()
  resolveRoutedThread()
  assert.equal(store.drawers.length, 0)

  primeRoute("/", "?thread=no-board")
  resolveRoutedThread()
  assert.equal(store.routeThreadSlug, "no-board", "a board-less resolve must not consume the parked slug")
  assert.equal(store.drawers.length, 0)
})

test("primeRoute is idempotent for the current direct thread and decodes its slug", () => {
  resetStore()
  primeRoute("/", "?thread=a%20thread")
  primeRoute("/", "?thread=a%20thread")
  assert.equal(store.routeThreadSlug, "a thread")
  assert.equal(store.drawers.length, 0)
})

test("priming the queue unwinds a routed drawer without leaving a phantom", () => {
  resetStore()
  primeRoute("/", "?thread=cold-load")
  boardWith([{ id: "cold-load" }])
  const restore = mountPage()
  try {
    resolveRoutedThread()
  } finally {
    restore()
  }
  assert.equal(store.drawers.length, 1)

  primeRoute("/")
  assert.equal(store.drawers.length, 0)
  assert.equal(store.routeThreadSlug, null)
  assert.equal(store.view, "todos")
})

test("a direct route reopens the closing layer instead of appending a duplicate", () => {
  resetStore()
  boardWith([{ id: "rapid-forward" }])
  const restore = mountPage()
  try {
    primeRoute("/", "?thread=rapid-forward")
    resolveRoutedThread()
    const closingId = store.drawers[0]?.id
    assert.ok(closingId)
    markDrawerClosing(closingId)

    primeRoute("/", "?thread=rapid-forward")
    resolveRoutedThread()
  } finally {
    restore()
  }

  assert.equal(store.drawers.length, 1)
  assert.deepEqual(
    Object.fromEntries(Object.entries(store.drawers[0] ?? {}).filter(([key]) => ["kind", "slug", "routed", "closing"].includes(key))),
    { kind: "thread", slug: "rapid-forward", routed: true },
  )
})

test("landing on a thread already in the stack unwinds above it and parks nothing", () => {
  resetStore()
  boardWith([{ id: "below" }, { id: "above" }])
  const restore = mountPage()
  try {
    primeRoute("/", "?thread=below")
    resolveRoutedThread()
    primeRoute("/", "?thread=above")
    resolveRoutedThread()
  } finally {
    restore()
  }
  // The one-drawer policy replaced `below`, so re-landing on it is a fresh park, not an unwind.
  primeRoute("/", "?thread=above")
  assert.equal(store.routeThreadSlug, null, "the surface it asks for is already up")
  assert.equal(store.drawers.filter((d) => !d.closing).length, 1)
})

test("malformed percent escapes fall back to Queue instead of throwing before mount", () => {
  resetStore()
  primeRoute("/", "?thread=existing")
  // The query decodes leniently: a stray `%` is part of the slug, which then resolves like any other
  // slug the board does not have.
  assert.doesNotThrow(() => primeRoute("/", "?thread=%"))
  assert.equal(store.drawers.length, 0)
  assert.equal(store.routeThreadSlug, "%")
  assert.equal(store.view, "todos")

  assert.doesNotThrow(() => primeRoute("/status/%"))
  assert.equal(store.view, "todos")
  assert.equal(store.routeThreadSlug, null)
})

// `/` is the ALL-PROJECTS GRID since the singleton landed, so the queue could not keep using it as a
// URL: closing the last drawer on the launching project navigated to the project picker.
test("the queue's URL is a board, never the all-projects grid", () => {
  assert.equal(queueDestination("/", "fray"), "/project/fray", "the launching project has a board URL too")
  assert.equal(queueDestination("/", undefined), "/", "no slug yet (pre-restart server / cold boot) — old behaviour")
  // A status list is already a board on either shape and must pass through untouched.
  assert.equal(queueDestination("/status/active", "fray"), "/status/active")
})

// The drawer is the board's URL with `?thread=<slug>` (maintainer 2026-11-07); the thread's own path is
// its full-screen page.
test("a drawer is named by the board URL's thread parameter, and only that parameter changes", () => {
  assert.equal(threadParam("?thread=fix-auth"), "fix-auth")
  assert.equal(threadParam("?scan&thread=a%20thread"), "a thread")
  assert.equal(threadParam("?thread="), null, "an empty value names nothing")
  assert.equal(threadParam(""), null)

  assert.equal(withThreadParam("", "fix-auth"), "?thread=fix-auth")
  assert.equal(withThreadParam("?thread=old", "new"), "?thread=new")
  assert.equal(withThreadParam("?scan=1&thread=old", null), "?scan=1", "another parameter survives a close")
  assert.equal(withThreadParam("?scan=1", "fix-auth"), "?thread=fix-auth&scan=1")
  assert.equal(withThreadParam("", "billing~retry-webhooks"), "?thread=billing~retry-webhooks", "a Console key reads as written")
  assert.equal(withThreadParam("", null), "")

  resetStore()
  store.board = { projectSlug: "reylo", threads: [] } as unknown as BoardSnapshot
  assert.equal(boardThreadHref("brainstorm"), "/project/reylo?thread=brainstorm")
  assert.equal(boardThreadHref("retry-webhooks", "billing"), "/project/billing?thread=retry-webhooks")
  resetStore()
})

test("a drawer over a status list keeps the list's path under it", () => {
  resetStore()
  primeRoute("/status/active", "?thread=cold-load")
  assert.equal(store.view, "status:active")
  assert.equal(store.routeThreadSlug, "cold-load")
  // And closing it leaves the list where it was.
  primeRoute("/status/active", "")
  assert.equal(store.view, "status:active")
  assert.equal(store.routeThreadSlug, null)
  resetStore()
})

// A deep link to a slug THIS project does not have. Since one server started serving every project
// that is usually a thread ANOTHER project has — every pre-singleton bookmark and every agent-written
// thread link names a slug alone — so it must not open an empty sheet over the board.
test("a routed slug this board does not have hands off to the full-screen page's recovery", () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const replaced: string[] = []
  globals.location = { pathname: "/", search: "", replace: (url: string) => replaced.push(url) } as unknown as Location
  try {
    boardWith([{ id: "present" }])
    primeRoute("/", "?thread=lives-elsewhere")
    resolveRoutedThread()
    assert.deepEqual(replaced, ["/thread/lives-elsewhere"], "<MissingThread> + threadLocate relocate from there")
    assert.equal(store.drawers.length, 0, "no empty drawer is opened over the board")

    // A thread this board DOES have is unaffected: it still opens in place, with no navigation.
    replaced.length = 0
    primeRoute("/", "?thread=present")
    resolveRoutedThread()
    assert.deepEqual(replaced, [])
    assert.equal(store.drawers.length, 1)
    assert.equal(store.drawers[0].slug, "present")
  } finally {
    globals.location = previous
  }
})

// THE SAME LINK ON A BOARD THAT HOLDS ONLY ITS NEWEST DONE THREADS (lib/doneHistory.ts). The slug may be
// an older Done thread the server still has, so it stays parked while the server is asked: an older
// thread of this project then opens in place, and a slug the server has not either goes to the same
// relocation as above. Settled at once, it opened a drawer that ended on its own "not found in this
// project", never asking which project has the thread (Pullfrog on #224).
test("on a windowed board a routed slug waits for the server: an older thread opens here, a miss relocates", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const replaced: string[] = []
  globals.location = { pathname: "/", search: "", replace: (url: string) => replaced.push(url) } as unknown as Location
  const older = { id: "older-done", kind: "session", state: "archived", runtime: "exited", needsYou: false, dependsOn: [] } as unknown as ThreadView
  setDoneSource("", {
    ...NO_CHILDREN,
    boardDone: async () => ({ threads: [] }),
    boardThreads: async ({ slugs }) => ({ threads: slugs.includes(older.id) ? [older] : [] }),
    hold: (threads) => void holdThreads(threads),
    key: (slug) => slug,
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  try {
    boardWith([{ id: "present" }])
    noteBoardKeyframe("", { ...store.board!, olderDone: { before: { at: 1, id: "x" }, count: 5 } })

    primeRoute("/", "?thread=lives-elsewhere")
    resolveRoutedThread()
    assert.equal(store.routeThreadSlug, "lives-elsewhere", "parked while the server is asked")
    assert.equal(store.drawers.length, 0, "no drawer on a loader that might end in a dead end")
    await settle()
    assert.deepEqual(replaced, ["/thread/lives-elsewhere"], "the server has none: <MissingThread> + threadLocate relocate")
    assert.equal(store.drawers.length, 0)

    replaced.length = 0
    primeRoute("/", "?thread=older-done")
    resolveRoutedThread()
    await settle()
    assert.deepEqual(replaced, [], "an older thread of this project is not relocated")
    assert.equal(store.drawers.length, 1)
    assert.equal(store.drawers[0].slug, "older-done")
    assert.equal(store.routeThreadSlug, null)
  } finally {
    globals.location = previous
    forgetDoneHistory()
  }
})

// On a phone the fullscreen door clears the drawer stack and navigates to `/thread/<slug>` in one tick;
// valtio delivers the store notification a microtask later, when the address bar already names the
// fullscreen page. The board's store→URL sync must leave that URL alone — it pulled the page straight
// back to the board before the guard (live, 2026-08-28). A desktop's thread path is the board's own.
test("the store→URL sync never writes over a phone's fullscreen page", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const navigated: string[] = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  const restore = mountPage({ phone: true })
  try {
    globals.location = { pathname: "/thread/focus", search: "" } as unknown as Location
    const stop = startRouter((path) => navigated.push(path))
    store.drawers = [{ id: 1, kind: "thread", slug: "focus" } as never]
    await settle()
    store.drawers = []
    await settle()
    stop()
    assert.deepEqual(navigated, [] as string[], "no write while the address bar names a full-screen page")

    // CONTROL — the same writes on the board DO drive the URL, so the guard is the only difference.
    globals.location = { pathname: "/project/demo", search: "" } as unknown as Location
    const stopBoard = startRouter((path) => navigated.push(path))
    store.drawers = [{ id: 2, kind: "thread", slug: "focus" } as never]
    await settle()
    stopBoard()
    assert.deepEqual(navigated, ["/project/demo?thread=focus"])
  } finally {
    restore()
    globals.location = previous
    resetStore()
  }
})

// BACK IS THE ADDRESS BAR'S BEFORE IT IS THE STORE'S. The router hands a popped location to the store a
// render later (applyLocation), and on the Console that render took most of a second. A store write in
// between read the thread the store still showed against an address without it, took that for the
// thread OPENING, and pushed it back: Back from a Done thread reopened it (2026-12-03).
for (const where of [{ name: "a phone's drawer", phone: true }, { name: "a desktop's pane", width: 1440 }]) {
  test(`a store write between Back and the store catching up does not reopen the thread (${where.name})`, async () => {
    resetStore()
    const globals = globalThis as typeof globalThis & { location?: Location }
    const previous = globals.location
    const writes: string[] = []
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
    globals.location = at("/console/status/archived?thread=alpha~done")
    const restore = mountPage(where)
    const stop = startRouter((path) => {
      writes.push(path)
      globals.location = at(path)
    })
    try {
      if (where.phone) store.drawers = [{ id: 1, kind: "thread", slug: "alpha~done" } as never]
      else store.paneSlug = "alpha~done"
      await settle()
      assert.deepEqual(writes, [] as string[], "the address already names the open thread")

      // Back: the address bar has moved, the store has not heard yet, and a board delta lands.
      globals.location = at("/console/status/archived")
      store.board = { threads: [] } as unknown as BoardSnapshot
      await settle()
      assert.deepEqual(writes, [] as string[], "nothing written while the store is behind the address bar")

      // The route tree catches the store up: the thread closes, and the address stays where Back put it.
      applyLocation("/console/status/archived", "")
      await settle()
      assert.deepEqual(writes, [] as string[], "Back stays Back")
      assert.equal(store.paneSlug, null)
      assert.deepEqual(store.drawers, [])

      // CONTROL: once caught up, the store drives the address again.
      if (where.phone) store.drawers = [{ id: 2, kind: "thread", slug: "alpha~next" } as never]
      else store.paneSlug = "alpha~next"
      await settle()
      assert.deepEqual(writes, ["/console/status/archived?thread=alpha~next"])
    } finally {
      stop()
      restore()
      globals.location = previous
      resetStore()
    }
  })
}

// A BACK THAT NO RENDER SHOWS. react-router renders a location in a transition, so Back pressed before a
// thread's `?thread=` had rendered folds both into one render of the address the page already showed: the
// route tree sees no new path or query and applies nothing, while the store, which opened the thread
// before the address named it, still has it open. routerSettled is the router telling the store anyway.
test("Back that lands on the address the page already showed closes the thread the store opened", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const writes: string[] = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  globals.location = at("/console/status/archived")
  const restore = mountPage({ phone: true })
  const stop = startRouter((path) => {
    writes.push(path)
    globals.location = at(path)
  })
  try {
    // A row opens its thread: the store first, then the sync names it in the address.
    store.drawers = [{ id: 1, kind: "thread", slug: "alpha~done" } as never]
    await settle()
    assert.deepEqual(writes, ["/console/status/archived?thread=alpha~done"])
    // The router settling on the sync's own write is the address the store already shows: left alone.
    routerSettled("/console/status/archived", "?thread=alpha~done")
    assert.equal(store.drawers.length, 1, "the sync's own push changes nothing")

    // Back, before the route tree rendered `?thread=`: the router is back on the page's own address.
    globals.location = at("/console/status/archived")
    routerSettled("/console/status/archived", "")
    await settle()
    assert.deepEqual(store.drawers, [], "the thread Back closed is closed")
    assert.deepEqual(writes, ["/console/status/archived?thread=alpha~done"], "and nothing pushed it back")

    // A landing on a NEW address is the route tree's to apply when it renders it: routerSettled leaves it alone.
    store.drawers = [{ id: 2, kind: "thread", slug: "alpha~next" } as never]
    await settle()
    globals.location = at("/console")
    routerSettled("/console", "")
    assert.equal(store.drawers.length, 1, "left for the render that will show /console")
  } finally {
    stop()
    restore()
    globals.location = previous
    resetStore()
  }
})

// THE TRIAGE LOOP'S IN-PLACE OPENING (lib/mobileTriage `leaveFiledThread`) replaces the filed thread's entry
// once, and only the opening it was asked for. One the sync skips must not leave it armed: the next time the
// operator opened that thread from the board, its entry would replace the board's, and Back would leave Frizz.
test("openInPlace replaces one opening, and does not outlive an opening the sync skipped", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const writes: string[] = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  globals.location = at("/project/demo?thread=filed")
  const restore = mountPage({ phone: true })
  const stop = startRouter((path, { replace }) => {
    writes.push(`${replace ? "replace" : "push"} ${path}`)
    globals.location = at(path)
  })
  try {
    store.drawers = [{ id: 1, kind: "thread", slug: "filed" } as never]
    await settle()
    openInPlace("next")
    store.drawers = [{ id: 2, kind: "thread", slug: "next" } as never]
    await settle()
    store.drawers = [{ id: 3, kind: "thread", slug: "after" } as never]
    await settle()
    assert.deepEqual(writes, ["replace /project/demo?thread=next", "push /project/demo?thread=after"])

    // A drawer over a thread's own page: the sync writes nothing there, so the opening never spends it.
    writes.length = 0
    globals.location = at("/thread/page")
    openInPlace("again")
    store.drawers = [{ id: 4, kind: "thread", slug: "again" } as never]
    await settle()
    assert.deepEqual(writes, [] as string[])
    globals.location = at("/project/demo")
    applyLocation("/project/demo", "")
    await settle()
    store.drawers = [{ id: 5, kind: "thread", slug: "again" } as never]
    await settle()
    assert.deepEqual(writes, ["push /project/demo?thread=again"], "opened later from the board, it pushes")
  } finally {
    stop()
    restore()
    globals.location = previous
    resetStore()
  }
})

test("isGridAddress is `/` with any query but ?thread=", () => {
  assert.equal(isGridAddress("/", ""), true)
  assert.equal(isGridAddress("/", "?home=projects"), true)
  assert.equal(isGridAddress("/", "?add=%2Ftmp%2Fx"), true)
  assert.equal(isGridAddress("/", "?unknown=gone"), true)
  assert.equal(isGridAddress("/", "?thread=focus"), false, "the launching project's board")
  assert.equal(isGridAddress("/project/demo", ""), false)
  assert.equal(isGridAddress("/console", ""), false)
  assert.equal(isGridAddress("/status/todos", ""), false)
})

// THE GRID'S ADDRESS IS NO BOARD'S (isGridAddress), so a board still mounted as the page leaves it must not
// write its own address back. A store write in that window (a toast) turned the house's `/?home=projects`
// into the board's own path.
test("the store→URL sync never writes over a bare /, and still writes the launching board's /?thread=", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const navigated: string[] = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  const restore = mountPage()
  try {
    globals.location = { pathname: "/", search: "" } as unknown as Location
    store.board = { projectSlug: "demo", threads: [] } as unknown as BoardSnapshot
    const stop = startRouter((path) => navigated.push(path))
    store.view = "todos"
    store.drawers = []
    await settle()
    stop()
    assert.deepEqual(navigated, [] as string[], "no write while the address bar says `/`")

    // CONTROL — the launching project's board at `/?thread=` is still a board, and its writes still land.
    globals.location = { pathname: "/", search: "?thread=focus" } as unknown as Location
    const stopBoard = startRouter((path) => navigated.push(path))
    store.board = { projectSlug: "demo", threads: [{ id: "focus", needsYou: false }] } as unknown as BoardSnapshot
    await settle()
    stopBoard()
    assert.equal(navigated.length, 1, "the board's own address written")
    assert.match(navigated[0], /^\/project\/demo/, "with its project's prefix")
  } finally {
    restore()
    globals.location = previous
    resetStore()
  }
})

// THE PANE'S LAYOUT IS IN THE ADDRESS (maintainer 2026-11-11). On a desktop the thread's own path is that
// thread full screen in the pane — every full-screen link from before keeps opening the view people read
// threads in — and `artifacts=` records a choice about the rail that differs from the window's own.
test("a desktop reads a thread's own path as the pane full screen, and the query's rail choice", () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  globals.location = at("/project/demo/thread/focus/full?artifacts=hidden")
  const restore = mountPage({ width: 1440 })
  try {
    primeRoute("/project/demo/thread/focus/full", "?artifacts=hidden")
    assert.equal(store.routeThreadSlug, "focus", "parked for the board, as a query's thread is")
    assert.equal(paneProto.folded, true, "the sidebar put away")
    assert.equal(paneProto.artifacts, "hidden")
    boardWith([{ id: "focus" }])
    resolveRoutedThread()
    assert.equal(store.paneSlug, "focus", "in the pane, not a drawer")
    assert.equal(store.drawers.length, 0)

    primeRoute("/project/demo", "?thread=focus")
    assert.equal(paneProto.folded, false, "the query is the thread beside the sidebar")
    assert.equal(paneProto.artifacts, "default", "and no parameter is the window's own choice")

    // With no thread named there is nothing to lay out, so the choices wait for the next thread.
    paneProto.folded = true
    primeRoute("/project/demo", "")
    assert.equal(paneProto.folded, true)
  } finally {
    restore()
    globals.location = previous
    resetStore()
  }
})

test("putting the sidebar or the rail away moves the address and replaces the entry", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const writes: Array<{ path: string; replace: boolean }> = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  globals.location = at("/project/demo?thread=focus")
  const restore = mountPage({ width: 1440 })
  const stop = startRouter((path, { replace }) => {
    writes.push({ path, replace })
    globals.location = at(path)
  })
  try {
    store.paneSlug = "focus"
    await settle()
    assert.deepEqual(writes, [], "the address already says it")

    setPaneFolded(true)
    await settle()
    setPaneRailShown(false)
    await settle()
    setPaneFolded(false)
    await settle()
    setPaneRailShown(true)
    await settle()
    assert.deepEqual(writes, [
      { path: "/project/demo/thread/focus", replace: true },
      { path: "/project/demo/thread/focus?artifacts=hidden", replace: true },
      { path: "/project/demo?thread=focus&artifacts=hidden", replace: true },
      { path: "/project/demo?thread=focus", replace: true },
    ])

    // Another thread full screen is a thread opening: pushed, at its own path.
    writes.length = 0
    setPaneFolded(true)
    await settle()
    store.paneSlug = "other"
    await settle()
    assert.deepEqual(writes, [
      { path: "/project/demo/thread/focus", replace: true },
      { path: "/project/demo/thread/other", replace: false },
    ])
  } finally {
    stop()
    restore()
    globals.location = previous
    resetStore()
  }
})

// "the stuff like the sidebar visibility should be like tracked in the URL" (maintainer 2026-12-08), and the
// sidebar's label filter is that kind of view state (lib/labelFilter.ts).
test("the sidebar's label filter is in the address, rides along on its board, and Back reads it from the address", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const writes: Array<{ path: string; replace: boolean }> = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  globals.location = at("/project/demo?thread=focus")
  const restore = mountPage({ width: 1440 })
  const stop = startRouter((path, { replace }) => {
    writes.push({ path, replace })
    globals.location = at(path)
  })
  // The route tree landing on an address: how it came is what the filter reads.
  const land = (url: string, popped: boolean) => {
    globals.location = at(url)
    applyLocation(globals.location.pathname, globals.location.search, popped)
  }
  try {
    store.paneSlug = "focus"
    await settle()
    assert.deepEqual(writes, [])

    // Filtering replaces the entry, the comma and a label's space spelled as a link would.
    labelFilter.labels = ["bug", "needs review"]
    await settle()
    assert.deepEqual(writes, [{ path: "/project/demo?thread=focus&labels=bug,needs%20review", replace: true }])

    // A row's link names the thread alone. The filter stays and goes back onto the address.
    writes.length = 0
    land("/project/demo?thread=other", false)
    await settle()
    assert.deepEqual([...labelFilter.labels], ["bug", "needs review"])
    assert.deepEqual(writes, [{ path: "/project/demo?thread=other&labels=bug,needs%20review", replace: true }])

    // Back to an entry from before the filter: the address is the board unfiltered, and nothing is written.
    writes.length = 0
    land("/project/demo?thread=focus", true)
    await settle()
    assert.deepEqual([...labelFilter.labels], [])
    assert.deepEqual(writes, [])

    // Forward, and a reload of a copied link, read it back.
    land("/project/demo?thread=other&labels=bug,needs%20review", true)
    await settle()
    assert.deepEqual([...labelFilter.labels], ["bug", "needs review"])
    assert.deepEqual(writes, [])

    // Another board's labels are its own: moving there leaves the filter behind.
    land("/project/elsewhere", false)
    await settle()
    assert.deepEqual([...labelFilter.labels], [])
    assert.deepEqual(writes, [])
  } finally {
    stop()
    restore()
    globals.location = previous
    resetStore()
  }
})

// "the artifact sidebar should be visible on the screens that can support it by default. On the others, it
// should not be. When somebody clicks the button to show the artifact sidebar, it should also hide the
// regular sidebar if the screen is not big enough to include both" (maintainer 2026-11-11).
test("on a window too narrow for both, showing the rail puts the sidebar away and bringing it back puts the rail away", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const writes: string[] = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  globals.location = at("/project/demo?thread=focus")
  const restore = mountPage({ width: 1280 })
  const stop = startRouter((path) => {
    writes.push(path)
    globals.location = at(path)
  })
  try {
    store.paneSlug = "focus"
    setPaneRailShown(true)
    await settle()
    // Full screen shows the rail by itself, so the address needs no choice to say so.
    assert.deepEqual({ folded: paneProto.folded, artifacts: paneProto.artifacts }, { folded: true, artifacts: "default" })
    setPaneFolded(false)
    await settle()
    assert.deepEqual({ folded: paneProto.folded, artifacts: paneProto.artifacts }, { folded: false, artifacts: "default" })
    assert.deepEqual(writes, ["/project/demo/thread/focus", "/project/demo?thread=focus"])

    // Full screen, the rail put away is the reader's choice, and leaves the sidebar where it is.
    setPaneFolded(true)
    setPaneRailShown(false)
    await settle()
    assert.deepEqual({ folded: paneProto.folded, artifacts: paneProto.artifacts }, { folded: true, artifacts: "hidden" })
    assert.equal(paneRailWanted(paneProto.artifacts, false, true), false)
  } finally {
    stop()
    restore()
    globals.location = previous
    resetStore()
  }
})

// A column control is a link (lib/paneHref.ts), and ⌘-click must open what a click leaves in the address bar:
// at each width, from each layout, with the page's other choices along.
test("a column control's link is the address its click leaves", async () => {
  for (const width of [1440, 1280]) {
    resetStore()
    const globals = globalThis as typeof globalThis & { location?: Location }
    const previous = globals.location
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
    globals.location = at("/project/demo?thread=focus&projects=hidden")
    const restore = mountPage({ width })
    const stop = startRouter((path) => { globals.location = at(path) })
    try {
      store.paneSlug = "focus"
      await settle()
      const seen = new Set<string>()
      const steps = [
        ["fold", true], ["rail", false], ["fold", false], ["rail", true], ["fold", true], ["rail", false], ["rail", true], ["fold", false], ["rail", false],
      ] as const
      for (const [control, next] of steps) {
        const href = paneThreadHref("focus", control === "fold" ? columnsWhenFolded(next) : columnsWithRail(next))
        if (control === "fold") setPaneFolded(next)
        else setPaneRailShown(next)
        await settle()
        const { pathname, search } = globals.location!
        assert.equal(`${pathname}${search}`, href, `${width}px: ${control} ${next}`)
        assert.match(search, /projects=hidden/, "the project rail's choice rides along")
        seen.add(href)
      }
      assert.ok(seen.size >= 3, `${width}px: the steps walked more than one layout: ${[...seen].join(" ")}`)
    } finally {
      stop()
      restore()
      globals.location = previous
      resetStore()
    }
  }
})

// "when someone fullscreens a thread it should always show artifacts" (maintainer 2026-11-30).
test("full screen shows the rail at every width, whatever was chosen about it beside the sidebar", async () => {
  for (const width of [1440, 1280]) {
    resetStore()
    const globals = globalThis as typeof globalThis & { location?: Location }
    const previous = globals.location
    const writes: string[] = []
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
    globals.location = at("/project/demo?thread=focus")
    const restore = mountPage({ width })
    const stop = startRouter((path) => {
      writes.push(path)
      globals.location = at(path)
    })
    try {
      store.paneSlug = "focus"
      // Beside the sidebar the rail stands only where the three columns fit.
      assert.equal(paneRailWanted(paneProto.artifacts, width >= 1360, false), width >= 1360, `${width}px beside the sidebar`)
      if (width >= 1360) {
        setPaneRailShown(false)
        await settle()
        assert.equal(paneProto.artifacts, "hidden", `${width}px: put away beside the sidebar`)
      }
      setPaneFolded(true)
      await settle()
      assert.equal(paneProto.artifacts, "default", `${width}px: entering full screen drops the choice`)
      assert.equal(paneRailWanted(paneProto.artifacts, width >= 1360, true), true, `${width}px full screen shows the rail`)
      assert.equal(writes.at(-1), "/project/demo/thread/focus", `${width}px: and the address needs no choice to say so`)

      // A reload of a full-screen address the reader put the rail away on keeps it away.
      setPaneRailShown(false)
      await settle()
      assert.equal(writes.at(-1), "/project/demo/thread/focus?artifacts=hidden")
      primeRoute("/project/demo/thread/focus", "?artifacts=hidden")
      assert.equal(paneRailWanted(paneProto.artifacts, width >= 1360, true), false, `${width}px: hidden on reload`)
    } finally {
      stop()
      restore()
      globals.location = previous
      resetStore()
    }
  }
})

test("a thread this board does not have, at its own path, stays there for the pane to go looking", () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const replaced: string[] = []
  globals.location = { pathname: "/project/demo/thread/lives-elsewhere", search: "", replace: (url: string) => replaced.push(url) } as unknown as Location
  const restore = mountPage({ width: 1440 })
  try {
    boardWith([{ id: "present" }])
    primeRoute()
    resolveRoutedThread()
    assert.deepEqual(replaced, [], "sent to its own address again, the page would reload forever")
    assert.equal(store.paneSlug, "lives-elsewhere", "the pane draws MissingThread, which asks threadLocate")
  } finally {
    restore()
    globals.location = previous
    resetStore()
  }
})

// The launching project's unprefixed drawer, `/?thread=<slug>`, takes its `/project/<slug>` prefix once
// the board names the slug. That is the same thread at its canonical address, not a thread opening, so
// it must not leave the unprefixed entry behind for Back to land on.
test("the unprefixed drawer address takes its project prefix without a history entry", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const writes: Array<{ path: string; replace: boolean }> = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  globals.location = at("/?thread=cold-load")
  const stop = startRouter((path, { replace }) => {
    writes.push({ path, replace })
    globals.location = at(path)
  })
  const restore = mountPage()
  try {
    store.board = { projectSlug: "fray", threads: [{ id: "cold-load", needsYou: false }] } as unknown as BoardSnapshot
    resolveRoutedThread()
    await settle()
    assert.deepEqual(writes, [{ path: "/project/fray?thread=cold-load", replace: true }])
    // CONTROL — another thread from there IS an opening, and pushes.
    writes.length = 0
    pushDrawer("thread", "other")
    await settle()
    assert.deepEqual(writes, [{ path: "/project/fray?thread=other", replace: false }])
  } finally {
    stop()
    restore()
    globals.location = previous
    resetStore()
  }
})

// Back after a LATERAL move — thread A, then a transcript link or a sidebar row to thread B. The
// one-drawer policy replaced A with B, so Back lands on A's entry with A gone and B still on top. The
// router used to park A and leave B up, and the store→URL sync then pushed B's URL over A's (and
// settling A pushed A's over that): every Back press grew the history by two and flipped between the
// threads, on the phone and the desktop alike. Back must be a pure pop: no write, and A on top. (The
// desktop board's pane has the same rule, in the test below this one.) The board is a project's path:
// a bare `/` is the grid's (isGridAddress), and the store→URL sync leaves it alone.
test("Back onto a thread a lateral move replaced pops without writing history", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const writes: Array<{ path: string; replace: boolean }> = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  globals.location = { pathname: "/project/demo", search: "" } as unknown as Location
  const stop = startRouter((path, { replace }) => {
    writes.push({ path, replace })
    globals.location = at(path)
  })
  const restore = mountPage({ phone: true })
  try {
    boardWith([{ id: "thread-a" }, { id: "thread-b" }])
    pushDrawer("thread", "thread-a")
    await settle()
    pushDrawer("thread", "thread-b")
    await settle()
    assert.deepEqual(writes, [{ path: "/project/demo?thread=thread-a", replace: false }, { path: "/project/demo?thread=thread-b", replace: false }])
    assert.deepEqual(store.drawers.map((d) => d.slug), ["thread-b"], "the lateral move replaced A")

    // Back: the browser is already on A's entry; the route tree applies it (routes.tsx useRouteToStore),
    // then App settles the parked slug once the board is there (resolveRoutedThread).
    writes.length = 0
    globals.location = { pathname: "/project/demo", search: "?thread=thread-a" } as unknown as Location
    primeRoute("/project/demo", "?thread=thread-a")
    await settle()
    resolveRoutedThread()
    await settle()
    assert.deepEqual(writes, [], "Back pushes nothing — it was a pop")
    assert.deepEqual(store.drawers.filter((d) => !d.closing).map((d) => d.slug), ["thread-a"])

    // And the next Back reaches the board, again without a write.
    globals.location = { pathname: "/project/demo", search: "" } as unknown as Location
    primeRoute("/project/demo")
    await settle()
    assert.deepEqual(writes, [])
    assert.equal(store.drawers.filter((d) => !d.closing).length, 0)
  } finally {
    stop()
    restore()
    globals.location = previous
    resetStore()
  }
})

test("a desktop child row keeps the pane underneath through URL sync, Escape and Back", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  globals.location = at("/project/demo?thread=parent")
  const restore = mountPage({ width: 1440 })
  const writes: string[] = []
  const stop = startRouter((path, { replace }) => {
    writes.push(`${replace ? "replace" : "push"} ${path}`)
    globals.location = at(path)
    applyLocation(location.pathname, location.search)
  })
  try {
    boardWith([{ id: "parent" }, { id: "child" }])
    resolveRoutedThread()
    openThread("child", { drillIn: true })
    await Promise.resolve()
    assert.equal(store.paneSlug, "parent")
    assert.deepEqual(store.drawers.map((d) => d.slug), ["child"])
    markDrawerClosing(store.drawers[0]!.id)
    await Promise.resolve()
    assert.deepEqual(writes, ["push /project/demo?thread=child", "replace /project/demo?thread=parent"])
    assert.equal(store.paneSlug, "parent")

    openThread("child", { drillIn: true })
    await Promise.resolve()
    globals.location = at("/project/demo?thread=parent")
    primeRoute()
    assert.equal(store.drawers.length, 0)
    assert.equal(store.paneSlug, "parent")

    openThread("child")
    assert.equal(store.paneSlug, "child", "ordinary navigation still uses the pane")
    openThread("child", { drillIn: true })
    assert.equal(store.drawers.length, 0, "no duplicate over a direct link")
  } finally {
    stop()
    restore()
    globals.location = previous
    resetStore()
  }
})

// THE ONE-THREAD PANE keeps the same rule on a desktop board: each thread a row or a link brings up is a
// history entry, and Back is a pure pop onto the thread before it, then onto the board.
test("in the board's pane, Back onto the thread before pops without writing history", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const writes: Array<{ path: string; replace: boolean }> = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  globals.location = { pathname: "/project/demo", search: "" } as unknown as Location
  const stop = startRouter((path, { replace }) => {
    writes.push({ path, replace })
    globals.location = at(path)
  })
  const restore = mountPage()
  try {
    boardWith([{ id: "thread-a" }, { id: "queued-b", needsYou: true }])
    pushDrawer("thread", "thread-a")
    await settle()
    openThread("queued-b")
    await settle()
    assert.equal(store.drawers.length, 0, "the pane, not a drawer")
    assert.equal(store.paneSlug, "queued-b")
    assert.deepEqual(writes, [{ path: "/project/demo?thread=thread-a", replace: false }, { path: "/project/demo?thread=queued-b", replace: false }])

    writes.length = 0
    globals.location = { pathname: "/project/demo", search: "?thread=thread-a" } as unknown as Location
    primeRoute("/project/demo", "?thread=thread-a")
    await settle()
    resolveRoutedThread()
    await settle()
    assert.deepEqual(writes, [], "Back pushes nothing — it was a pop")
    assert.equal(store.paneSlug, "thread-a")

    globals.location = { pathname: "/project/demo", search: "" } as unknown as Location
    primeRoute("/project/demo")
    await settle()
    assert.deepEqual(writes, [])
    assert.equal(store.paneSlug, null, "the board, with the pane offering the first item")
  } finally {
    stop()
    restore()
    globals.location = previous
    resetStore()
  }
})

// The phone thread header's ← pops history only when the entry under the thread is ours. react-router
// numbers its entries from 0 at document load, so 0 (or no router state at all) is a cold link.
test("appPushedCurrentEntry: only an entry the router pushed above the document's first counts", () => {
  assert.equal(appPushedCurrentEntry({ usr: null, key: "a", idx: 1 }), true)
  assert.equal(appPushedCurrentEntry({ usr: null, key: "b", idx: 4, frizzLayer: 9 }), true)
  assert.equal(appPushedCurrentEntry({ idx: 0 }), false)
  assert.equal(appPushedCurrentEntry({ usr: null, key: "c" }), false)
  assert.equal(appPushedCurrentEntry(null), false)
  assert.equal(appPushedCurrentEntry("not-an-object"), false)
})

// THE QUESTIONS VIEW IS AN ADDRESS (lib/router.ts QUESTIONS_PATH): `/questions` under a board puts every open
// question in its pane, opening a thread from it pushes the thread's own address, and Back is the feed again.
test("the questions view is the board's /questions address, a thread opens over it and Back returns to it", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const writes: Array<[string, boolean]> = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  globals.location = at("/project/acme/questions")
  const restore = mountPage({ width: 1440 })
  const stop = startRouter((path, { replace }) => {
    writes.push([path, replace])
    globals.location = at(path)
  })
  try {
    assert.equal(store.paneQuestions, true, "the address is the questions view")
    assert.equal(store.view, "todos", "on the board, where the pane is")
    assert.equal(questionsHref(), "/project/acme/questions")

    // A thread opened from the feed leaves it: the thread's address is pushed, so Back has the feed under it.
    showInPane("billing")
    await settle()
    assert.equal(store.paneQuestions, false)
    assert.deepEqual(writes, [["/project/acme?thread=billing", false]])

    // Back.
    globals.location = at("/project/acme/questions")
    applyLocation("/project/acme/questions", "")
    await settle()
    assert.equal(store.paneQuestions, true)
    assert.equal(store.paneSlug, null)
    assert.deepEqual(writes, [["/project/acme?thread=billing", false]], "Back stays Back")

    // CONTROL: any other address of the board is not the questions view.
    applyLocation("/project/acme", "")
    assert.equal(store.paneQuestions, false)
  } finally {
    stop()
    restore()
    globals.location = previous
    resetStore()
  }
})

test("on the unprefixed launching project the questions view takes its project's prefix once the board names it", async () => {
  resetStore()
  const globals = globalThis as typeof globalThis & { location?: Location }
  const previous = globals.location
  const writes: string[] = []
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  globals.location = at("/questions")
  const restore = mountPage({ width: 1440 })
  const stop = startRouter((path) => {
    writes.push(path)
    globals.location = at(path)
  })
  try {
    assert.equal(store.paneQuestions, true)
    store.board = { projectSlug: "acme", threads: [] } as unknown as BoardSnapshot
    await settle()
    assert.deepEqual(writes, ["/project/acme/questions"])
    assert.equal(questionsHref(), "/project/acme/questions")
    // A link names the address its click lands on, the page's label filter included, so a new tab keeps it.
    labelFilter.labels = ["infra", "ops"]
    assert.equal(questionsHref(), "/project/acme/questions?labels=infra,ops")
  } finally {
    stop()
    restore()
    globals.location = previous
    resetStore()
  }
})

import assert from "node:assert/strict"
import { test } from "node:test"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"

/** No Done thread of these boards has a resting child. */
const NO_CHILDREN = { boardChildren: async () => ({ threads: [] }), put: () => {}, threads: () => [] }

// ON THE CONSOLE, A LINK TO AN OLDER DONE THREAD OPENS IN PLACE. Each project's board holds only its newest
// Done threads (lib/doneHistory.ts), so asking the merged board alone sent a plain click on such a link out
// of the Console to the project's own page (Pullfrog on #224). A thread the server has said is not there
// still goes to the browser, as does any link the Console has no board for.

test("a Console click on a thread its project's board left out opens it in place; a known miss is left to the browser", async () => {
  const globals = globalThis as Record<string, unknown>
  const saved = Object.fromEntries(["location", "window", "document", "Element"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]))
  let handler: ((event: MouseEvent) => void) | null = null
  class FakeElement {
    constructor(private readonly anchor: unknown) {}
    closest(selector: string) {
      return selector.startsWith("a[") ? this.anchor : null
    }
  }
  const define = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  define("location", { pathname: "/console", search: "", hash: "", origin: "http://127.0.0.1:1" })
  define("window", { location: globals.location, frizzNavigate: () => true, matchMedia: () => ({ matches: true, addEventListener: () => {} }), setTimeout, clearTimeout, scrollY: 0, scrollTo: () => {} })
  define("document", { addEventListener: (_: string, h: (event: MouseEvent) => void) => (handler = h), removeEventListener: () => {}, querySelector: () => null })
  define("Element", FakeElement)
  try {
    const { installThreadLinkInterceptor } = await import("./thread-links.ts")
    const { store } = await import("../store.ts")
    const { forgetDoneHistory, noteBoardKeyframe, setDoneSource, doneHistory } = await import("./doneHistory.ts")
    const board = { projectDir: "", projectName: "All", projectLabel: "All", errors: [], warnings: [], threads: [{ id: "nub~recent", dependsOn: [] } as unknown as ThreadView] } as BoardSnapshot
    store.board = board
    setDoneSource("nub", { ...NO_CHILDREN, boardDone: async () => ({ threads: [] }), boardThreads: async () => ({ threads: [] }), hold: () => {}, key: (slug) => `nub~${slug}` })
    noteBoardKeyframe("nub", { ...board, threads: [], olderDone: { before: { at: 1, id: "x" }, count: 3 } })
    installThreadLinkInterceptor()
    const click = (href: string) => {
      let prevented = false
      const anchor = { getAttribute: () => href, closest: () => null }
      handler!({ button: 0, target: new FakeElement(anchor), preventDefault: () => (prevented = true), stopPropagation: () => {} } as unknown as MouseEvent)
      return prevented
    }
    assert.equal(click("/project/nub/thread/older-done"), true, "an older Done thread opens here")
    doneHistory.lookups["nub~gone"] = "missing"
    assert.equal(click("/project/nub/thread/gone"), false, "the server has said it is not there")
    assert.equal(click("/project/elsewhere/thread/x"), false, "no board on the Console for that project")
    await new Promise((resolve) => setTimeout(resolve, 0)) // the taken click's answer, before the stubs go
    forgetDoneHistory()
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

// A FIRST CLICK, WHILE THE SOURCE BOARD IS WINDOWED, ON A SLUG ANOTHER PROJECT OWNS. A worker's link names
// a thread of its own project, so the Console cannot tell an older Done thread of that project from a
// thread that lives somewhere else until it asks. Opened at once, the second dead-ended at the drawer's
// "Thread unavailable" and the link's own recovery (its project's full page, whose MissingThread asks
// which project has the slug) never ran (Pullfrog on #224). The click now waits on the answer: a hit opens
// here, and a miss follows the link's own href.
test("a Console click the windowed board cannot place yet asks first: a hit opens in place, a miss follows the href", async () => {
  const globals = globalThis as Record<string, unknown>
  const saved = Object.fromEntries(["location", "window", "document", "Element"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]))
  let handler: ((event: MouseEvent) => void) | null = null
  const navigations: string[] = []
  class FakeElement {
    constructor(private readonly anchor: unknown) {}
    closest(selector: string) {
      return selector.startsWith("a[") ? this.anchor : null
    }
  }
  const define = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  define("location", { pathname: "/console", search: "", hash: "", origin: "http://127.0.0.1:1" })
  define("window", {
    location: globals.location,
    frizzNavigate: (to: string | null) => (navigations.push(String(to)), true),
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    setTimeout,
    clearTimeout,
    scrollY: 0,
    scrollTo: () => {},
  })
  define("document", { addEventListener: (_: string, h: (event: MouseEvent) => void) => (handler = h), removeEventListener: () => {}, querySelector: () => null })
  define("Element", FakeElement)
  try {
    const { installThreadLinkInterceptor } = await import("./thread-links.ts")
    const { store } = await import("../store.ts")
    const { forgetDoneHistory, noteBoardKeyframe, setDoneSource } = await import("./doneHistory.ts")
    const board = { projectDir: "", projectName: "All", projectLabel: "All", errors: [], warnings: [], threads: [{ id: "nub~recent", dependsOn: [] } as unknown as ThreadView] } as BoardSnapshot
    store.board = board
    store.drawers = []
    store.paneSlug = null
    const asked: string[][] = []
    setDoneSource("nub", {
      ...NO_CHILDREN,
      boardDone: async () => ({ threads: [] }),
      // The server holds `older-hit` past the window; `lives-elsewhere` belongs to another project.
      boardThreads: async ({ slugs }) => {
        asked.push(slugs)
        return { threads: slugs.includes("older-hit") ? [{ id: "older-hit", dependsOn: [], runtime: "claude" } as unknown as ThreadView] : [] }
      },
      hold: (threads) => store.board!.threads.push(...threads.map((t) => ({ ...t, id: `nub~${t.id}` }))),
      key: (slug) => `nub~${slug}`,
    })
    noteBoardKeyframe("nub", { ...board, threads: [], olderDone: { before: { at: 1, id: "x" }, count: 3 } })
    installThreadLinkInterceptor()
    const opened = () => [...store.drawers.map((d) => d.slug), ...(store.paneSlug ? [store.paneSlug] : [])]
    const click = (href: string) => {
      let prevented = false
      const anchor = { getAttribute: () => href, closest: () => null }
      handler!({ button: 0, target: new FakeElement(anchor), preventDefault: () => (prevented = true), stopPropagation: () => {} } as unknown as MouseEvent)
      return prevented
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    assert.equal(click("/project/nub/thread/lives-elsewhere"), true, "held while the board is asked")
    assert.deepEqual(opened(), [], "nothing opens before the answer")
    await settle()
    assert.deepEqual(asked, [["lives-elsewhere"]])
    assert.deepEqual(opened(), [], "no drawer for a thread this board does not have")
    assert.deepEqual(navigations, ["/project/nub/thread/lives-elsewhere"], "the link's own href, whose page finds the owner")

    assert.equal(click("/project/nub/thread/older-hit"), true)
    await settle()
    assert.deepEqual(opened(), ["nub~older-hit"], "an older Done thread of this project opens in place")
    assert.deepEqual(navigations, ["/project/nub/thread/lives-elsewhere"], "and the page stays")
    forgetDoneHistory()
    store.drawers = []
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

// A Console with one windowed project "nub", whose boardThreads answers each slug when the test says so.
async function consoleHarness(run: (h: {
  click: (href: string) => boolean
  answer: (slug: string, hit: boolean) => void
  asked: string[]
  navigations: string[]
  opened: () => string[]
  keyframe: () => void
  settle: () => Promise<void>
}) => Promise<void>) {
  const globals = globalThis as Record<string, unknown>
  const saved = Object.fromEntries(["location", "window", "document", "Element"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]))
  let handler: ((event: MouseEvent) => void) | null = null
  const navigations: string[] = []
  class FakeElement {
    constructor(private readonly anchor: unknown) {}
    closest(selector: string) {
      return selector.startsWith("a[") ? this.anchor : null
    }
  }
  const define = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  define("location", { pathname: "/console", search: "", hash: "", href: "http://127.0.0.1:1/console", origin: "http://127.0.0.1:1" })
  define("window", {
    location: globals.location,
    frizzNavigate: (to: string | null) => (navigations.push(String(to)), true),
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    setTimeout,
    clearTimeout,
    scrollY: 0,
    scrollTo: () => {},
  })
  define("document", { addEventListener: (_: string, h: (event: MouseEvent) => void) => (handler = h), removeEventListener: () => {}, querySelector: () => null })
  define("Element", FakeElement)
  const { installThreadLinkInterceptor } = await import("./thread-links.ts")
  const { store } = await import("../store.ts")
  const { forgetDoneHistory, noteBoardKeyframe, setDoneSource } = await import("./doneHistory.ts")
  const board = { projectDir: "", projectName: "All", projectLabel: "All", errors: [], warnings: [], threads: [{ id: "nub~recent", dependsOn: [], runtime: "claude" } as unknown as ThreadView] } as BoardSnapshot
  store.board = board
  store.drawers = []
  store.paneSlug = null
  const asked: string[] = []
  const pending: { slug: string; resolve: (r: { threads: ThreadView[] }) => void }[] = []
  setDoneSource("nub", {
    ...NO_CHILDREN,
    boardDone: async () => ({ threads: [] }),
    boardThreads: ({ slugs }) =>
      new Promise((resolve) => {
        asked.push(...slugs)
        pending.push({ slug: slugs[0], resolve })
      }),
    hold: (threads) => store.board!.threads.push(...threads.map((t) => ({ ...t, id: `nub~${t.id}` }))),
    key: (slug) => `nub~${slug}`,
  })
  const keyframe = () => noteBoardKeyframe("nub", { ...board, threads: [], olderDone: { before: { at: 1, id: "x" }, count: 3 } })
  keyframe()
  const uninstall = installThreadLinkInterceptor()
  try {
    await run({
      click: (href) => {
        let prevented = false
        const anchor = { getAttribute: () => href, closest: () => null }
        handler!({ button: 0, target: new FakeElement(anchor), preventDefault: () => (prevented = true), stopPropagation: () => {} } as unknown as MouseEvent)
        return prevented
      },
      answer: (slug, hit) => {
        const at = pending.findIndex((p) => p.slug === slug)
        assert.notEqual(at, -1, `a read of ${slug} is out`)
        const [p] = pending.splice(at, 1)
        p.resolve({ threads: hit ? [{ id: slug, dependsOn: [], runtime: "claude" } as unknown as ThreadView] : [] })
      },
      asked,
      navigations,
      opened: () => [...store.drawers.filter((d) => !d.closing).map((d) => d.slug), ...(store.paneSlug ? [store.paneSlug] : [])],
      keyframe,
      settle: () => new Promise((resolve) => setTimeout(resolve, 0)),
    })
  } finally {
    uninstall()
    forgetDoneHistory()
    store.drawers = []
    store.paneSlug = null
    store.board = null
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

// A KEYFRAME WHILE THE CLICK'S READ IS OUT. requestThread drops what a read of an outdated board says, even
// a hit, so following the link the moment the old read resolved left the Console while the read of the
// board now on screen was still out (Pullfrog on #224). The click asks the current board before it moves.
test("a Console click whose read a keyframe outdates waits on the current board's answer", async () => {
  await consoleHarness(async (h) => {
    assert.equal(h.click("/project/nub/thread/older-hit"), true)
    await h.settle()
    h.keyframe()
    h.answer("older-hit", true) // the outdated read's hit, which requestThread discards
    await h.settle()
    assert.deepEqual(h.navigations, [], "not followed while the current board's read is out")
    assert.deepEqual(h.asked, ["older-hit", "older-hit"], "asked again of the current board")
    h.answer("older-hit", true)
    await h.settle()
    assert.deepEqual(h.opened(), ["nub~older-hit"], "the current board's hit opens in place")
    assert.deepEqual(h.navigations, [])
  })
})

// A CLICK ABANDONED FOR ANOTHER THREAD. Tap a link the board cannot place yet, then open a thread it holds
// before the answer comes: the late, empty answer navigated away from the thread now open (Pullfrog on
// #224). A delayed open or redirect is applied only while that click is still the last thing that moved.
test("a Console click's late answer is dropped once another thread has been opened", async () => {
  const { pushDrawer, store } = await import("../store.ts")
  await consoleHarness(async (h) => {
    // Another link, taken by the same listener.
    assert.equal(h.click("/project/nub/thread/lives-elsewhere"), true)
    assert.equal(h.click("/project/nub/thread/recent"), true)
    assert.deepEqual(h.opened(), ["nub~recent"])
    h.answer("lives-elsewhere", false)
    await h.settle()
    assert.deepEqual(h.navigations, [], "the late miss does not leave the thread opened after it")
    assert.deepEqual(h.opened(), ["nub~recent"])

    // A thread opened some other way (a row tap).
    store.drawers = []
    store.paneSlug = null
    assert.equal(h.click("/project/nub/thread/older-hit"), true)
    pushDrawer("thread", "nub~recent")
    h.answer("older-hit", true)
    await h.settle()
    assert.deepEqual(h.opened(), ["nub~recent"], "the late hit does not open over it")
    assert.deepEqual(h.navigations, [])

    // A queued thread that has never run, picked from the board: it opens as a DOCUMENT drawer, which
    // leaves the top thread and the URL as they were (Pullfrog on #224).
    store.drawers = []
    store.paneSlug = null
    store.board!.threads.push({ id: "nub~queued", dependsOn: [], runtime: "none" } as unknown as ThreadView)
    assert.equal(h.click("/project/nub/thread/lost-doc"), true)
    const { openThread } = await import("../store.ts")
    openThread("nub~queued")
    assert.deepEqual(store.drawers.map((d) => d.kind), ["doc"])
    h.answer("lost-doc", false)
    await h.settle()
    assert.deepEqual(h.navigations, [], "the late miss does not navigate away from the document")
    assert.deepEqual(h.opened(), ["nub~queued"])

    // Untouched, the click still lands.
    store.drawers = []
    store.paneSlug = null
    assert.equal(h.click("/project/nub/thread/gone-elsewhere"), true)
    h.answer("gone-elsewhere", false)
    await h.settle()
    assert.deepEqual(h.navigations, ["/project/nub/thread/gone-elsewhere"])
  })
})

import assert from "node:assert/strict"
import { test } from "node:test"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"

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
    setDoneSource("nub", { boardDone: async () => ({ threads: [] }), boardThreads: async () => ({ threads: [] }), hold: () => {}, key: (slug) => `nub~${slug}` })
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
    forgetDoneHistory()
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

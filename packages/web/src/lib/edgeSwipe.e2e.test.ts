import assert from "node:assert/strict"
import test from "node:test"

// A swipe in from the screen's edge is the browser's Back, and a phone surface's scroll lock must not
// cancel it (lib/edgeSwipe). iOS Safari gives up its swipe when the page cancels the touch, and headless
// Chrome has no swipe of its own, so this asserts the seam the bug lived at: whether the page cancelled
// any touchmove of a real touch sequence, under a real react-remove-scroll lock.
//
//   FRIZZ_EDGE_SWIPE_E2E_URL=http://127.0.0.1:<vite port> nub --test <this file>
// or the whole suite: `nub run test:e2e`.
const baseUrl = process.env.FRIZZ_EDGE_SWIPE_E2E_URL

type Drag = [x0: number, y0: number, x1: number, y1: number]

const WIDTH = 390
const IN_FROM_LEFT: Drag = [3, 500, 180, 510]
const IN_FROM_RIGHT: Drag = [WIDTH - 3, 500, 210, 510]
const SIDEWAYS_MID_SCREEN: Drag = [150, 500, 330, 510]
const IN_FROM_LEFT_ON_STAGE: Drag = [3, 100, 180, 110]

test("a swipe in from either edge is not cancelled by a modal's scroll lock, unless it starts on an element that claims it", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: WIDTH, height: 844, isMobile: true, hasTouch: true })
    const cdp = await page.createCDPSession()

    const open = async (query: string) => {
      await page.goto(`${baseUrl}/edge-swipe-fixture.html${query}`)
      await page.waitForSelector("[data-edge-swipe-ready]")
      await page.waitForFunction(() => document.body.hasAttribute("data-scroll-locked"))
      await page.evaluate(() => {
        const w = window as { __moves?: TouchEvent[]; __atDocument?: number }
        const moves: TouchEvent[] = []
        w.__moves = moves
        w.__atDocument = 0
        window.addEventListener("touchmove", (event) => moves.push(event), { capture: true })
        // Where react-remove-scroll listens: what reaches here, the lock decides.
        document.addEventListener("touchmove", () => { w.__atDocument!++ }, { passive: true })
      })
    }
    // How many of the drag's touchmoves the page cancelled, and how many reached the document, read once
    // the whole sequence has dispatched.
    const drag = async ([x0, y0, x1, y1]: Drag) => {
      await page.evaluate(() => {
        const w = window as { __moves?: TouchEvent[]; __atDocument?: number }
        w.__moves!.length = 0
        w.__atDocument = 0
      })
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0 }] })
      for (let i = 1; i <= 6; i++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + ((x1 - x0) * i) / 6, y: y0 + ((y1 - y0) * i) / 6 }] })
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      const { moves, cancelled, atDocument } = await page.evaluate(() => {
        const w = window as { __moves?: TouchEvent[]; __atDocument?: number }
        return { moves: w.__moves!.length, cancelled: w.__moves!.filter((event) => event.defaultPrevented).length, atDocument: w.__atDocument! }
      })
      assert.equal(moves, 6, "every touchmove of the drag reached the page")
      return { cancelled, atDocument }
    }
    const cancelledMoves = async (path: Drag) => (await drag(path)).cancelled

    // Without the pass-through the lock cancels the swipe: the bug, and the proof this test can fail.
    await open("?off")
    assert.equal(await cancelledMoves(IN_FROM_LEFT), 6, "the lock cancels a swipe in from the left edge")
    assert.equal(await cancelledMoves(IN_FROM_RIGHT), 6, "the lock cancels a swipe in from the right edge")

    await open("")
    assert.equal(await cancelledMoves(SIDEWAYS_MID_SCREEN), 6, "a sideways drag mid-screen is still the lock's")
    const fromLeft = await drag(IN_FROM_LEFT)
    assert.deepEqual(fromLeft, { cancelled: 0, atDocument: 0 }, "a swipe in from the left edge reaches the browser, and never the lock")
    assert.equal(await cancelledMoves(IN_FROM_RIGHT), 0, "a swipe in from the right edge reaches the browser")
    // A drag on a `touch-action: none` element stays the page's, so the lock sees every move of it. How
    // many it can cancel is Chrome's call: the first move of such a drag is sometimes uncancelable.
    const onStage = await drag(IN_FROM_LEFT_ON_STAGE)
    assert.equal(onStage.atDocument, 6, "a swipe on an element that claims sideways drags stays the page's")
    assert.ok(onStage.cancelled > 0, "the lock cancels a swipe on the stage")
    assert.equal(await cancelledMoves(SIDEWAYS_MID_SCREEN), 6, "the lock still cancels after the edge swipes")

    // An iPhone's Home Screen app has the swipe as well. Headless Chrome ignores an emulated `display-mode`, so the
    // query is stubbed (components/keyboardShortcuts.e2e.test.ts).
    await page.evaluateOnNewDocument(() => {
      const real = window.matchMedia.bind(window)
      window.matchMedia = (query) => {
        const list = real(query)
        if (/display-mode:\s*standalone/.test(query)) Object.defineProperty(list, "matches", { value: true })
        return list
      }
    })
    await open("")
    assert.equal(await page.evaluate(() => matchMedia("(display-mode: standalone)").matches), true, "the stub is in")
    assert.deepEqual(await drag(IN_FROM_LEFT), { cancelled: 0, atDocument: 0 }, "a swipe in from the left edge reaches the browser in a Home Screen app")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

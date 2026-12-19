import assert from "node:assert/strict"
import test from "node:test"

// iOS Safari sends no click for a tap once the page has cancelled a move of it, so a scroll lock that
// cancels a 1px drift loses the tap (lib/tapDrift). Headless Chrome holds such small moves back and never
// shows it, so this hands a real react-remove-scroll lock the moves Safari does report, and asserts which
// of them the page cancelled.
//
//   FRIZZ_TAP_DRIFT_E2E_URL=http://127.0.0.1:<vite port> nub --test <this file>
// or the whole suite: `nub run test:e2e`.
const baseUrl = process.env.FRIZZ_TAP_DRIFT_E2E_URL

// Sideways, over a transcript that scrolls only up and down: nothing there can take the drag, so the lock does.
const DRIFT = [1, 3, 5]
const DRAG = [3, 20, 40, 2]

test("a modal's scroll lock never cancels the drift of a tap, and still cancels a drag", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const open = async (query: string) => {
      await page.goto(`${baseUrl}/edge-swipe-fixture.html${query}`)
      await page.waitForSelector("[data-edge-swipe-ready]")
      await page.waitForFunction(() => document.body.hasAttribute("data-scroll-locked"))
    }
    /** Whether the page cancelled each of one finger's moves, at these distances to the right of where it landed. */
    const cancelled = (distances: number[]) =>
      page.evaluate((distances) => {
        const [x, y] = [200, 500]
        const target = document.elementFromPoint(x, y)!
        const fire = (type: string, dx: number) => {
          const touch = new Touch({ identifier: 1, target, clientX: x + dx, clientY: y })
          const held = type === "touchend" ? [] : [touch]
          const event = new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: held, targetTouches: held, changedTouches: [touch] })
          target.dispatchEvent(event)
          return event.defaultPrevented
        }
        fire("touchstart", 0)
        const moves = distances.map((dx) => fire("touchmove", dx))
        fire("touchend", distances.at(-1)!)
        return moves
      }, distances)

    // Without the listeners the lock cancels the drift: the bug, and the proof this test can fail.
    await open("?off")
    assert.deepEqual(await cancelled(DRIFT), [true, true, true])

    await open("")
    assert.deepEqual(await cancelled(DRIFT), [false, false, false], "a drifting tap reaches the browser")
    assert.deepEqual(await cancelled(DRAG), [false, true, true, true], "a drag is the lock's, coming back included")
    assert.deepEqual(await cancelled(DRIFT), [false, false, false], "and the next tap starts over")
  } finally {
    await browser.close()
  }
})

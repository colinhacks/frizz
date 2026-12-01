import assert from "node:assert/strict"
import test, { after } from "node:test"
import type { Browser, CDPSession, Page } from "puppeteer"

// THE PHONE'S BOTTOM SHEET LEAVES AS IT ARRIVES, AND A SWIPE DOWN CLOSES IT (lib/sheetMotion.tsx), driven
// on sheet-motion-fixture.html at 390×844 with real touch input:
// - a swipe past the threshold closes it, and it stays mounted while it slides out;
// - a leaving sheet takes no taps, although Radix writes an inline `pointer-events: auto` on its layers;
// - a swipe on a sheet whose owner refuses the close springs back and leaves the sheet usable, rather
//   than sliding off a sheet that stays open, modal and invisible (colinhacks/frizz#157 review).
//
// Skipped unless a Vite URL serving the fixtures is provided: `nub run test:e2e` sets it, or start `vite`
// in packages/web and set FRIZZ_SHEET_MOTION_E2E_URL to its origin.
const baseUrl = process.env.FRIZZ_SHEET_MOTION_E2E_URL

let sharedBrowser: Browser | undefined
after(async () => {
  if (!sharedBrowser) return
  const b = sharedBrowser
  sharedBrowser = undefined
  await b.close()
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const SHEET = "[data-fixture-sheet]"

async function openPage(query = "") {
  if (!sharedBrowser) {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    sharedBrowser = await launchHeadless({ protocolTimeout: 30_000 })
  }
  const context = await sharedBrowser.createBrowserContext()
  const page = await context.newPage()
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  const errors: string[] = []
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.goto(`${baseUrl}/sheet-motion-fixture.html${query}`, { waitUntil: "networkidle0" })
  await page.tap("[data-open-sheet]")
  await page.waitForSelector(`${SHEET}[data-sheet-phase="open"]`)
  // The 380ms rise, so the sheet is at rest.
  await sleep(500)
  return { page, errors, close: () => context.close() }
}

// The sheet's offset from its resting place, from its computed transform.
const offset = (page: Page) => page.$eval(SHEET, (el) => Math.round(new DOMMatrixReadOnly(getComputedStyle(el).transform).m42))
const requests = (page: Page) => page.$eval("[data-requests]", (el) => Number(el.getAttribute("data-requests")))

// A finger down on the grab bar, dragged down `distance` in 30px steps, then lifted, after holding still
// for `hold` ms.
async function swipe(page: Page, cdp: CDPSession, distance: number, hold = 0) {
  const box = await page.$eval(SHEET, (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + 8 }
  })
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: box.x, y }] })
  await touch("touchStart", box.y)
  for (let moved = 30; moved <= distance; moved += 30) {
    await touch("touchMove", box.y + moved)
    await sleep(16)
  }
  if (hold) await sleep(hold)
  await touch("touchEnd", box.y + distance)
}

test("a swipe down closes the sheet, which slides out before it unmounts and takes no taps meanwhile", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage()
  try {
    const cdp = await page.createCDPSession()
    await swipe(page, cdp, 240)
    assert.equal(await requests(page), 1, "the swipe asked the owner to close")
    await sleep(60)
    assert.equal(await page.$eval(SHEET, (el) => el.getAttribute("data-sheet-phase")), "leaving", "still mounted, leaving")
    // Radix puts an inline `pointer-events: auto` on the overlay and content; the leaving rule beats it.
    assert.equal(await page.$eval(SHEET, (el) => getComputedStyle(el).pointerEvents), "none", "the leaving sheet ignores taps")
    const scrim = await page.$eval(SHEET, (el) => (el.previousElementSibling ? getComputedStyle(el.previousElementSibling).pointerEvents : "missing"))
    assert.equal(scrim, "none", "the leaving scrim ignores taps")
    await page.waitForSelector(SHEET, { hidden: true, timeout: 2_000 })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a swipe on a sheet whose owner refuses the close springs back, and the sheet stays usable", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage("?refuse")
  try {
    const cdp = await page.createCDPSession()
    await swipe(page, cdp, 300)
    assert.equal(await requests(page), 1, "the swipe asked the owner to close")
    // Back up on the sheet's own 380ms entrance curve.
    await sleep(700)
    assert.equal(await page.$eval(SHEET, (el) => el.getAttribute("data-sheet-phase")), "open")
    assert.equal(await offset(page), 0, "the sheet is back at rest, not off screen")
    const scrimOpacity = await page.$eval(SHEET, (el) => (el.previousElementSibling ? getComputedStyle(el.previousElementSibling).opacity : "missing"))
    assert.equal(scrimOpacity, "1", "the scrim is back")
    assert.equal(await page.$eval(SHEET, (el) => getComputedStyle(el).pointerEvents), "auto", "its rows take taps")
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a pull short of the threshold, held still before it lifts, springs back without asking to close", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage()
  try {
    const cdp = await page.createCDPSession()
    // Fast enough to be a flick had it lifted while moving; the pause makes it a release.
    await swipe(page, cdp, 90, 200)
    await sleep(700)
    assert.equal(await requests(page), 0)
    assert.equal(await offset(page), 0)
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

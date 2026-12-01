import assert from "node:assert/strict"
import test, { after } from "node:test"
import type { Browser, CDPSession, Page } from "puppeteer"

// THE PHONE'S BOTTOM SHEET LEAVES AS IT ARRIVES, AND A SWIPE DOWN CLOSES IT (lib/sheetMotion.tsx), driven
// on sheet-motion-fixture.html at 390×844 with real touch input:
// - a swipe past the threshold closes it, and it stays mounted while it slides out;
// - a leaving sheet takes no taps, although Radix writes an inline `pointer-events: auto` on its layers;
// - a swipe on a sheet whose owner refuses the close springs back and leaves the sheet usable, rather
//   than sliding off a sheet that stays open, modal and invisible (colinhacks/frizz#157 review);
// - a flick closes it from a short distance, and a pull that starts in a list scrolled down scrolls it;
// - a leaving sheet holds no focus trap: a tap that closes it and focuses a field (Take back to edit) keeps
//   the caret in the field through the exit and after it.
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

test("a flick closes the sheet from a short distance", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage()
  try {
    const cdp = await page.createCDPSession()
    // 30px every 16ms, lifted while still moving.
    await swipe(page, cdp, 90)
    assert.equal(await requests(page), 1)
    await page.waitForSelector(SHEET, { hidden: true, timeout: 2_000 })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a pull that starts in a list scrolled down scrolls the list and leaves the sheet up", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage()
  try {
    const list = await page.$eval(`${SHEET} [data-scroll-view]`, (el) => {
      el.scrollTop = 300
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, scrolled: el.scrollTop }
    })
    assert.ok(list.scrolled > 200, `the fixture's list scrolls (it reached ${list.scrolled}px)`)
    const cdp = await page.createCDPSession()
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: list.x, y }] })
    await touch("touchStart", list.y)
    let midway = -1
    for (let moved = 25; moved <= 250; moved += 25) {
      await touch("touchMove", list.y + moved)
      if (moved === 125) midway = await offset(page)
      await sleep(30)
    }
    await touch("touchEnd", list.y + 250)
    assert.equal(midway, 0, "the panel stays put while the list scrolls")
    await sleep(600)
    assert.equal(await requests(page), 0)
    assert.equal(await page.$eval(SHEET, (el) => el.getAttribute("data-sheet-phase")), "open")
    assert.ok(await page.$eval(`${SHEET} [data-scroll-view]`, (el) => el.scrollTop) < list.scrolled, "the list scrolled back")
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a tap that closes the sheet and focuses a field on the page keeps the field focused through the exit", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage()
  try {
    await page.tap("[data-close-and-focus]")
    const focused = () => page.evaluate(() => document.activeElement?.hasAttribute("data-page-field") ?? false)
    assert.equal(await page.$eval(SHEET, (el) => el.getAttribute("data-sheet-phase")), "leaving", "still drawn, leaving")
    assert.equal(await focused(), true, "the field has the focus as the sheet starts to leave")
    await page.waitForSelector(SHEET, { hidden: true, timeout: 2_000 })
    // Past the unmount, when Radix would hand the focus back to the sheet's opener.
    await sleep(100)
    assert.equal(await focused(), true, "and keeps it once the sheet is gone")
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

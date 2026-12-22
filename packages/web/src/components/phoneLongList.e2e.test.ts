import assert from "node:assert/strict"
import test from "node:test"

// A LONG PHONE LIST KEEPS ONLY THE ROWS NEAR THE SCREEN IN THE PAGE (lib/nearScreen.ts). Opening a sheet or a
// thread restyles every element under it, so a list that kept all it had ever loaded made each open slower:
// over 900 rows Settings took five times as long to start moving. This pins what that costs (rows drawn, not
// milliseconds) and what drawing them late must not break: a row on screen is never an empty box, one drawn
// above the reader moves nothing, and a layer over the list neither undraws rows nor loses the reader's place.
//
// Drives phone-board-push-fixture. Skipped unless FRIZZ_PHONE_LONG_LIST_E2E_URL names a vite serving the
// fixtures (scripts/e2e-web.mjs sets it).
const baseUrl = process.env.FRIZZ_PHONE_LONG_LIST_E2E_URL
const DONE = 600
/** Rows within lib/nearScreen's reach of an 844px screen, both ways, with room. */
const MOST_DRAWN = 80

test("a long phone list draws the rows near the screen and no others, wherever it is scrolled", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.goto(`${baseUrl}/phone-board-push-fixture.html?done=${DONE}`, { waitUntil: "load" })
    // Safari on iOS has no scroll anchoring, which would hide a row drawn at another height than its box.
    await page.addStyleTag({ content: "html, body, body * { overflow-anchor: none !important }" })
    await page.waitForSelector('[data-mobile-tab="done"]')
    await page.click('[data-mobile-tab="done"]')
    await page.waitForFunction((n) => document.querySelectorAll("[data-row-motion]").length >= n, {}, DONE)

    const frames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))))
    const look = () => page.evaluate(() => {
      const onScreen = [...document.querySelectorAll("[data-row-motion]")].filter((el) => {
        const { top, bottom } = el.getBoundingClientRect()
        return bottom > 0 && top < innerHeight
      })
      return {
        drawn: document.querySelectorAll("[data-mobile-thread-row]").length,
        seen: onScreen.length,
        blank: onScreen.filter((el) => !el.querySelector("[data-mobile-thread-row]")).length,
      }
    })
    const holds = async (where: string) => {
      const { drawn, seen, blank } = await look()
      assert.ok(seen > 5, `${where}: rows are on screen (${seen})`)
      assert.equal(blank, 0, `${where}: every row on screen is drawn`)
      assert.ok(drawn <= MOST_DRAWN, `${where}: ${drawn} rows drawn of ${DONE}`)
    }

    await frames()
    await holds("at the top")
    // A jump to where no row has been drawn: the end, then the middle.
    for (const [where, part] of [["at the end", 1], ["in the middle", 0.5]] as const) {
      await page.evaluate((part) => scrollTo(0, document.documentElement.scrollHeight * part), part)
      await frames()
      await holds(where)
    }

    // READING UPWARDS, over rows never drawn: each scroll moves the rows by itself and nothing more, so a row
    // drawn above the reader was given the height it turned out to have.
    const slips = await page.evaluate(async () => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      const out: number[] = []
      for (let i = 0; i < 40; i++) {
        const row = [...document.querySelectorAll("[data-mobile-thread-row]")].find((el) => el.getBoundingClientRect().top > 200)!
        const top = row.getBoundingClientRect().top
        scrollBy(0, -150)
        await frame()
        await frame()
        out.push(Math.abs(row.getBoundingClientRect().top - top - 150))
      }
      return out
    })
    assert.ok(Math.max(...slips) <= 1, `the reader's row slipped ${Math.max(...slips)}px`)
    await holds("after reading upwards")

    // A LAYER OVER THE LIST pins the page (lib/pageScrollLock), which clips every row past the screen's edge.
    const place = () => page.evaluate(() => {
      const row = [...document.querySelectorAll("[data-mobile-thread-row]")].find((el) => el.getBoundingClientRect().top > 200)!
      return { id: row.getAttribute("data-mobile-thread-row"), top: Math.round(row.getBoundingClientRect().top) }
    })
    const before = await place()
    const { drawn } = await look()
    const under = await page.evaluate(async () => {
      const { pinPageRoot, unpinPageRoot } = await import(/* @vite-ignore */ `${location.origin}/src/lib/pageScrollLock.ts`)
      pinPageRoot()
      await new Promise((resolve) => setTimeout(resolve, 200))
      const drawn = document.querySelectorAll("[data-mobile-thread-row]").length
      unpinPageRoot()
      await new Promise((resolve) => setTimeout(resolve, 200))
      return drawn
    })
    assert.equal(under, drawn, "no row is undrawn under a layer")
    assert.deepEqual(await place(), before, "closing it leaves the reader where they were")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

import assert from "node:assert/strict"
import test from "node:test"
import type { ElementHandle } from "puppeteer"

// A LONG PHONE LIST DRAWS IN FULL ONLY THE ROWS NEAR THE SCREEN (lib/nearScreen.ts). Opening a sheet or a
// thread restyles every element under it, so a list that kept all it had ever loaded made each open slower:
// over 900 rows Settings took five times as long to start moving. This pins what that costs (rows drawn, not
// milliseconds) and what drawing them late must not break: a row on screen is always drawn, one out of reach is still found and read, one drawn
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

    // THE ROWS OUT OF REACH ARE STILL IN THE PAGE: each says to a screen reader what it says drawn, find in page
    // finds it, and the focus on one stays on it as it is drawn.
    await page.evaluate(() => scrollTo(0, 0))
    await frames()
    const nameOf = async (row: number) => {
      const link = (await page.evaluateHandle((row) => document.querySelectorAll("[data-row-motion]")[row]!.querySelector("a[href]"), row)).asElement() as ElementHandle<Element>
      return { name: (await page.accessibility.snapshot({ root: link }))?.name, href: await link.evaluate((el) => el.getAttribute("href")), far: await link.evaluate((el) => el.matches("[data-row-away]")) }
    }
    for (const row of [400, 401]) {
      await page.evaluate(() => scrollTo(0, 0))
      await frames()
      const away = await nameOf(row)
      await page.evaluate((row) => document.querySelectorAll("[data-row-motion]")[row]!.scrollIntoView({ block: "center" }), row)
      await frames()
      const drawn = await nameOf(row)
      assert.deepEqual([away.far, drawn.far], [true, false])
      assert.ok(away.name)
      assert.deepEqual([away.name, away.href], [drawn.name, drawn.href], `row ${row} reads the same away from the screen`)
    }
    // Its whole line, and the end of it, which a phone's width cuts off.
    for (const part of ["line", "end"] as const) {
      await page.evaluate(() => scrollTo(0, 0))
      await frames()
      const { id, words } = await page.evaluate((part) => {
        const second = [...document.querySelectorAll("[data-row-away] > span")].at(-100)!
        const line = second.textContent!
        return { id: second.closest<HTMLElement>("[data-row-motion]")!.dataset.rowMotion!, words: part === "line" ? line : line.split(" ").at(-1)! }
      }, part)
      assert.ok(await page.evaluate((words) => {
        getSelection()!.removeAllRanges()
        return (window as unknown as { find(text: string): boolean }).find(words)
      }, words), `find in page finds the ${part}: ${words}`)
      await frames()
      assert.ok(await page.evaluate((id) => {
        const row = document.querySelector(`[data-row-motion="${id}"]`)!
        const { top, bottom } = row.getBoundingClientRect()
        return top >= 0 && bottom <= innerHeight && row.querySelector("[data-mobile-thread-row]") !== null
      }, id), `and takes the reader to the row, drawn (${part})`)
    }
    await page.evaluate(() => document.querySelectorAll("[data-row-motion]")[200]!.querySelector<HTMLElement>("[data-row-away]")!.focus())
    await frames()
    assert.ok(await page.evaluate(() => document.activeElement === document.querySelectorAll("[data-row-motion]")[200]!.querySelector("[data-mobile-thread-row]")), "the focus stays on the row")
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight * 0.5))
    await frames()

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

    // A SWIPE LEFT OPEN keeps the snooze step picked in it, however far the list is read meanwhile.
    const swiped = await page.evaluate(() => {
      const row = [...document.querySelectorAll("[data-mobile-thread-row]")].find((el) => el.getBoundingClientRect().top > 300)!
      const { top, height } = row.getBoundingClientRect()
      return { id: row.closest<HTMLElement>("[data-row-motion]")!.dataset.rowMotion!, y: top + height / 2 }
    })
    const cdp = await page.createCDPSession()
    const touch = (type: string, x?: number) => cdp.send("Input.dispatchTouchEvent", { type: type as "touchMove", touchPoints: x === undefined ? [] : [{ x, y: swiped.y }] })
    await touch("touchStart", 370)
    for (let x = 360; x >= 60; x -= 20) await touch("touchMove", x)
    await touch("touchEnd")
    await frames()
    const step = () => page.evaluate((id) => document.querySelector(`[data-row-motion="${id}"] [data-mobile-swipe-snooze]`)?.getAttribute("data-mobile-swipe-step"), swiped.id)
    const picked = await step()
    assert.ok(Number(picked) > 0, `the swipe picked a later step (${picked})`)
    for (const by of [5000, -5000]) {
      await page.evaluate((by) => scrollBy(0, by), by)
      await frames()
    }
    assert.equal(await step(), picked, "the step picked is still there")

    // A ROW THAT HAD THE FOCUS AS IT LEFT is undrawn once the focus has moved on.
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => {
        const row = [...document.querySelectorAll<HTMLElement>("[data-mobile-thread-row]")].find((el) => el.getBoundingClientRect().top > 200)!
        row.focus({ preventScroll: true })
        scrollBy(0, 3000 * (scrollY > document.documentElement.scrollHeight / 2 ? -1 : 1))
      })
      await frames()
    }
    const farDrawn = await page.evaluate((open) => [...document.querySelectorAll("[data-mobile-thread-row]")].filter((el) => {
      const { top, bottom } = el.getBoundingClientRect()
      return (bottom < -1300 || top > innerHeight + 1300) && el !== document.activeElement && el.closest<HTMLElement>("[data-row-motion]")!.dataset.rowMotion !== open
    }).length, swiped.id)
    assert.equal(farDrawn, 0, "no row the focus has left is still drawn out of reach")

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

import assert from "node:assert/strict"
import test from "node:test"

// The phone board's list starts at the fixed header's PAINTED bottom edge, on every tab, under a notch
// (MobileBoard, lib/phoneHeader.ts). The header draws its row at HEADER_ROW_PX and the list pads its top by
// UNDER_HEADER, one measure, so they cannot drift; this reads the painted edges, so a header that changes
// height without that measure fails here. Real server, real board, a simulated notch.
//
// Until 2026-12-02 something stuck under the header here (two section headers, then the Working tab's switch),
// and this measured that too. The bar's four tabs have nothing sticky; what is left:
//
//   · THE LIST'S FIRST ROW STARTS AT THE HEADER'S EDGE, on every tab: none of it hidden under the header,
//     and no gap above it.
//   · THE HEADER STAYS ON TOP of the rows scrolling under it, at every offset.
//   · IT STAYS UNDER EVERY LAYER: the long-press sheet and a thread drawer are drawn over it.
//
// An isolated adhoc-stack seeded with board threads, the stackingOrder.e2e recipe. Never a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --also-project=/abs/throwaway-repo > stack.log 2>&1
//   nub scripts/seed-console-bands.mjs --home=<home> --project=<launcher.id>=<launcher.dir> \
//     --project=<tenants[0].id>=<tenants[0].dir> --done=8,2 --running=3 --snoozed=4
//   FRIZZ_MOBILE_STICKY_E2E_URL=<the json line's "url", not "gridUrl"> nub run test packages/web/src/components/mobileStickySections.e2e.test.ts
const url = process.env.FRIZZ_MOBILE_STICKY_E2E_URL?.replace(/\/$/, "")

/** The status bar's inset on a notched iPhone, in portrait. */
const NOTCH = 47

test("the phone board's list starts at the header's painted edge, and the header stays under every layer", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(20_000)
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    // Short enough that a few seeded rows scroll.
    await page.setViewport({ width: 390, height: 360, isMobile: true, hasTouch: true })
    const cdp = await page.createCDPSession()
    await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { top: NOTCH, bottom: 34 } } as never)
    await page.goto(url!, { waitUntil: "networkidle2" })

    const pick = async (tab: string) => {
      await page.click(`[data-mobile-tab="${tab}"]`)
      await page.waitForSelector(`[data-mobile-board-list="${tab}"] [data-mobile-thread-row]`)
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    }
    const read = () => page.evaluate(() => {
      const header = document.querySelector("[data-mobile-board-header]")!.getBoundingClientRect()
      const first = document.querySelector("[data-mobile-board-list] [data-mobile-thread-row]")!.getBoundingClientRect()
      // What paints at the header's left, middle and right, half way down its row.
      const hits = [8, header.width / 2, header.width - 8].map((x) => document.elementFromPoint(x, header.bottom - 12))
      return {
        edge: header.bottom,
        first: first.top,
        firstVisible: document.elementFromPoint(first.left + first.width / 2, first.top + 2)?.closest("[data-mobile-thread-row]") !== null,
        covered: hits.some((hit) => !hit?.closest("[data-mobile-board-header]")),
        max: document.documentElement.scrollHeight - innerHeight,
      }
    })

    for (const tab of ["running", "snoozed", "done"]) {
      await pick(tab)
      await page.evaluate(() => window.scrollTo(0, 0))
      const at = await read()
      assert.ok(at.edge > NOTCH + 40, `the board header sits below the notch: ends at ${at.edge}`)
      assert.ok(Math.abs(at.first - at.edge) < 0.5, `${tab}: the first row starts at ${at.first}, the header ends at ${at.edge}`)
      assert.equal(at.firstVisible, true, `${tab}: the first row's top is not under the header`)
    }

    // The longest list, so the page scrolls as far as it can.
    await pick("done")
    const rest = await read()
    assert.ok(rest.max > 100, `the list scrolls: ${JSON.stringify(rest)}; seed more Done threads`)
    for (let y = 0; y <= rest.max; y += 7) {
      await page.evaluate((y) => window.scrollTo(0, y), y)
      const at = await read()
      assert.ok(Math.abs(at.edge - rest.edge) < 0.5, `at scroll ${y}: the header moved to ${at.edge}`)
      assert.equal(at.covered, false, `at scroll ${y}: a row paints over the header`)
    }

    // Scroll rows under the header, then open each layer over it.
    await page.evaluate(() => window.scrollTo(0, 40))
    const headerCovered = () => page.evaluate(() => {
      const h = document.querySelector("[data-mobile-board-header]")!.getBoundingClientRect()
      const hit = document.elementFromPoint(h.left + h.width / 2, h.bottom - 12)
      return !hit?.closest("[data-mobile-board-header]")
    })
    assert.equal(await headerCovered(), false, "the header is on top of its rows")

    // The long-press sheet.
    const row = await page.evaluate(() => {
      const r = [...document.querySelectorAll("[data-mobile-thread-row]")].map((el) => el.getBoundingClientRect()).find((b) => b.top > 160 && b.bottom < innerHeight - 90)!
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    await page.mouse.move(row.x, row.y)
    await page.mouse.down()
    await new Promise((resolve) => setTimeout(resolve, 700))
    await page.mouse.up()
    await page.waitForSelector('[role="dialog"]')
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.equal(await headerCovered(), true, "the long-press sheet's scrim covers the header")
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'))

    // A thread drawer.
    await page.evaluate(() => window.scrollTo(0, 40))
    await page.mouse.click(row.x, row.y)
    await page.waitForSelector(".frizz-sheet-panel")
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(await headerCovered(), true, "a thread drawer covers the header")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

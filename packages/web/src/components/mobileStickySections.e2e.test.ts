import assert from "node:assert/strict"
import test from "node:test"

// The phone's Working tab: its switch (Running · Snoozed · Done) sticks under the board's fixed header while
// the list scrolls under it (MobileBoard WorkingSwitch). Until 2026-12-02 two section headers stuck here in
// turn; this measured those and measures the switch now. Real server, real board, a simulated notch.
//
//   · THE STUCK SWITCH MEETS THE BOARD HEADER'S PAINTED EDGE at every scroll offset. The sticky offset, the
//     list's top padding and the header's own height are one measure (lib/phoneHeader.ts), so they cannot
//     drift; this reads the painted edges, so a header that changes height without that measure fails here.
//   · NO ROW PAINTS THROUGH IT: the switch is on top of the rows scrolling under it.
//   · IT STAYS UNDER EVERY LAYER: the long-press sheet and a thread drawer are drawn over it.
//
// An isolated adhoc-stack seeded with board threads, the stackingOrder.e2e recipe. Never a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --also-project=/abs/throwaway-repo > stack.log 2>&1
//   nub scripts/seed-console-bands.mjs --home=<home> --project=<launcher.id>=<launcher.dir> \
//     --project=<tenants[0].id>=<tenants[0].dir> --done=2,2 --running=3 --snoozed=4
//   FRIZZ_MOBILE_STICKY_E2E_URL=<the json line's "url", not "gridUrl"> nub run test packages/web/src/components/mobileStickySections.e2e.test.ts
const url = process.env.FRIZZ_MOBILE_STICKY_E2E_URL?.replace(/\/$/, "")

/** The status bar's inset on a notched iPhone, in portrait. */
const NOTCH = 47

test("the Working tab's switch sticks at the board header's painted edge, under every layer", { skip: !url, timeout: 120_000 }, async () => {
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
    await page.click('[data-mobile-tab="working"]')
    await page.waitForSelector("[data-mobile-working-switch]")
    // The longest of the three lists, so the page scrolls as far as it can.
    await page.evaluate(() => {
      const views = [...document.querySelectorAll<HTMLElement>("[data-mobile-working-view]")]
      const count = (b: HTMLElement) => Number(b.querySelector("[data-segment-count]")?.textContent ?? 0)
      views.sort((a, b) => count(b) - count(a))[0]!.click()
    })
    await new Promise((resolve) => setTimeout(resolve, 300))

    const read = () => page.evaluate(() => {
      const edge = document.querySelector("[data-mobile-board-header]")!.getBoundingClientRect().bottom
      const strip = document.querySelector("[data-mobile-working-switch]")!.getBoundingClientRect()
      // What paints at the middle of the switch's left and right gutters, and at its track's center.
      const hits = [8, strip.width / 2, strip.width - 8].map((x) => document.elementFromPoint(x, strip.top + strip.height / 2))
      return {
        edge,
        top: strip.top,
        height: strip.height,
        covered: hits.some((hit) => !hit?.closest("[data-mobile-working-switch]")),
        max: document.documentElement.scrollHeight - innerHeight,
      }
    })

    const rest = await read()
    assert.ok(rest.edge > NOTCH + 40, `the board header sits below the notch: ends at ${rest.edge}`)
    assert.ok(rest.max > 100, `the list scrolls: ${JSON.stringify(rest)}`)
    assert.ok(rest.height >= 44, `the switch's row is a full touch target: ${rest.height}px`)

    for (let y = 0; y <= rest.max; y += 7) {
      await page.evaluate((y) => window.scrollTo(0, y), y)
      const at = await read()
      assert.ok(Math.abs(at.top - at.edge) < 0.5, `at scroll ${y}: the switch is at ${at.top}, the board header ends at ${at.edge}`)
      assert.equal(at.covered, false, `at scroll ${y}: a row paints over the switch`)
    }

    // Stick it over scrolled rows, then open each layer over it.
    await page.evaluate(() => window.scrollTo(0, 40))
    const headerCovered = () => page.evaluate(() => {
      const h = document.querySelector("[data-mobile-working-switch]")!.getBoundingClientRect()
      const hit = document.elementFromPoint(h.left + h.width / 2, h.top + h.height / 2)
      return !hit?.closest("[data-mobile-working-switch]")
    })
    assert.equal(await headerCovered(), false, "the stuck switch is on top of its rows")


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
    assert.equal(await headerCovered(), true, "the long-press sheet's scrim covers the stuck switch")
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'))

    // A thread drawer.
    await page.evaluate(() => window.scrollTo(0, 40))
    await page.mouse.click(row.x, row.y)
    await page.waitForSelector(".frizz-sheet-panel")
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(await headerCovered(), true, "a thread drawer covers the stuck switch")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

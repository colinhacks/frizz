import assert from "node:assert/strict"
import test from "node:test"

// The phone's Working tab: each section's header sticks under the board's fixed header until the next
// section's pushes it off (MobileBoard WorkingSection). Real server, real board, a simulated notch.
//
//   · THE STUCK HEADER MEETS THE BOARD HEADER'S PAINTED EDGE. The sticky offset, the list's top padding
//     and the header's own height are one measure in MobileBoard (`HEADER_PX`), so they cannot drift; this
//     reads the painted edges, so a header that changes height without that measure fails here too.
//   · IT STAYS UNDER EVERY LAYER: the long-press sheet and a thread drawer are drawn over a stuck header.
//
// An isolated adhoc-stack seeded with board threads, the stackingOrder.e2e recipe. Never a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --also-project=/abs/throwaway-repo > stack.log 2>&1
//   nub scripts/seed-console-bands.mjs --home=<home> --project=<launcher.id>=<launcher.dir> \
//     --project=<tenants[0].id>=<tenants[0].dir> --done=2,2 --running=3 --snoozed=4
//   FRIZZ_MOBILE_STICKY_E2E_URL=<the json line's "url", not "gridUrl"> nub run test packages/web/src/components/mobileStickySections.e2e.test.ts
const url = process.env.FRIZZ_MOBILE_STICKY_E2E_URL?.replace(/\/$/, "")

/** The status bar's inset on a notched iPhone, in portrait. */
const NOTCH = 47

test("a Working section's header sticks at the board header's painted edge, under every layer", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(20_000)
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    // Short enough that two seeded sections scroll.
    await page.setViewport({ width: 390, height: 360, isMobile: true, hasTouch: true })
    const cdp = await page.createCDPSession()
    await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { top: NOTCH, bottom: 34 } } as never)
    await page.goto(url!, { waitUntil: "networkidle2" })
    await page.click('[data-mobile-tab="working"]')
    await page.waitForSelector("[data-mobile-section-header]")

    const read = () => page.evaluate(() => {
      const edge = document.querySelector("[data-mobile-board-header]")!.getBoundingClientRect().bottom
      const sections = [...document.querySelectorAll<HTMLElement>("[data-mobile-working-section]")].map((s) => {
        const box = s.getBoundingClientRect()
        const h = s.querySelector("[data-mobile-section-header]")!.getBoundingClientRect()
        // Where the header would sit if it did not stick: below the section's own top padding.
        const natural = box.top + parseFloat(getComputedStyle(s).paddingTop)
        return { id: s.dataset.mobileWorkingSection!, sectionTop: box.top, natural, sectionBottom: box.bottom, top: h.top, height: h.height }
      })
      return { edge, sections, max: document.documentElement.scrollHeight - innerHeight }
    })

    const rest = await read()
    assert.ok(rest.edge > NOTCH + 40, `the board header sits below the notch: ends at ${rest.edge}`)
    assert.ok(rest.sections.length >= 2 && rest.max > 100, `two sections that scroll: ${JSON.stringify(rest)}`)
    assert.equal(rest.sections[0]!.sectionTop, rest.edge, "the list starts at the board header's edge")

    // Every header whose section has scrolled past the edge, and still has room below it, sits exactly on it.
    let stuck = 0
    for (let y = 0; y <= rest.max; y += 7) {
      await page.evaluate((y) => window.scrollTo(0, y), y)
      const at = await read()
      for (const s of at.sections) {
        if (s.natural > at.edge || s.sectionBottom < at.edge + s.height) continue
        stuck++
        assert.ok(Math.abs(s.top - at.edge) < 0.5, `${s.id} at scroll ${y}: stuck at ${s.top}, the board header ends at ${at.edge}`)
      }
    }
    assert.ok(stuck > 0, "some header stuck")

    // Stick the first section's header, then open each layer over it.
    await page.evaluate(() => window.scrollTo(0, 40))
    const headerCovered = () => page.evaluate(() => {
      const h = document.querySelector("[data-mobile-section-header]")!.getBoundingClientRect()
      const hit = document.elementFromPoint(h.left + h.width / 2, h.top + h.height / 2)
      return !hit?.closest("[data-mobile-section-header]")
    })
    assert.equal(await headerCovered(), false, "the stuck header is on top of its rows")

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
    assert.equal(await headerCovered(), true, "the long-press sheet's scrim covers the stuck header")
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'))

    // A thread drawer.
    await page.evaluate(() => window.scrollTo(0, 40))
    await page.mouse.click(row.x, row.y)
    await page.waitForSelector(".frizz-sheet-panel")
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(await headerCovered(), true, "a thread drawer covers the stuck header")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

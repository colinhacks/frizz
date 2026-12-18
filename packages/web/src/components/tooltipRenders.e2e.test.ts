import assert from "node:assert/strict"
import test from "node:test"

// WHAT A CLOSED TOOLTIP COSTS A ROW THAT RE-RENDERS. A Radix tooltip is about ten components (its root,
// popper, presence, portal, trigger and their providers), and until 2026-12-18 every <Tooltip> rendered all
// of them while closed. So every row, header and prompt box that re-rendered on a board delta rendered them
// too: with threads running on a desktop board, Radix's tooltip internals were over half of all renders. A
// closed tooltip is now its trigger and nothing else, and Radix mounts while the tooltip is open
// (Tooltip.tsx). This pins both halves on the real component: N rows re-rendered over N deltas render no
// Radix at all, and the tooltip still opens and closes by mouse and keyboard, on the same element, anchored
// where it was, with the row's own handlers and ref intact. On a phone a tap puts up no tooltip and mounts
// nothing, while the tap-to-open help bubble (`clickable`) still opens.
//
// Drives tooltip-renders-fixture. Skipped unless FRIZZ_TOOLTIP_RENDERS_E2E_URL names a vite serving the
// fixtures (scripts/e2e-web.mjs sets it).
const baseUrl = process.env.FRIZZ_TOOLTIP_RENDERS_E2E_URL

type Scan = { reset(): void; records: Map<string, { count: number }>; totals(): { renders: number } }
type Fixture = {
  delta(): void
  setDisabled(row: number | null): void
  seen(): { moves: number; downs: number; clicks: number }[]
  refsHold(): boolean[]
}
const ROWS = 12
const DELTAS = 12
/** Radix's tooltip, by the names its components render under. None renders while every tooltip is closed. */
const RADIX = ["Popper", "PopperAnchor", "PopperContent", "TooltipTrigger", "TooltipPortal", "TooltipContent", "Presence", "Portal", "Primitive.button", "SlotClone", "Slot"]

async function onFixture(viewport: { width: number; height: number; isMobile?: boolean; hasTouch?: boolean }, drive: (page: import("puppeteer").Page) => Promise<void>) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ ...viewport, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.goto(`${baseUrl}/tooltip-renders-fixture.html?scan=1`, { waitUntil: "networkidle0" })
    await page.waitForSelector("[data-tip-row]")
    await page.waitForFunction(() => Boolean((window as unknown as { __frizzScan?: Scan }).__frizzScan))
    await new Promise((resolve) => setTimeout(resolve, 300))
    await drive(page)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

const reset = (page: import("puppeteer").Page) => page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
/** What rendered since the last reset, once the scan has reported the last commit (it reports after it). */
const rendered = async (page: import("puppeteer").Page) => {
  await new Promise((resolve) => setTimeout(resolve, 400))
  return page.evaluate(() => Object.fromEntries([...(window as unknown as { __frizzScan: Scan }).__frizzScan.records].map(([name, r]) => [name, r.count])))
}
const radixIn = (counts: Record<string, number>) => Object.fromEntries(Object.entries(counts).filter(([name]) => RADIX.includes(name)))
/** The open tooltip's text and box, or null. */
const bubble = (page: import("puppeteer").Page) => page.evaluate(() => {
  const open = [...document.querySelectorAll('[role="tooltip"]')]
  if (open.length === 0) return null
  const box = open[0]!.getBoundingClientRect()
  return { count: open.length, text: open[0]!.textContent ?? "", top: box.top, bottom: box.bottom, left: box.left, right: box.right }
})
const rowBox = (page: import("puppeteer").Page, row: number) => page.evaluate((row) => {
  const box = document.querySelector(`[data-tip-row="${row}"]`)!.getBoundingClientRect()
  return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, x: box.x + box.width / 2, y: box.y + box.height / 2 }
}, row)
const fixture = <K extends keyof Fixture>(page: import("puppeteer").Page, key: K, arg?: Parameters<Fixture[K]>[0]) =>
  page.evaluate((key, arg) => (window as unknown as { __tooltipFixture: Record<string, (a?: unknown) => unknown> }).__tooltipFixture[key]!(arg), key, arg as never) as Promise<ReturnType<Fixture[K]>>
const pause = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms))

test("rows with closed tooltips re-render without rendering any of Radix's tooltip", { skip: !baseUrl, timeout: 60_000 }, async () => {
  await onFixture({ width: 1200, height: 800 }, async (page) => {
    await reset(page)
    for (let i = 0; i < DELTAS; i++) {
      await fixture(page, "delta")
      await pause(30)
    }
    const counts = await rendered(page)
    // Exact, not "at most": a scan that stopped seeing renders must fail here rather than pass the zeros.
    assert.equal(counts.Row, ROWS * DELTAS, "every row re-renders on every delta")
    // The rows' tooltips and the two help bubbles' below them, which the board re-renders too.
    assert.equal(counts.Tooltip, (ROWS + 2) * DELTAS, "and so does each tooltip, once, as its trigger")
    assert.deepEqual(radixIn(counts), {}, "and nothing of Radix renders under it")
  })
})

test("on a desktop, the tooltip opens on hover and on keyboard focus, on the same element, anchored as before", { skip: !baseUrl, timeout: 60_000 }, async () => {
  await onFixture({ width: 1200, height: 800 }, async (page) => {
    await page.evaluate(() => { (window as unknown as { __held: Element | null }).__held = document.querySelector('[data-tip-row="2"]') })
    const sameElement = () => page.evaluate(() => (window as unknown as { __held: Element | null }).__held === document.querySelector('[data-tip-row="2"]') && document.contains((window as unknown as { __held: Element }).__held))

    // The first hover opens it at once, above the button and centered on it (side "top", 5px off plus the arrow).
    const row = await rowBox(page, 2)
    await page.mouse.move(20, 20)
    await page.mouse.move(row.x, row.y, { steps: 4 })
    await pause()
    const top = await bubble(page)
    assert.ok(top, "the first hover opens the tooltip")
    assert.equal(top.count, 1)
    assert.equal(top.text, "Pin thread 3")
    assert.ok(Math.abs(row.top - top.bottom - 10) <= 1, `it sits 10px above its trigger (${row.top - top.bottom})`)
    assert.ok(Math.abs((top.left + top.right) / 2 - row.x) <= 1, "centered on it")
    assert.ok(await sameElement(), "the trigger is the element it was before the tooltip mounted")
    assert.equal(await page.evaluate(() => document.querySelector('[data-tip-row="2"]')!.getAttribute("aria-describedby") === document.querySelector('[role="tooltip"]')!.id), true, "the trigger names the tooltip as its description")

    // A delta while it is open keeps it open, on the same element.
    await fixture(page, "delta")
    await pause()
    assert.equal((await bubble(page))?.text, "Pin thread 3")
    assert.ok(await sameElement())

    // Onto the next row (side "left"): one tooltip, the new one, to the left of its trigger.
    const next = await rowBox(page, 3)
    await page.mouse.move(next.x, next.y, { steps: 4 })
    await pause()
    const left = await bubble(page)
    assert.equal(left?.count, 1)
    assert.equal(left?.text, "Pin thread 4")
    assert.ok(Math.abs(next.left - left!.right - 10) <= 1, `it sits 10px left of its trigger (${next.left - left!.right})`)

    // Away from the rows: closed, and Radix gone again.
    await page.mouse.move(20, 20, { steps: 4 })
    await pause()
    assert.equal(await bubble(page), null, "leaving closes it")
    await reset(page)
    await fixture(page, "delta")
    assert.deepEqual(radixIn(await rendered(page)), {}, "a closed tooltip unmounts Radix again")
    assert.ok(await sameElement())

    // The row's own handlers and ref saw it all.
    const seen = await fixture(page, "seen")
    assert.ok(seen[2]!.moves > 0 && seen[3]!.moves > 0, "the row's own pointer handler still runs")
    assert.ok((await fixture(page, "refsHold")).every(Boolean), "the row's own ref names its element")

    // A click: the row's handlers run, and the tooltip closes and stays closed for the click's focus.
    await page.mouse.move(row.x, row.y, { steps: 4 })
    await pause()
    assert.equal((await bubble(page))?.text, "Pin thread 3")
    await page.mouse.down()
    await page.mouse.up()
    await pause()
    assert.equal(await bubble(page), null, "a click closes it")
    const clicked = await fixture(page, "seen")
    assert.equal(clicked[2]!.downs, 1)
    assert.equal(clicked[2]!.clicks, 1)
    assert.ok(await sameElement())
    await page.mouse.move(20, 20, { steps: 4 })

    // Keyboard: Tab from the clicked row onto the next opens that row's tooltip; Tab again moves it on.
    await page.keyboard.press("Tab")
    await pause()
    assert.equal((await bubble(page))?.text, "Pin thread 4", "keyboard focus opens it")
    await page.keyboard.press("Tab")
    await pause()
    const tabbed = await bubble(page)
    assert.equal(tabbed?.count, 1)
    assert.equal(tabbed?.text, "Pin thread 5", "and the next focus moves it on")
    await page.keyboard.press("Escape")
    await pause()
    assert.equal(await bubble(page), null, "Escape closes it")

    // Disabled: a hover opens nothing (the rail, while a square is dragged).
    await fixture(page, "setDisabled", 6)
    const disabled = await rowBox(page, 6)
    await page.mouse.move(disabled.x, disabled.y, { steps: 4 })
    await pause()
    assert.equal(await bubble(page), null, "a disabled tooltip stays shut")
    await page.mouse.move(20, 20, { steps: 4 })
  })
})

test("on a phone, a tap puts up no tooltip and mounts none, and a help bubble still opens on tap", { skip: !baseUrl, timeout: 60_000 }, async () => {
  await onFixture({ width: 390, height: 844, isMobile: true, hasTouch: true }, async (page) => {
    await reset(page)
    for (const row of [1, 4, 7]) {
      const box = await rowBox(page, row)
      await page.touchscreen.tap(box.x, box.y)
      await pause()
      assert.equal(await bubble(page), null, `a tap on row ${row + 1} puts up no tooltip`)
    }
    assert.deepEqual(radixIn(await rendered(page)), {}, "and mounts nothing of Radix")
    assert.deepEqual((await fixture(page, "seen")).filter((s) => s.clicks > 0).length, 3, "each tap is the row's click")

    const help = await page.evaluate(() => {
      const box = document.querySelector("[data-tip-help]")!.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    })
    await page.touchscreen.tap(help.x, help.y)
    await pause()
    assert.equal((await bubble(page))?.text, "What this setting does, at length", "the help bubble opens on tap")
  })
})

test("a long help bubble opened at the screen's edge stands wholly on screen, from its first frame", { skip: !baseUrl, timeout: 60_000 }, async () => {
  for (const viewport of [{ width: 1024, height: 768, hasTouch: true }, { width: 390, height: 844, isMobile: true, hasTouch: true }]) {
    await onFixture(viewport, async (page) => {
      // Every frame the bubble is drawn in, from the one it mounts in: a bubble placed off screen and then
      // moved would flash where it does not belong.
      await page.evaluate(() => {
        const w = window as unknown as { __frames: { top: number; bottom: number; left: number; right: number; visible: boolean }[] }
        w.__frames = []
        const record = () => {
          const el = document.querySelector('[role="tooltip"]')
          if (el) {
            const box = el.getBoundingClientRect()
            w.__frames.push({ top: box.top, bottom: box.bottom, left: box.left, right: box.right, visible: getComputedStyle(el).visibility !== "hidden" })
          }
          requestAnimationFrame(record)
        }
        new MutationObserver(() => {
          const el = document.querySelector('[role="tooltip"]')
          if (el && w.__frames.length === 0) {
            const box = el.getBoundingClientRect()
            w.__frames.push({ top: box.top, bottom: box.bottom, left: box.left, right: box.right, visible: getComputedStyle(el).visibility !== "hidden" })
          }
        }).observe(document.body, { childList: true, subtree: true })
        requestAnimationFrame(record)
      })
      const help = await page.evaluate(() => {
        const box = document.querySelector("[data-tip-help-low]")!.getBoundingClientRect()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      })
      await page.touchscreen.tap(help.x, help.y)
      await pause(300)
      const shown = await bubble(page)
      assert.ok(shown && shown.text.startsWith("Paragraph 1"), `the long help opens on tap at ${viewport.width}px`)
      assert.ok(shown.bottom - shown.top > 100, "it is a tall paragraph")
      const frames = await page.evaluate(() => (window as unknown as { __frames: { top: number; bottom: number; left: number; right: number; visible: boolean }[] }).__frames)
      const off = frames.filter((f) => f.visible && (f.top < 0 || f.left < 0 || f.bottom > viewport.height || f.right > viewport.width))
      assert.deepEqual(off, [], `at ${viewport.width}x${viewport.height}, no frame draws the bubble past the screen's edge (${JSON.stringify(shown)})`)
    })
  }
})

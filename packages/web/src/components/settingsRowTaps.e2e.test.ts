import assert from "node:assert/strict"
import test from "node:test"

// What a tap in Settings reaches, point by point, at a desktop width and a phone's. Only a real hit test can say
// so: an icon that paints above the row's surface swallows the tap, and a gap beside a button gives it to the
// row, and both look the same as a row that works. Run it with
// `nub run test:e2e -- packages/web/src/components/settingsRowTaps.e2e.test.ts`, or start `vite` in packages/web and set the URL to its origin.
const baseUrl = process.env.FRIZZ_SETTINGS_ROW_TAPS_E2E_URL

for (const [surface, viewport] of [
  ["desktop", { width: 900, height: 1000 }],
  ["phone", { width: 390, height: 844, isMobile: true, hasTouch: true }],
] as const) {
  test(`every point of a Settings row reaches a target, and the end of a row reaches its control (${surface})`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    const browser = await launchHeadless()
    try {
      const page = await browser.newPage()
      await page.setViewport(viewport)
      await page.goto(`${baseUrl}/settings-formatting-fixture.html?notifications=default`, { waitUntil: "networkidle0" })
      await page.waitForSelector('[data-setting="github"] [data-external-mark]')
      const found = await page.evaluate(async () => {
        await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {})))
        // Every point of `box` whose topmost element is inside `within` but not inside one of `targets`. The
        // card's rounded corners clip its first and last row, and a point there is on the card, not the row.
        const misses = (box: DOMRect, within: Element, targets: string) => {
          const out = new Set<string>()
          for (let y = Math.ceil(box.top) + 1.5; y < box.bottom - 1; y++) {
            for (let x = Math.ceil(box.left) + 1.5; x < box.right - 1; x++) {
              const hit = document.elementFromPoint(x, y)
              if (!hit || !within.contains(hit) || hit.closest(targets)) continue
              out.add(`<${hit.tagName.toLowerCase()} class="${hit.getAttribute("class") ?? ""}">`)
            }
          }
          return [...out]
        }
        const centered = (el: Element) => { el.scrollIntoView({ block: "center", behavior: "instant" }); return el.getBoundingClientRect() }
        const rows = [...document.querySelectorAll<HTMLElement>("[data-press-row][data-setting]")].map((row) => (
          { name: row.dataset.setting!, misses: misses(centered(row), row, "[data-setting-press], button") }
        ))
        const ends = [...document.querySelectorAll<HTMLElement>("[data-row-end]:has(button)")].map((end) => {
          const row = end.closest<HTMLElement>("[data-setting]") ?? end.parentElement!.parentElement!
          const box = centered(end), around = row.getBoundingClientRect()
          const button = end.querySelector("button")!.getBoundingClientRect()
          return {
            name: row.dataset.setting ?? "allow-notifications",
            misses: misses(box, row, "[data-row-end] button"),
            // To the row's top, right and bottom edges, and some way before the control itself.
            short: [box.top - around.top, around.right - box.right, around.bottom - box.bottom].some((gap) => gap > 1.01) || button.left - box.left < 6,
          }
        })
        // And no target grows over its neighbor: each button, segment and tile keeps every point it is drawn on.
        const robbed = [...document.querySelectorAll<HTMLElement>("[data-row-end] button, [data-palette]")].flatMap((button) => {
          const box = centered(button)
          const others = new Set<string>()
          for (let x = Math.ceil(box.left) + 0.5; x < box.right - 1; x++) {
            const hit = document.elementFromPoint(x, box.top + box.height / 2)
            if (!button.contains(hit)) others.add(hit?.closest("button")?.textContent || hit?.tagName || "nothing")
          }
          return others.size > 0 ? [{ button: button.textContent || button.ariaLabel, others: [...others] }] : []
        })
        const palette = document.querySelector('[data-setting="palette"]')!
        const tiles = centered(palette.querySelector("[data-palette-picker]")!), card = palette.getBoundingClientRect()
        return { rows, ends, robbed, palette: misses(new DOMRect(card.left, tiles.top, card.width, card.bottom - tiles.top), palette, "[data-palette]") }
      })
      for (const name of ["github", "changelog", "wrap-code", "queue-order"]) assert.ok(found.rows.some((r) => r.name === name), `${name} is a whole row`)
      for (const name of ["github", "changelog", "wrap-code", "theme", "allow-notifications"]) assert.ok(found.ends.some((r) => r.name === name), `${name} has a control at its end`)
      assert.deepEqual(found.rows.filter((r) => r.misses.length > 0), [], "no point of a whole row is dead")
      assert.deepEqual(found.ends.filter((r) => r.misses.length > 0 || r.short), [], "the end of every row is its control's")
      assert.ok(!found.rows.some((r) => r.name === "theme"), "three choices leave the row nothing sure to do")
      // A press beside a two-choice row's segments moves to the other choice, there and back.
      const order = async () => page.$eval('[data-setting="queue-order"] [data-segment][data-on]', (el) => el.textContent)
      const first = await order()
      const press = async () => { await page.$eval('[data-setting="queue-order"] [data-setting-press]', (el) => (el as HTMLElement).click()); return order() }
      assert.notEqual(await press(), first)
      assert.equal(await press(), first)
      assert.deepEqual(found.robbed, [], "no target covers part of its neighbor")
      assert.deepEqual(found.palette, [], "no gap between or beside the palette's tiles is dead")

      // Blocked notifications draw a 22px copy button beside an address: its target is a finger's, to the card's edge.
      await page.goto(`${baseUrl}/settings-formatting-fixture.html`, { waitUntil: "networkidle0" })
      const copy = await (await page.waitForSelector('button[aria-label="Copy address"]'))!.evaluate((button) => {
        button.scrollIntoView({ block: "center", behavior: "instant" })
        const box = button.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2
        const reach = (dx: number, dy: number) => { let n = 0; while (n < 60 && button.contains(document.elementFromPoint(x + dx * (n + 1), y + dy * (n + 1)))) n++; return n }
        return { width: reach(-1, 0) + reach(1, 0) + 1, height: reach(0, -1) + reach(0, 1) + 1 }
      })
      assert.ok(copy.width >= 41 && copy.height >= 43, `the copy button's target is ${copy.width} by ${copy.height}`)
    } finally {
      await browser.close()
    }
  })
}

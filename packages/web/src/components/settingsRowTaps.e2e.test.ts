import assert from "node:assert/strict"
import test from "node:test"

// A Settings row that is one target (a link or a press) takes a tap anywhere on it. Only a real hit test can
// say so: an icon or an arrow that paints above the row's surface swallows the tap and looks the same. Run it
// with `nub run test:e2e -- packages/web/src/components/settingsRowTaps.e2e.test.ts`, or start `vite` in packages/web and set the URL to its origin.
const baseUrl = process.env.FRIZZ_SETTINGS_ROW_TAPS_E2E_URL

test("a tap anywhere on a whole Settings row reaches its link, its press or its control", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 900, height: 1000 })
    await page.goto(`${baseUrl}/settings-formatting-fixture.html`, { waitUntil: "networkidle0" })
    await page.waitForSelector('[data-setting="github"] [data-external-mark]')
    const rows = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-press-row][data-setting]")].map((row) => {
      row.scrollIntoView({ block: "center", behavior: "instant" })
      const box = row.getBoundingClientRect()
      const dead = new Set<string>()
      for (let y = Math.ceil(box.top) + 1.5; y < box.bottom - 1; y++) {
        for (let x = Math.ceil(box.left) + 1.5; x < box.right - 1; x++) {
          const hit = document.elementFromPoint(x, y)
          // The card's rounded corners clip the first and last row, so a point there is on the card, not the row.
          if (!hit || !row.contains(hit) || hit.closest("[data-setting-press], button")) continue
          dead.add(`<${hit.tagName.toLowerCase()} class="${hit.getAttribute("class") ?? ""}">`)
        }
      }
      return { row: row.dataset.setting, dead: [...dead] }
    }))
    for (const name of ["github", "changelog", "wrap-code"]) assert.ok(rows.some((r) => r.row === name), `${name} is a whole row`)
    assert.deepEqual(rows.filter((r) => r.dead.length > 0), [])
  } finally {
    await browser.close()
  }
})

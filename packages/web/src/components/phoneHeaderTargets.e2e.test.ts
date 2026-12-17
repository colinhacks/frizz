import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

// A TAP IN THE PHONE BOARD HEADER OPENS THE BUTTON WHOSE ICON IS NEAREST (PhoneSettingsButton PHONE_HEADER_HIT_SPLIT).
// The label tag, the search and the gear draw their 44px circles 37-38px apart on negative margins, so each pair
// of circles shares 6-7px. Until 2026-12-17 the later button took all of it, and a tap nearer the glass than the
// gear opened Settings. A tap at a button's center cannot see that, so this hit-tests every quarter pixel across
// the three buttons, through the row's middle and 5px above and below the 44px circles, and asks that each
// lands on the button whose icon's center is nearest: no seam off its midpoint, and no dead strip between two.
//
// Real server, one thread on the board (labeled here, so the tag is drawn):
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs repo> > stack.log 2>&1
//   nub scripts/seed-phone-board.mjs --home=<home> --project=<launcher.id>=<launcher.dir>=1,0,0,0,0,0
//   FRIZZ_PHONE_HEADER_TARGETS_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
const url = process.env.FRIZZ_PHONE_HEADER_TARGETS_E2E_URL?.replace(/\/$/, "")

const BUTTONS = ["[data-phone-label-filter]", "[data-mobile-search]", "[data-mobile-settings]"] as const

test("a tap in the phone header opens the tag, search or gear whose icon is nearest", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${new URL(url!).origin}/`, new URL(url!).pathname.split("/")[2])
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  await api.mutate("settingsSet", { ...settings, threadLabels: true })
  // A freshly seeded thread reaches the board once the tailer has folded its transcript.
  let slug: string | undefined
  for (const deadline = Date.now() + 10_000; !slug && Date.now() < deadline; await new Promise((r) => setTimeout(r, 200))) {
    slug = ((await api.query("board")) as { threads: { id: string }[] }).threads[0]?.id
  }
  assert.ok(slug, "the board has a thread to label (seed one, see the header)")
  await api.mutate("editThreadLabels", { slug, add: ["ui"] })

  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page: Page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(url!, { waitUntil: "networkidle2" })
    for (const selector of BUTTONS) await page.waitForSelector(selector)

    const owner = (x: number, y: number) =>
      page.evaluate((x, y, buttons) => {
        const button = document.elementFromPoint(x, y)?.closest("button")
        return buttons.find((selector) => button?.matches(selector)) ?? null
      }, x, y, [...BUTTONS])
    const icons = await page.evaluate((buttons) => buttons.map((selector) => {
      const button = document.querySelector(selector)!
      const icon = button.querySelector("svg")!.getBoundingClientRect()
      const box = button.getBoundingClientRect()
      return { center: icon.left + icon.width / 2, left: box.left, right: box.right, top: box.top, bottom: box.bottom }
    }), [...BUTTONS])
    const nearest = (x: number) => BUTTONS[icons.reduce((best, icon, i) => (Math.abs(icon.center - x) < Math.abs(icons[best]!.center - x) ? i : best), 0)]
    const from = icons[0]!.left + 1
    const to = icons.at(-1)!.right - 1
    const rows = [(icons[0]!.top + icons[0]!.bottom) / 2, icons[0]!.top - 5, icons[0]!.bottom + 5]
    for (const y of rows) {
      for (let x = from; x <= to; x += 0.25) {
        // Within a pixel of a midpoint is the browser's hit-test rounding (Chromium answers up to 0.75px early);
        // the overlap this guards against was 4px.
        const tie = icons.slice(1).some((icon, i) => Math.abs(x - (icon.center + icons[i]!.center) / 2) <= 1)
        if (tie) continue
        assert.equal(await owner(x, y), nearest(x), `a tap at x=${x}, y=${y.toFixed(1)} opens the button with the nearest icon`)
      }
    }
    // The ‹ and a project's title (a button; the Console's is plain text) meet across the row's gap too: no
    // pixel between them opens nothing.
    const pair = await page.evaluate(() => {
      const [back, title] = ["[data-mobile-projects]", "button[data-mobile-board-title]"].map((selector) => document.querySelector(selector))
      return back && title && back !== title ? { back: back.getBoundingClientRect().right, title: title.getBoundingClientRect().left } : null
    })
    assert.ok(pair, "a project board draws the ‹ and its title as a button")
    for (const y of rows) {
      for (let x = Math.floor(pair.back) - 1; x <= Math.ceil(pair.title); x += 0.25) {
        const hit = await page.evaluate((x, y) => document.elementFromPoint(x, y)?.closest("[data-mobile-projects], button[data-mobile-board-title]") !== null, x, y)
        assert.ok(hit, `a tap at x=${x}, y=${y.toFixed(1)}, between the ‹ and the title, opens one of them`)
      }
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

// THE PHONE BOARD HEADER'S BUTTONS EACH OWN THEIR OWN SIDE OF EVERY SEAM (PhoneSettingsButton PHONE_HEADER_HIT_X).
// The label tag, the search and the gear sat 37-38px apart on negative margins until 2026-12-17, so each pair of
// 44px targets shared 6-7px and a tap on the right side of the search opened Settings. A tap at a button's
// center cannot see that, so this hit-tests the rightmost pixel inside each button, a point on each side of
// each seam and every pixel between two buttons.
//
// Real server, one thread on the board (labeled here, so the tag is drawn):
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs repo> > stack.log 2>&1
//   nub scripts/seed-phone-board.mjs --home=<home> --project=<launcher.id>=<launcher.dir>=1,0,0,0,0,0
//   FRIZZ_PHONE_HEADER_TARGETS_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
const url = process.env.FRIZZ_PHONE_HEADER_TARGETS_E2E_URL?.replace(/\/$/, "")

const BUTTONS = ["[data-phone-label-filter]", "[data-mobile-search]", "[data-mobile-settings]"] as const

test("the phone header's tag, search and gear each own their side of every seam", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${new URL(url!).origin}/`, new URL(url!).pathname.split("/")[2])
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  await api.mutate("settingsSet", { ...settings, threadLabels: true })
  const board = (await api.query("board")) as { threads: { id: string }[] }
  const slug = board.threads[0]?.id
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
    const rects = await page.evaluate((buttons) => buttons.map((selector) => {
      const r = document.querySelector(selector)!.getBoundingClientRect()
      return { left: r.left, right: r.right, middle: r.top + r.height / 2 }
    }), [...BUTTONS])

    for (let i = 0; i < BUTTONS.length - 1; i++) {
      const [a, b] = [rects[i]!, rects[i + 1]!]
      const [left, right] = [BUTTONS[i]!, BUTTONS[i + 1]!]
      assert.equal(await owner(a.right - 0.5, a.middle), left, `the rightmost pixel inside ${left} is its own`)
      assert.equal(await owner(b.left + 0.5, b.middle), right, `the leftmost pixel inside ${right} is its own`)
      assert.ok(b.left >= a.right, `${left} and ${right} do not overlap (${a.right} > ${b.left})`)
      // The row's gap between two buttons is no dead strip: each pixel of it opens one of them.
      for (let x = Math.floor(a.right); x < Math.ceil(b.left); x++) {
        assert.ok(await owner(x + 0.5, a.middle), `a tap at x=${x + 0.5}, between ${left} and ${right}, opens one of them`)
      }
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

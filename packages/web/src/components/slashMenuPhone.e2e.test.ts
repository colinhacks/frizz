import assert from "node:assert/strict"
import test from "node:test"

// FRIZZ_SLASH_MENU_PHONE_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_SLASH_MENU_PHONE_E2E_URL

type Move = { prevented: boolean; cancelable: boolean }

// THE `/` MENU SCROLLS ON A PHONE, and a long description leaves the rest of the list in view. The phone's
// new-thread page is a modal dialog whose scroll lock cancelled every touchmove on the menu, which is
// portaled outside it (ui/AnchoredLayer), so a list of a hundred skills showed its first few and no more.
// And a description written for the model, at the 1024-character cap, filled the whole menu with its
// highlighted row. Trusted touch events (Input.dispatchTouchEvent), as a finger sends them.
test("on the phone's new-thread page the / menu scrolls, and a long description keeps the list in view", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))

  try {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await page.evaluateOnNewDocument(() => {
      const w = window as unknown as { moves: Move[] }
      w.moves = []
      // On window, in the bubble phase: after react-remove-scroll's document listeners.
      window.addEventListener("touchmove", (e) => w.moves.push({ prevented: e.defaultPrevented, cancelable: e.cancelable }), { passive: true })
    })
    await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone&skills`, { waitUntil: "networkidle0" })
    const prompt = "[data-phone-new-thread] textarea"
    await page.waitForSelector(prompt)
    await page.waitForFunction(() => {
      const dialog = document.querySelector("[data-sheet-phase]:has([data-phone-new-thread])")
      return dialog?.getAttribute("data-sheet-phase") === "open" && dialog.getAnimations().length === 0
    })
    await page.focus(prompt)
    await page.keyboard.type("/")
    await page.waitForSelector("[data-slash-menu] [data-full-description]")

    const menu = await page.$eval("[data-slash-menu]", (el) => {
      const r = el.getBoundingClientRect()
      const rows = [...el.querySelectorAll("button")].filter((row) => {
        const b = row.getBoundingClientRect()
        return b.top >= r.top && b.bottom <= r.bottom
      })
      return { x: r.left + r.width / 2, bottom: r.bottom, wholeRowsInView: rows.length }
    })
    assert.ok(menu.wholeRowsInView >= 3, `the long description leaves other rows in view: ${menu.wholeRowsInView} whole rows`)

    const drag = async (x: number, y: number) => {
      await page.evaluate(() => { (window as unknown as { moves: Move[] }).moves = [] })
      await page.touchscreen.touchStart(x, y)
      for (let step = 1; step <= 6; step++) await page.touchscreen.touchMove(x, y - (60 * step) / 6)
      await page.touchscreen.touchEnd()
      await new Promise((resolve) => setTimeout(resolve, 500))
      return page.evaluate(() => (window as unknown as { moves: Move[] }).moves)
    }

    const description = await page.$eval("[data-full-description]", (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.left + 40, y: r.top + r.height / 2, overflows: el.scrollHeight > el.clientHeight }
    })
    assert.ok(description.overflows, "the 1024-character description is cut to a few lines")
    const onDescription = await drag(description.x, description.y)
    assert.ok(onDescription.every((m) => !m.prevented), `no touchmove on the description is cancelled: ${JSON.stringify(onDescription)}`)
    assert.ok(await page.$eval("[data-full-description]", (el) => el.scrollTop) > 0, "the description scrolls to its rest")

    const onList = await drag(menu.x, menu.bottom - 20)
    assert.ok(onList.every((m) => !m.prevented), `no touchmove on the list is cancelled: ${JSON.stringify(onList)}`)
    assert.ok(await page.$eval("[data-slash-menu]", (el) => el.scrollTop) > 0, "the list scrolls")
    assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
  } finally {
    await browser.close()
  }
})

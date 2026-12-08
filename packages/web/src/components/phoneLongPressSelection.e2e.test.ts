import assert from "node:assert/strict"
import test from "node:test"

// A HOLD ON A ROW SELECTS NOTHING (lib/longPress.ts holdPage). The project's sheet opens at 500ms, the
// same moment iOS's own hold-to-select fires, and by then the sheet's scrim was under the finger: iOS
// selected the whole page behind it and raised Copy / Look Up over the sheet. A headless Chrome has no
// hold-to-select, so this pins the mechanism instead: the page is unselectable for as long as the finger
// is down (iOS reads that at the moment it fires), a selection that got in anyway is gone on the lift, and
// the page is selectable again afterwards, so nothing else loses its text selection.
//
// Real server, one project:
//   git init app
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs app>
//   FRIZZ_PHONE_LONG_PRESS_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
const baseUrl = process.env.FRIZZ_PHONE_LONG_PRESS_E2E_URL

test("a hold on a Projects row leaves nothing selected, and the page selectable after", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const projects = (await createRpcClient(`${baseUrl}/`).query("projectsList")) as { slug: string; builtin?: string }[]
  const project = projects.find((p) => !p.builtin)
  assert.ok(project, `the stack lists a project: ${JSON.stringify(projects)}`)
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/project/${project.slug}`, { waitUntil: "networkidle2" })
    await page.click("[data-mobile-projects]")
    const row = `[data-mobile-project-row="${project.slug}"]`
    // The sheet's first page, whichever it opens on: its menu, or the settings when the menu would be one row.
    const SHEET_UP = "[data-mobile-project-sheet] [data-mobile-project-settings], [data-mobile-project-sheet] [data-mobile-project-settings-page]"
    await page.waitForSelector(row, { visible: true })

    const pageState = () => page.evaluate(() => {
      const probe = document.createElement("p")
      probe.textContent = "probe"
      document.body.append(probe)
      const style = getComputedStyle(probe)
      const selectable = style.userSelect !== "none" && style.webkitUserSelect !== "none"
      const event = new Event("selectstart", { bubbles: true, cancelable: true })
      probe.dispatchEvent(event)
      probe.remove()
      return { selectable, selectStartAllowed: !event.defaultPrevented, selected: document.getSelection()?.isCollapsed === false }
    })
    assert.deepEqual(await pageState(), { selectable: true, selectStartAllowed: true, selected: false }, "selectable before the hold")

    const box = (await (await page.$(row))!.boundingBox())!
    await page.touchscreen.touchStart(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForSelector(SHEET_UP, { visible: true, timeout: 5_000 })

    // The finger is still down and the sheet is up: this is the moment iOS's hold fires.
    const held = await pageState()
    assert.equal(held.selectable, false, "nothing on the page is selectable while the finger holds")
    assert.equal(held.selectStartAllowed, false, "a selection cannot start while the finger holds")
    // What iOS did: select the page under the finger. The lift has to take it away.
    await page.evaluate(() => document.getSelection()?.selectAllChildren(document.body))
    assert.equal((await pageState()).selected, true, "the stand-in selection is there")

    await page.touchscreen.touchEnd()
    assert.deepEqual(await pageState(), { selectable: true, selectStartAllowed: true, selected: false }, "the lift clears the selection and gives the page back")

    // The sheet is still up, and still the one the hold opened.
    assert.ok(await page.$(SHEET_UP))

    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector("[data-mobile-project-sheet]"), { timeout: 5_000 })

    // The page leaving the foreground mid-hold (an app switch, a system gesture) gives it back with the
    // finger still down, since the touch's own end may never arrive.
    for (const [target, type] of [["window", "blur"], ["document", "visibilitychange"]] as const) {
      await page.touchscreen.touchStart(box.x + box.width / 2, box.y + box.height / 2)
      await page.waitForSelector(SHEET_UP, { visible: true, timeout: 5_000 })
      assert.equal((await pageState()).selectable, false, `held before the ${type}`)
      await page.evaluate((t, ty) => (t === "window" ? window : document).dispatchEvent(new Event(ty)), target, type)
      assert.equal((await pageState()).selectable, true, `a ${type} on the ${target} gives the page back`)
      await page.touchscreen.touchEnd()
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => !document.querySelector("[data-mobile-project-sheet]"), { timeout: 5_000 })
    }

    // A plain tap is a hold that ends early: it gives the page back too.
    await page.touchscreen.touchStart(box.x + box.width / 2, box.y + box.height / 2)
    await page.touchscreen.touchEnd()
    assert.deepEqual(await pageState(), { selectable: true, selectStartAllowed: true, selected: false }, "a tap leaves the page selectable")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

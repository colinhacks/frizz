import assert from "node:assert/strict"
import test from "node:test"

// FRIZZ_PHONE_KEYBOARD_PAN_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_PHONE_KEYBOARD_PAN_E2E_URL

// WITH THE KEYBOARD UP, A LAYER OVER A LONG LIST STAYS WHERE IT IS (lib/keyboardInset useUndoKeyboardPan). iOS
// pans the page to reveal a field at its bottom, which slid a thread up off the list it was opened over. Headless
// Chrome has no keyboard, so this shortens the visual viewport and scrolls the page as the pan does, and asks that
// the page goes back to where the list stood, with the field and a sheet's buttons on the keyboard.
//
// The last case is the comment sheet's layout on a small phone: its buttons are drawn inside the sheet's body, under
// the field, and the sheet is taller than what the keyboard leaves. With the pan undone, nothing but the sheet
// itself can bring the field and its buttons back into view (SheetKeyboardFooter).
const cases = [
  { layer: "thread page", query: "over=list", screen: 844, visible: 500 },
  { layer: "sheet", query: "over=sheet", screen: 844, visible: 500 },
  { layer: "sheet taller than the screen", query: "over=sheet&rows=30", screen: 844, visible: 500 },
  { layer: "sheet with its buttons in its body, on a small screen", query: "over=sheet&rows=12&inner", screen: 664, visible: 310 },
  // The ⋯ sheet's Labels, Custom snooze and Goal pages: a field and no buttons under it (MobileBottomSheet
  // useSheetKeyboard). The sheet itself rides the keyboard, so the field is lifted and the pan undone all the same.
  { layer: "sheet with a field and no buttons", query: "over=sheet&rows=30&bare", screen: 844, visible: 500 },
] as const

for (const { layer, query, screen, visible } of cases) {
  test(`a keyboard's pan is undone under a phone's ${layer}, back to where the list behind it stood`, { skip: !baseUrl, timeout: 90_000 }, async () => {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    const browser = await launchHeadless()
    try {
      const page = await browser.newPage()
      await page.setViewport({ width: 390, height: screen, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
      await page.evaluateOnNewDocument((visible) => {
        const w = window as unknown as { keyboard: boolean }
        w.keyboard = false
        const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "height")!
        Object.defineProperty(VisualViewport.prototype, "height", { configurable: true, get() { return w.keyboard ? visible : height.get!.call(this) } })
      }, visible)
      await page.goto(`${baseUrl}/phone-composer-bar-fixture.html?${query}&listAt=700`, { waitUntil: "networkidle0" })
      const field = "[role=dialog] textarea"
      await page.waitForSelector(field)
      await page.waitForFunction(() => document.getAnimations().length === 0)
      assert.equal(await page.evaluate(() => window.scrollY), 700, "control: the list stands where the reader left it")

      await page.$eval(field, (el) => (el as HTMLTextAreaElement).focus({ preventScroll: true }))
      await page.evaluate((visible) => {
        (window as unknown as { keyboard: boolean }).keyboard = true
        window.visualViewport!.dispatchEvent(new Event("resize"))
        window.scrollTo(0, 700 + (innerHeight - visible))
      }, visible)
      await page.waitForFunction(() => window.scrollY === 700, { timeout: 5_000 })
      // The band a field can be seen in is what the sheet or page leaves above its own buttons, over the keyboard,
      // and a sheet's buttons sit in that band too.
      await page.waitForFunction((sel, visible) => {
        const act = document.querySelector("[data-sheet-act]")
        return document.querySelector(sel)!.getBoundingClientRect().bottom <= visible && (!act || act.getBoundingClientRect().bottom <= visible)
      }, { timeout: 5_000 }, field, visible)
      // Over a shrunken toolbar iOS lays the page out short as the keyboard rises, then at full height with no
      // viewport event to say so: the bar follows its panel's own box.
      if (layer === "thread page") {
        const short = (px: number) => page.$eval(field, (el, px) => {
          let panel = el.parentElement!
          while (getComputedStyle(panel).position !== "fixed") panel = panel.parentElement!
          panel.style.height = px ? `${panel.offsetHeight - px}px` : ""
        }, px)
        const fieldBottom = () => page.$eval(field, (el) => Math.round(el.getBoundingClientRect().bottom))
        const before = await fieldBottom()
        const frames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        await short(40)
        await page.evaluate(() => window.visualViewport!.dispatchEvent(new Event("resize")))
        await frames()
        await short(0)
        await frames()
        assert.equal(await fieldBottom(), before, "the field is back where it was on the keyboard")
      }
    } finally {
      await browser.close()
    }
  })
}

// A field taller than what the keyboard leaves cannot all be shown, so it is the line being written that has to be.
test("the keyboard leaves the caret's line in view in a sheet's field taller than the space above it", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 390, height: 664, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await page.evaluateOnNewDocument(() => {
      const w = window as unknown as { keyboard: boolean }
      const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "height")!
      Object.defineProperty(VisualViewport.prototype, "height", { configurable: true, get() { return w.keyboard ? 310 : height.get!.call(this) } })
    })
    for (const line of ["first", "last"] as const) {
      await page.goto(`${baseUrl}/phone-composer-bar-fixture.html?over=sheet&inner&rows=4&fieldRows=8`, { waitUntil: "networkidle0" })
      await page.waitForSelector("[role=dialog] textarea")
      await page.waitForFunction(() => document.getAnimations().length === 0)
      const at = await page.evaluate(async (line) => {
        const field = document.querySelector<HTMLTextAreaElement>("[role=dialog] textarea")!
        field.value = Array.from({ length: 8 }, (_, i) => `line ${i + 1}`).join("\n")
        const caret = line === "first" ? 0 : field.value.length
        field.setSelectionRange(caret, caret)
        field.focus({ preventScroll: true })
        ;(window as unknown as { keyboard: boolean }).keyboard = true
        window.visualViewport!.dispatchEvent(new Event("resize"))
        await new Promise((resolve) => setTimeout(resolve, 500))
        const view = document.querySelector("[role=dialog] [data-scroll-view]")!.getBoundingClientRect()
        const box = field.getBoundingClientRect()
        return { view: [view.top, view.bottom], box: [box.top, box.bottom], line: parseFloat(getComputedStyle(field).lineHeight) }
      }, line)
      const pad = 13 // the field's padding and border
      const top = line === "first" ? at.box[0]! + pad : at.box[1]! - pad - at.line
      assert.ok(at.box[1]! - at.box[0]! > at.view[1]! - at.view[0]!, `control: the field is taller than the space: ${JSON.stringify(at)}`)
      assert.ok(top >= at.view[0]! - 1 && top + at.line <= at.view[1]! + 1, `the ${line} line is in view: ${JSON.stringify(at)}`)
    }
  } finally {
    await browser.close()
  }
})

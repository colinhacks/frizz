import assert from "node:assert/strict"
import test from "node:test"

// FRIZZ_PHONE_KEYBOARD_PAN_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_PHONE_KEYBOARD_PAN_E2E_URL

// WITH THE KEYBOARD UP, A LAYER OVER A LONG LIST STAYS WHERE IT IS (lib/keyboardInset useUndoKeyboardPan). iOS
// pans the page to reveal a field at its bottom, which slid a thread up off the list it was opened over. Headless
// Chrome has no keyboard, so this shortens the visual viewport and scrolls the page as the pan does, and asks that
// the page goes back to where the list stood, with the field on the keyboard.
for (const [layer, query] of [["thread page", "over=list"], ["sheet", "over=sheet"], ["sheet taller than the screen", "over=sheet&rows=30"]] as const) {
  test(`a keyboard's pan is undone under a phone's ${layer}, back to where the list behind it stood`, { skip: !baseUrl, timeout: 90_000 }, async () => {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    const browser = await launchHeadless()
    try {
      const page = await browser.newPage()
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
      await page.evaluateOnNewDocument(() => {
        const w = window as unknown as { keyboard: boolean }
        w.keyboard = false
        const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "height")!
        Object.defineProperty(VisualViewport.prototype, "height", { configurable: true, get() { return w.keyboard ? 500 : height.get!.call(this) } })
      })
      await page.goto(`${baseUrl}/phone-composer-bar-fixture.html?${query}&listAt=700`, { waitUntil: "networkidle0" })
      const field = "[role=dialog] textarea"
      await page.waitForSelector(field)
      await page.waitForFunction(() => document.getAnimations().length === 0)
      assert.equal(await page.evaluate(() => window.scrollY), 700, "control: the list stands where the reader left it")

      await page.$eval(field, (el) => (el as HTMLTextAreaElement).focus({ preventScroll: true }))
      await page.evaluate(() => {
        (window as unknown as { keyboard: boolean }).keyboard = true
        window.visualViewport!.dispatchEvent(new Event("resize"))
        window.scrollTo(0, 1044)
      })
      await page.waitForFunction(() => window.scrollY === 700, { timeout: 5_000 })
      // The band a field can be seen in is what the sheet or page leaves above its own buttons, over the keyboard.
      await page.waitForFunction((sel) => document.querySelector(sel)!.getBoundingClientRect().bottom <= 500, { timeout: 5_000 }, field)
    } finally {
      await browser.close()
    }
  })
}

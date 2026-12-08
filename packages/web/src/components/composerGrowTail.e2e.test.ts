import assert from "node:assert/strict"
import test from "node:test"

// FRIZZ_COMPOSER_GROW_TAIL_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_COMPOSER_GROW_TAIL_E2E_URL

// THE PROMPT BOX MEASURES ITS TEXT WITHOUT THE TRANSCRIPT ABOVE IT SEEING (lib/textareaHeight.ts). It measured
// by collapsing to `height: auto` on every keystroke, and the layout that measurement forces grew the
// transcript's scroller for an instant: the browser clamped a reader at the bottom onto the shorter range, and
// the box springing back left them a line short for every line typed. From the third line on a phone that was
// past the tail band, and "Jump to latest" came up under a reader who had not moved (2026-12-08).
//
// Whether the browser applies that clamp at once or defers it depends on what else reads the page in that
// instant: on a real thread it did, over a bare fixture it does not. So this asks the cause, not the symptom:
// every time the box reads its height, the scroller above it must be the height it was at rest. Over
// phone-composer-bar-fixture.html, the real <Composer> under a scroller, a line typed at a time and then
// deleted again, so the box both grows and shrinks.

const SCROLLER = "[data-fixture-transcript]"
const PROMPT = "[data-phone-composer=bar] textarea"

test("the phone reply bar sizes itself without moving the transcript above it", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  try {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/phone-composer-bar-fixture.html`, { waitUntil: "networkidle0" })
    await page.waitForSelector(PROMPT)
    // Every read of the box's scrollHeight records the scroller's height at that instant.
    await page.evaluate((sel) => {
      const scroller = document.querySelector<HTMLElement>(sel)!
      const w = window as unknown as { measured: number[] }
      w.measured = []
      const own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")!
      Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", {
        configurable: true,
        get() {
          w.measured.push(scroller.clientHeight)
          return own.get!.call(this)
        },
      })
    }, SCROLLER)
    const frames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const state = () => page.evaluate((scrollerSel, promptSel) => {
      const scroller = document.querySelector<HTMLElement>(scrollerSel)!
      const w = window as unknown as { measured: number[] }
      const measured = w.measured
      w.measured = []
      return { clientHeight: scroller.clientHeight, scrollTop: scroller.scrollTop, prompt: document.querySelector<HTMLElement>(promptSel)!.offsetHeight, measured }
    }, SCROLLER, PROMPT)
    // A reader on the bottom, as tail-follow keeps them when the box grows.
    const pinToBottom = () => page.evaluate((sel) => {
      const scroller = document.querySelector<HTMLElement>(sel)!
      scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight
    }, SCROLLER)
    // One keystroke: the scroller is its resting height at every measurement, and the reader is where they were.
    const keystroke = async (label: string, press: () => Promise<void>) => {
      await pinToBottom()
      await frames()
      const before = await state()
      await press()
      await frames()
      const after = await state()
      assert.ok(after.measured.length > 0, `${label}: the box measured itself`)
      for (const height of after.measured) {
        assert.ok(height === before.clientHeight || height === after.clientHeight, `${label}: the transcript was ${height}px tall while the box measured, ${before.clientHeight}px before and ${after.clientHeight}px after`)
      }
      if (after.clientHeight === before.clientHeight) assert.equal(after.scrollTop, before.scrollTop, `${label}: the transcript moved`)
      return after
    }

    await page.focus(PROMPT)
    const start = (await state()).prompt
    for (let line = 1; line <= 5; line++) {
      for (const char of `L${line}`) await keystroke(`typing on line ${line}`, () => page.keyboard.type(char))
      await keystroke(`the newline after line ${line}`, async () => {
        await page.keyboard.down("Shift")
        await page.keyboard.press("Enter")
        await page.keyboard.up("Shift")
      })
    }
    const grown = (await state()).prompt
    assert.ok(grown > start + 60, `the box grew with its lines (${start}px to ${grown}px)`)
    let last = grown
    for (let i = 0; i < 15; i++) last = (await keystroke(`deleting, keystroke ${i + 1}`, () => page.keyboard.press("Backspace"))).prompt
    assert.equal(last, start, "the box shrank back to one line")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

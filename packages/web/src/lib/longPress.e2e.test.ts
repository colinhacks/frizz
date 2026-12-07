import assert from "node:assert/strict"
import test from "node:test"

// FRIZZ_LONG_PRESS_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_LONG_PRESS_E2E_URL

// A TAP ON A ROW IS A TAP, AND ONLY A HOLD OPENS ITS SHEET (lib/longPress.ts). The hold's timer is armed on
// pointerdown and was cleared only by pointerup, pointerleave or pointercancel, so when iOS Safari delivered
// a tap's click without a timely pointerup the row opened and its sheet rose 350ms later on top of it. The
// same gap sent the phone's Send button twice (phoneSendLongPress.e2e.test.ts, colinhacks/frizz#253). Each
// case is the order the events reach the row in (long-press-fixture.tsx, which records every tap and hold).
const CASES: { name: string; steps: (string | number)[]; presses: string[] }[] = [
  { name: "an ordinary tap", steps: ["pointerdown", 60, "pointerup", "click"], presses: ["tap"] },
  { name: "a click with no pointerup", steps: ["pointerdown", 60, "click"], presses: ["tap"] },
  { name: "a click whose pointerup comes after the timer", steps: ["pointerdown", 60, "click", 450, "pointerup"], presses: ["tap"] },
  { name: "a real long press", steps: ["pointerdown", 450, "pointerup", "click"], presses: ["hold"] },
]

test("a row's tap never also opens its sheet, and a hold does without the tap", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  try {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    for (const { name, steps, presses } of CASES) {
      await page.goto(new URL("long-press-fixture.html", baseUrl).href, { waitUntil: "networkidle0" })
      await page.waitForSelector("[data-long-press-row]")
      await page.evaluate(async (steps) => {
        const row = document.querySelector("[data-long-press-row]")!
        for (const step of steps) {
          if (typeof step === "number") await new Promise((resolve) => setTimeout(resolve, step))
          else if (step === "click") row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
          else row.dispatchEvent(new PointerEvent(step, { bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true, pointerId: 7 }))
        }
      }, steps)
      // Past the 350ms timer, from the last event.
      await new Promise((resolve) => setTimeout(resolve, 500))
      assert.deepEqual(await page.evaluate(() => (window as unknown as { presses: string[] }).presses), presses, name)
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

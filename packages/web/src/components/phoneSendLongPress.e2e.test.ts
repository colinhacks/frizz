import assert from "node:assert/strict"
import test from "node:test"

// FRIZZ_PHONE_SEND_LONG_PRESS_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_PHONE_SEND_LONG_PRESS_E2E_URL

// THE PHONE'S SEND BUTTON SENDS ONCE PER TAP. Holding it sends now (`onLongPressSend`, an interrupt), on a
// timer the press arms and its pointerup clears. A tap's click sent and left that timer armed, so when iOS
// Safari delivered the click without a timely pointerup, the timer fired 500ms later and sent the same words
// again as an interrupt: two identical bubbles, and a turn asked to stop (2026-12-01 and 2026-12-07, 575ms and
// 430ms apart in the audit log). Each case is the order the events reach the button in, on the real Composer
// in its phone bar layout (phone-composer-bar-fixture.tsx, which records every send).
const CASES: { name: string; steps: (string | number)[]; sends: { interrupt: boolean }[] }[] = [
  { name: "an ordinary tap", steps: ["pointerdown", 60, "pointerup", "click"], sends: [{ interrupt: false }] },
  { name: "a click with no pointerup", steps: ["pointerdown", 60, "click"], sends: [{ interrupt: false }] },
  { name: "a click whose pointerup comes after the timer", steps: ["pointerdown", 60, "click", 600, "pointerup"], sends: [{ interrupt: false }] },
  { name: "a real long press", steps: ["pointerdown", 600, "pointerup", "click"], sends: [{ interrupt: true }] },
]

test("the phone's Send button sends once per tap, and a hold sends now", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  try {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    for (const { name, steps, sends } of CASES) {
      await page.goto(new URL("phone-composer-bar-fixture.html", baseUrl).href, { waitUntil: "networkidle0" })
      await page.type("[data-phone-composer=bar] textarea", "Can this session end?")
      await page.waitForSelector("[data-phone-send]:not([disabled])")
      await page.evaluate(async (steps) => {
        const button = document.querySelector("[data-phone-send]")!
        for (const step of steps) {
          if (typeof step === "number") await new Promise((resolve) => setTimeout(resolve, step))
          else if (step === "click") button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
          else button.dispatchEvent(new PointerEvent(step, { bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true, pointerId: 7 }))
        }
      }, steps)
      // Past the 500ms timer, from the last event.
      await new Promise((resolve) => setTimeout(resolve, 700))
      const sent = await page.evaluate(() => (window as unknown as { sends: { text: string; interrupt: boolean }[] }).sends)
      assert.deepEqual(sent, sends.map((send) => ({ text: "Can this session end?", ...send })), name)
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

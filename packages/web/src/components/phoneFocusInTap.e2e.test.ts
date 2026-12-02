import assert from "node:assert/strict"
import test from "node:test"

// A FIELD PUT UP FOR TYPING ON A PHONE IS FOCUSED BEFORE THE TAP'S HANDLER RETURNS (lib/focusInTap.ts):
// iOS raises its keyboard for no other focus. Headless Chrome raises no keyboard at all, so each check
// below taps with `element.click()` inside one evaluate and reads `document.activeElement` in the same
// task, before any frame, timer or promise could have run. A focus made a frame later reads as <body> or
// the control that was tapped.
//
// An isolated adhoc-stack seeded by scripts/seed-done-thread.mjs. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port>
//   nub scripts/seed-done-thread.mjs --home=<HOME> --port=<port>
//   FRIZZ_PHONE_FOCUS_IN_TAP_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
const url = process.env.FRIZZ_PHONE_FOCUS_IN_TAP_E2E_URL
const SHEET = "[data-thread-actions-sheet]"

test("a phone's rename and Goal fields are focused inside the tap that brings them up", { skip: !url, timeout: 180_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })

    // Tap `selector` and report what holds the focus before the handler's task ends.
    const focusAfterTap = (selector: string) => page.evaluate((sel) => {
      const target = document.querySelector<HTMLElement>(sel)
      if (!target) return { missing: sel }
      target.click()
      const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null
      const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
      return {
        tag: el?.tagName,
        label: el?.getAttribute("aria-label") ?? null,
        value: field ? el.value : null,
        selected: field ? [el.selectionStart, el.selectionEnd] : null,
      }
    }, selector)
    // The drawer and the sheet slide in; a click by coordinates mid-slide lands beside the control.
    const tap = (selector: string) => page.$eval(selector, (el) => (el as HTMLElement).click())
    const openSheet = async () => {
      await page.waitForSelector("[data-mobile-thread-more]", { visible: true })
      await tap("[data-mobile-thread-more]")
      await page.waitForSelector(`${SHEET} [data-thread-action="rename"]`, { visible: true })
    }
    const closeSheet = async () => {
      await page.keyboard.press("Escape")
      await page.waitForFunction((s) => !document.querySelector(s), {}, SHEET)
    }

    await page.goto(`${url}?thread=open-thread`, { waitUntil: "networkidle2" })

    // Rename, from the thread's ⋯ sheet: the field, seeded with the title and all of it selected.
    await openSheet()
    const rename = await focusAfterTap(`${SHEET} [data-thread-action="rename"]`)
    assert.equal(rename.tag, "INPUT", JSON.stringify(rename))
    assert.equal(rename.label, "Thread title")
    assert.ok(rename.value && rename.value.length > 0, "the field is seeded with the thread's title")
    assert.deepEqual(rename.selected, [0, rename.value!.length], "the whole title is selected, so typing replaces it")
    // Save rides the keyboard in the sheet's footer, outside the scroller.
    assert.ok(await page.$(`${SHEET} button[type="submit"][form="thread-actions-rename"]`), "Save is the footer's submit")
    await closeSheet()

    // A Goal's switch, on an empty Goal: the prompt box. The panel seeds a default prompt, so empty it
    // first, and let go of the box, so the focus the tap gives it is the only one it can have.
    await openSheet()
    await tap(`${SHEET} [data-thread-action="goal"]`)
    await page.waitForSelector(`${SHEET} [data-switch="stop-hook"]`, { visible: true })
    await page.$eval(`${SHEET} textarea`, (box) => {
      // Through the native setter, so React's onChange reads the edit as typing.
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "")
      box.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await page.waitForFunction((s) => document.querySelector<HTMLTextAreaElement>(`${s} textarea`)?.value === "", {}, SHEET)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    const goal = await focusAfterTap(`${SHEET} [data-switch="stop-hook"]`)
    assert.equal(goal.tag, "TEXTAREA", JSON.stringify(goal))
    await closeSheet()

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("a thread's title is focused inside the click that opens its editor", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 1280, height: 860 })
    await page.goto(`${url}?thread=open-thread`, { waitUntil: "networkidle2" })
    const title = '[aria-label^="Edit thread title"]'
    await page.waitForSelector(title, { visible: true })
    const after = await page.evaluate((sel) => {
      document.querySelector<HTMLElement>(sel)!.click()
      const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null
      const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
      return { label: el?.getAttribute("aria-label") ?? null, value: field ? el.value : null, selected: field ? [el.selectionStart, el.selectionEnd] : null }
    }, title)
    assert.equal(after.label, "Thread title", JSON.stringify(after))
    assert.deepEqual(after.selected, [0, after.value!.length])
    await page.keyboard.press("Escape")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

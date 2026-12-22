import assert from "node:assert/strict"
import test, { after, before } from "node:test"

// ENTER ANSWERS A DIALOG WITH ITS WHITE BUTTON, in a real browser, on the real "End this session?"
// confirmation (ThreadLifecycle over ui/Dialog). Until 2026-11-24 Radix put the focus on the header's ×,
// so Enter closed the dialog instead of ending the session (maintainer). Which elements keep their own Enter is lib/dialogDefault.ts, held by its unit test.
//
// Skipped unless a Vite URL serving the fixtures is provided (scripts/e2e-web.mjs sets it): start `vite`
// in packages/web and set FRIZZ_DIALOG_DEFAULT_E2E_URL to its origin.
const baseUrl = process.env.FRIZZ_DIALOG_DEFAULT_E2E_URL

type Browser = Awaited<ReturnType<typeof import("puppeteer")["launch"]>>
type Page = import("puppeteer").Page

let browser: Browser | undefined
before(async () => {
  if (!baseUrl) return
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  browser = await launchHeadless()
})
after(async () => {
  await browser?.close()
})

/** The fixture's thread has a turn executing, so Mark as done asks first. */
async function openConfirm(query = "mode=executing"): Promise<{ page: Page; errors: string[] }> {
  const page = await browser!.newPage()
  await page.setViewport({ width: 900, height: 700 })
  const errors: string[] = []
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.goto(`${baseUrl}/completion-lifecycle-fixture.html?${query}`, { waitUntil: "networkidle0" })
  // The desktop's check, or the phone bar's button once it counts a press (PhoneRestBar).
  await (await page.waitForSelector("button[aria-label='Mark as done'], [data-phone-done][data-armed]"))!.click()
  await page.waitForSelector("[role=dialog] [data-dialog-default]")
  // Radix places the focus a frame after the dialog mounts.
  await page.waitForFunction(() => document.activeElement?.closest("[role=dialog]") != null)
  return { page, errors }
}

const calls = (page: Page) => page.$eval("[data-fixture-complete-calls]", (el) => el.textContent)
const focusedText = (page: Page) => page.evaluate(() => document.activeElement?.textContent?.trim())

test("the white button has the focus when the dialog opens, and Enter presses it", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors } = await openConfirm()
  try {
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-dialog-default")), true, "not the header's ×")
    await page.keyboard.press("Enter")
    await page.waitForSelector("[data-fixture-done]")
    assert.equal(await calls(page), "RPC calls: initial, terminate")
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
})

test("Enter still presses it after a click on the dialog's text has taken the focus off it", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors } = await openConfirm()
  try {
    await page.click("[data-completion-hold] p")
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-dialog-default")), false, "the click moved the focus")
    await page.keyboard.press("Enter")
    await page.waitForSelector("[data-fixture-done]")
    assert.equal(await calls(page), "RPC calls: initial, terminate")
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
})

test("another button the focus was moved to keeps its own Enter, so Enter there snoozes and ends nothing", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors } = await openConfirm("mode=executing&ops=one")
  try {
    await page.keyboard.down("Shift")
    await page.keyboard.press("Tab")
    await page.keyboard.up("Shift")
    assert.equal(await focusedText(page), "Snooze until activity")
    await page.keyboard.press("Enter")
    await page.waitForSelector("[role=dialog]", { hidden: true })
    await page.waitForSelector("[data-fixture-snoozed]")
    assert.equal(await calls(page), "RPC calls: initial, snooze", "the snooze ended nothing")
    assert.equal(await page.$("[data-fixture-done]"), null)
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
})

// The footer holds only the real answers: no Cancel beside the header's × (maintainer 2026-11-24), and the
// snooze only where the parent rests behind live work of its own.
for (const [query, labels] of [
  ["mode=executing", ["Mark as done"]],
  ["mode=executing&ops=many", ["Mark as done"]],
  ["mode=executing&ops=one", ["Snooze until activity", "Mark as done"]],
  ["mode=executing&ops=one&phone=1", ["Snooze until activity", "Mark done"]],
] as const) {
  test(`the footer for ${query} offers ${labels.join(" and ")}`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const { page, errors } = await openConfirm(query)
    try {
      const footer = await page.$$eval("[role=dialog] footer button", (buttons) => buttons.map((b) => b.textContent?.trim()))
      assert.deepEqual(footer, labels)
      assert.equal(await page.$$eval("[role=dialog] button", (buttons) => buttons.some((b) => b.textContent?.trim() === "Cancel")), false)
      assert.deepEqual(errors, [])
    } finally {
      await page.close()
    }
  })
}

for (const query of ["mode=executing&ops=one", "mode=executing&ops=one&phone=1"]) {
  test(`a click on Snooze until activity (${query}) parks the thread and ends nothing`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const { page, errors } = await openConfirm(query)
    try {
      await page.click("[data-hold-snooze]")
      await page.waitForSelector("[role=dialog]", { hidden: true })
      await page.waitForSelector("[data-fixture-snoozed]")
      assert.equal(await calls(page), "RPC calls: initial, snooze")
      assert.equal(await page.$("[data-fixture-done]"), null)
      assert.deepEqual(errors, [])
    } finally {
      await page.close()
    }
  })
}

// With no Cancel in the footer the header's × is the way to answer nothing, and its box is 23px: a finger
// needs the 44px around it (ui/Dialog). Asked of the hit test, not of a tap: Chrome's own touch adjustment
// moves a near miss onto the closest button, so a tap 18px off closes the dialog with or without the target.
test("under a finger, the × answers 18px from its centre on every side", { skip: !baseUrl, timeout: 60_000 }, async () => {
  for (const touch of [true, false]) {
    const page = await browser!.newPage()
    try {
      await page.setViewport({ width: 390, height: 844, isMobile: touch, hasTouch: touch })
      await page.goto(`${baseUrl}/completion-lifecycle-fixture.html?mode=executing&ops=one&phone=1`, { waitUntil: "networkidle0" })
      await (await page.waitForSelector("[data-phone-done][data-armed]"))!.click()
      await page.waitForSelector("[role=dialog] [data-dialog-default]")
      // The dialog pops in on a transform, so its × is measured once it has come to rest.
      await page.waitForFunction(() => document.querySelector("[role=dialog]")!.getAnimations().length === 0)
      const hits = await page.$eval("[role=dialog] button[aria-label=Close]", (el) => {
        const r = el.getBoundingClientRect()
        const at = (dx: number, dy: number) => document.elementFromPoint(r.left + r.width / 2 + dx, r.top + r.height / 2 + dy)?.closest("button") === el
        return { coarse: matchMedia("(pointer: coarse)").matches, box: r.width, hits: [at(-18, 0), at(18, 0), at(0, -18), at(0, 18)] }
      })
      // A mouse keeps the 23px box, so the wider target never swallows a click meant for the title.
      assert.deepEqual(hits, { coarse: touch, box: 23, hits: [touch, touch, touch, touch] })
    } finally {
      await page.close()
    }
  }
})

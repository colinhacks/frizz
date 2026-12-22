import assert from "node:assert/strict"
import test from "node:test"

// THE AWAITING CARD'S SNOOZE IS A SPLIT BUTTON (AwaitingBackgroundCard AwaitingSnooze, SnoozeMenu
// SnoozeCaret): the word parks the thread until activity, and the caret opens the header alarm clock's own
// rows. Against the real thread view (awaiting-bg-fixture.html), with only the RPC answers stubbed:
//
//   1. The word still sends the event-snooze, and a time off the caret's menu sends the clock snooze.
//   2. The custom dialog outlives the card. The card leaves when the work it waits on comes back, and what
//      was typed into the dialog by then is kept and sent.
//   3. A phone's card has no caret: a snooze's times are a page of its ⋯ sheet.
//
// `nub run test:e2e` runs it; by hand, start vite in packages/web and set the variable below to its origin.
const baseUrl = process.env.FRIZZ_AWAITING_SNOOZE_SPLIT_E2E_URL

type Sent = { rpc: string; body: { slug?: string; until?: string; prompt?: string | null } }

test("the awaiting card's Snooze opens the snooze times from its caret", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(10_000)
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 900, height: 760, deviceScaleFactor: 1 })
    const open = async () => {
      await page.goto(`${baseUrl}/awaiting-bg-fixture.html?watch=one`, { waitUntil: "networkidle0" })
      await page.waitForSelector("[data-awaiting-snooze]")
      await page.evaluate(() => {
        const w = window as unknown as { __sent: Sent[] }
        w.__sent = []
        window.addEventListener("fixture-rpc", (e) => w.__sent.push((e as CustomEvent<Sent>).detail))
      })
    }
    const sent = async () => {
      await page.waitForFunction(() => (window as unknown as { __sent: Sent[] }).__sent.length > 0)
      return page.evaluate(() => (window as unknown as { __sent: Sent[] }).__sent)
    }

    // ---- 1. the two halves ----
    await open()
    await page.click("[data-snooze-split] button")
    assert.deepEqual((await sent()).map((call) => call.rpc), ["snoozeAwaitingBackground"], "the word parks until activity")

    await open()
    await page.click("[data-snooze-caret]")
    await page.waitForSelector("[role=menu] [data-snooze-preset='3d']")
    const before = Date.now()
    await page.click("[role=menu] [data-snooze-preset='3d']")
    const [timed, ...more] = await sent()
    assert.deepEqual([timed.rpc, timed.body.slug, timed.body.prompt, more.length], ["setThreadSnooze", "awaiting-bg-demo", null, 0])
    assert.ok(Math.abs(Date.parse(timed.body.until!) - before - 3 * 86_400_000) < 60_000, `3d is three days out: ${timed.body.until}`)

    // ---- 2. the custom dialog outlives the card ----
    await open()
    await page.click("[data-snooze-caret]")
    await page.waitForSelector("[role=menu] [data-snooze-custom]")
    await page.click("[role=menu] [data-snooze-custom]")
    await page.waitForFunction(() => document.activeElement?.matches("[role=dialog] textarea"))
    await page.keyboard.type("Cut the patch if CI is green")
    await page.evaluate(() => (window as unknown as { __wakeThread: () => void }).__wakeThread())
    await page.waitForFunction(() => document.querySelector("[data-awaiting-snooze]") === null)
    assert.equal(await page.$eval("[role=dialog] textarea", (box) => (box as HTMLTextAreaElement).value), "Cut the patch if CI is green", "the words survive the card")
    await page.keyboard.press("Enter")
    const [bump] = await sent()
    assert.deepEqual([bump.rpc, bump.body.prompt], ["setThreadSnooze", "Cut the patch if CI is green"])
    await page.waitForFunction(() => document.querySelector("[role=dialog]") === null)

    // ---- 3. a phone ----
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await open()
    assert.equal(await page.$("[data-snooze-caret]"), null, "a phone's card draws the plain button")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

import assert from "node:assert/strict"
import test from "node:test"

// A PHONE ANSWERS AN APPROVAL FROM ITS BOTTOM BAR (lib/phoneApprovals): the bar's pills send through the
// card's own responder, the bar steps to the next request, a persistent approval goes out only from the
// sheet and only once acknowledged, and a tap on a card opens the sheet at that card. Drives
// phone-approval-fixture.html, whose fake RPC records every response. Opt-in, like every e2e here:
//   FRIZZ_PHONE_APPROVALS_E2E_URL=http://127.0.0.1:5233 nub --test src/components/phoneApprovals.e2e.test.ts
// (or `nub run test:e2e`, which starts the vite and sets it).
const baseUrl = process.env.FRIZZ_PHONE_APPROVALS_E2E_URL

type Resolved = { id: string; decisionId: string }[]

test("the bar answers the oldest request, the sheet the rest", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/phone-approval-fixture.html`, { waitUntil: "networkidle0" })
    const resolved = () => page.evaluate(() => (window as unknown as { phoneApprovalFixture: { resolved: Resolved } }).phoneApprovalFixture.resolved.map((r) => ({ ...r })))
    // The sheet slides up over 200ms; a tap before it lands misses a row still below the screen.
    const sheetOpen = async () => {
      await page.waitForSelector("[data-approval-sheet]")
      await page.waitForFunction(() => {
        const sheet = document.querySelector("[data-approval-sheet]")
        return !!sheet && new DOMMatrix(getComputedStyle(sheet).transform).m42 === 0 && sheet.getBoundingClientRect().bottom <= innerHeight + 0.5
      }, { timeout: 5_000 })
    }
    const barFor = (id: string) => page.waitForSelector(`[data-phone-approval-bar="${id}"]`, { timeout: 5_000 })

    await barFor("bash")
    // The cards are for reading: no button of their own, each numbered among the waiting requests.
    assert.equal(await page.$$eval("article [data-interaction-decision]", (b) => b.length), 0, "no decision buttons inside the cards")
    assert.deepEqual(await page.$$eval("article[data-phone-approval] h3 + span", (s) => s.map((x) => x.textContent)), ["1 of 3", "2 of 3", "3 of 3"])
    // A finger's target: every control on the bar is at least the bar's 42px.
    const heights = await page.$$eval("[data-phone-approval-bar] button", (b) => b.map((x) => x.getBoundingClientRect().height))
    assert.ok(heights.length >= 3 && heights.every((h) => h >= 42), `bar controls are 42px or taller: ${heights}`)
    assert.equal(await page.$('[data-phone-approval-bar] [data-phone-approval-more]'), null, "a request with two choices has nothing more to show")

    // The bar's approval is the card's: the oldest request, its one-off grant.
    await page.tap('[data-phone-approval-bar] [data-interaction-decision="grant-turn"]')
    await barFor("tests")
    assert.deepEqual(await resolved(), [{ id: "bash", decisionId: "grant-turn" }])

    // A persistent approval is never on the bar; the sheet asks for the acknowledgement first.
    assert.equal(await page.$('[data-phone-approval-bar] [data-interaction-decision="acceptForSession"]'), null)
    await page.tap("[data-phone-approval-more]")
    await sheetOpen()
    assert.equal(await page.$eval('[data-approval-choice="accept"]', (b) => b.getAttribute("aria-checked")), "true", "the sheet opens on the one-off approval")
    const rowHeights = await page.$$eval("[data-approval-choice]", (b) => b.map((x) => x.getBoundingClientRect().height))
    assert.ok(rowHeights.every((h) => h >= 56), `sheet rows are 56px or taller: ${rowHeights}`)
    await page.tap('[data-approval-choice="acceptForSession"]')
    assert.equal(await page.$eval("[data-approval-sheet-send]", (b) => (b as HTMLButtonElement).disabled), true, "held until acknowledged")
    await page.tap("[data-approval-acknowledge]")
    assert.equal(await page.$eval("[data-approval-sheet-send]", (b) => (b as HTMLButtonElement).disabled), false)
    await page.tap("[data-approval-sheet-send]")
    await page.waitForSelector("[data-approval-sheet]", { hidden: true, timeout: 5_000 })
    // Still this page: the accepted send and the request leaving the list both close the sheet, and two
    // Backs for one sheet walked off the page under it (lib/backDismiss, 2026-12-02).
    await barFor("write")
    assert.deepEqual((await resolved())[1], { id: "tests", decisionId: "acceptForSession" })

    // A tap on a card opens the sheet at that card; Cancel sends nothing.
    await page.tap('article[data-interaction-id="write"] h3')
    await sheetOpen()
    assert.equal(await page.$eval("[data-approval-sheet] [data-approval-choice]", (b) => b.getAttribute("data-approval-choice")), "grant-turn")
    const cancel = await page.evaluateHandle(() => [...document.querySelectorAll("[data-approval-sheet] button")].find((b) => b.textContent === "Cancel")!)
    await (cancel as unknown as { tap: () => Promise<void> }).tap()
    await page.waitForSelector("[data-approval-sheet]", { hidden: true, timeout: 5_000 })
    assert.equal((await resolved()).length, 2)

    // The last one denied, the bar is the prompt again.
    await page.tap('[data-phone-approval-bar] [data-interaction-decision="deny"]')
    await page.waitForSelector("[data-phone-approval-bar]", { hidden: true, timeout: 5_000 })
    assert.deepEqual((await resolved())[2], { id: "write", decisionId: "deny" })
    assert.equal(await page.$("[data-phone-bar-override]"), null, "no override once nothing is waiting")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

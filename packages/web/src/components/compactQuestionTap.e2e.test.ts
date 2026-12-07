import assert from "node:assert/strict"
import test from "node:test"

// A tap on a local-file link inside a phone's compact question opens the file, and only the file; a tap
// elsewhere on the card still opens the answer sheet. Run against a vite over packages/web:
//   FRIZZ_COMPACT_QUESTION_TAP_E2E_URL=http://localhost:5173 nub run test <this file>
const baseUrl = process.env.FRIZZ_COMPACT_QUESTION_TAP_E2E_URL

test("a file link in a compact phone question opens the file, not the answer sheet", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const pageErrors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (error) => pageErrors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/compact-question-tap-fixture.html`, { waitUntil: "domcontentloaded" })
    const link = '[data-question-id="qst_tap"] .local-file-action[data-local-path="/fixture/plans/rollout.md"]'
    await page.waitForSelector(link)
    type W = { __sheetOpenedAt: string[]; __drawers: () => (string | undefined)[] }
    const read = () => page.evaluate(() => ({ sheet: (window as unknown as W).__sheetOpenedAt, drawers: (window as unknown as W).__drawers() }))

    await page.tap(link)
    assert.deepEqual(await read(), { sheet: [], drawers: ["/fixture/plans/rollout.md"] })

    // The control: the same card still opens the sheet from a tap on an option.
    await page.tap('[data-question-id="qst_tap"] [data-compact-option]')
    assert.deepEqual((await read()).sheet, ["qst_tap"])
    assert.deepEqual(pageErrors, [])
  } finally {
    await browser.close()
  }
})

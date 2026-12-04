import assert from "node:assert/strict"
import test from "node:test"

// Opt-in, like every other e2e here: start `vite` in packages/web and point this at its origin (or run
// `nub run test:e2e`, which does both).
//   FRIZZ_PHONE_ANSWER_ROWS_E2E_URL=http://127.0.0.1:5233 nub --test src/components/phoneAnswerRows.e2e.test.ts
const baseUrl = process.env.FRIZZ_PHONE_ANSWER_ROWS_E2E_URL

// THE ROWS OF ONE QUESTION ARE ONE HEIGHT, starred or not. The recommendation was an 11px RECOMMENDED tag
// set inline on a 15.5px label, and while it inherited the label's 21px line-height its own half-leading
// hung below the label's, the line grew to 22px, and the recommended row stood 1px taller than the rows
// under it (2026-10-13). It is a star glyph now (2026-12-02), inline on the same line, so the same trap is
// open to it. Read off the phone's answer sheet in registered-question-fixture.html?fence=sheet, whose
// first option is the recommended one.
test("a recommended option's row is the height of the others on the phone's answer sheet", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/registered-question-fixture.html?fence=sheet&font=sans`, { waitUntil: "networkidle0" })
    await page.waitForSelector("[data-answer-option]")
    await page.evaluate(async () => { await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))) })
    const rows = await page.evaluate(() => [...document.querySelectorAll("[data-answer-option]")].map((row) => {
      const label = row.querySelector("span.block")!
      const star = label.querySelector("[data-recommended] svg")
      return {
        recommended: !!star,
        labelLine: label.getBoundingClientRect().height,
        labelLineHeight: parseFloat(getComputedStyle(label).lineHeight),
        starSize: star ? star.getBoundingClientRect().width : null,
      }
    }))
    assert.ok(rows.some((r) => r.recommended) && rows.some((r) => !r.recommended), "a starred row and a plain one are both drawn")
    for (const r of rows) assert.equal(r.labelLine, r.labelLineHeight, `${r.recommended ? "the recommended" : "a plain"} row's label line is exactly its line-height`)
    // …and the star was not shrunk to get there.
    assert.equal(rows.find((r) => r.recommended)!.starSize, 13)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A LINK IN AN OPTION OPENS, AND PICKS NOTHING. The row was one `<button>` around the option's markdown, so
// a tap on an `owner/repo#123` in it picked the option, and the pick moved the sheet on to the next step
// (2026-12-04: "basically impossible for me to click those links"). The fixture's SQLite option carries a
// link and an `owner/repo#123` reference in its one-line description, and the JSON option a link and a
// disclosure in its multi-line body; a pick of either would replace the question on screen (SQLite opens a follow-up, JSON
// the review).
test("a link in an option on the phone's answer sheet opens without picking the option, and the row still picks", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/registered-question-fixture.html?fence=sheet&font=sans&repo=colinhacks/frizz`, { waitUntil: "networkidle0" })
    await page.waitForSelector("[data-answer-option] a")
    // The sheet slides up; a tap aimed before it settles lands where the link WAS.
    await page.waitForFunction(() => {
      const sheet = document.querySelector("[data-answer-sheet]")
      return !!sheet && sheet.getAnimations({ subtree: true }).length === 0
    })
    const question = () => page.$eval("[data-answer-question]", (el) => el.firstElementChild!.textContent)
    const asked = await question()
    // Which link the tap reached, read in the page: a tap that landed on a neighbor opens a tab too, and the
    // new tab's own URL arrives only once the network answers (github.com redirects an issue number that is
    // a pull request).
    await page.evaluate(() => document.addEventListener("click", (e) => {
      (window as unknown as { tapped?: string }).tapped = (e.target as Element).closest("a")?.href
    }, true))
    for (const href of ["https://example.com/sqlite", "https://github.com/colinhacks/frizz/issues/42", "https://example.com/json-format"]) {
      const link = (await page.$(`[data-answer-option] a[href="${href}"]`))!
      const box = (await link.boundingBox())!
      // A real tap at the link's pixels, so the hit test decides what receives it; the tab it opens is known
      // by its opener, and the link that opened it by the click the page saw.
      const opened = browser.waitForTarget((t) => t.opener() === page.target(), { timeout: 5_000 })
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
      const tab = await (await opened).page()
      await tab?.close()
      assert.equal(await page.evaluate(() => (window as unknown as { tapped?: string }).tapped), href, `the tap aimed at ${href} reached another link`)
      assert.equal(await question(), asked, `the tap on ${href} moved the sheet on`)
      assert.equal(await page.$$eval("[data-answer-option][data-on]", (rows) => rows.length), 0, `the tap on ${href} picked an option`)
    }
    // A disclosure's summary in the body is live the same way: the tap opens the section and picks nothing.
    const summary = (await page.$("[data-answer-option] details > summary"))!
    const sbox = (await summary.boundingBox())!
    await page.touchscreen.tap(sbox.x + 24, sbox.y + sbox.height / 2)
    assert.equal(await question(), asked, "the tap on the summary moved the sheet on")
    assert.equal(await page.$eval("[data-answer-option] details", (d) => (d as HTMLDetailsElement).open), true, "the tap on the summary left the section closed")
    assert.equal(await page.$$eval("[data-answer-option][data-on]", (rows) => rows.length), 0, "the tap on the summary picked an option")
    // The button no longer wraps the text, so the text has to reach it as its description: the trade-off
    // line and the body, as the old button read them out within its name.
    const described = await page.$$eval("[data-answer-option] > button", (buttons) => buttons.map((b) =>
      (b.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent?.trim() ?? "").join(" | ")))
    assert.equal(described[0], "transactional, one settings.db to back up (why, colinhacks/frizz#42)")
    assert.match(described[1], /^No dependency, hand-editable\.[^]*Format: the spec/)
    // The control: the JSON row's label, off the link, picks it, and the pick moves the sheet to the review.
    const row = (await page.$$("[data-answer-option]"))[1]
    const box = (await row.boundingBox())!
    await page.touchscreen.tap(box.x + box.width - 24, box.y + 14)
    await page.waitForSelector("[data-answer-review]")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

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
// (2026-12-04). The fixture's SQLite option carries a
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

// THE PHONE SENDS ITS ANSWERS AND ITS WORDS AS ONE TURN, AS THE DESKTOP DOES. Until 2026-12-09 the sheet's
// Send called answerQuestions on its own and the bar's Send dropped the staged answers, so a note about the
// answers reached the worker as a separate turn, ahead of them, though the bar's placeholder read "Add a
// note to send with your answer…". Driven in the thread as a phone's drawer draws it (?phone=1), through
// the bar's Answer; the fixture echoes every RPC it stubs onto the window.
async function phoneThread(url: string) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  await page.evaluateOnNewDocument(() => {
    const w = window as unknown as { rpcs: unknown[] }
    w.rpcs = []
    window.addEventListener("fixture-rpc", (e) => w.rpcs.push((e as CustomEvent).detail))
  })
  await page.goto(`${url}/registered-question-fixture.html?font=sans&phone=1`, { waitUntil: "networkidle0" })
  await page.waitForSelector("[data-phone-answer-open]")
  await page.tap("[data-phone-answer-open]")
  await page.waitForSelector("[data-answer-option] button")
  // The sheet's own animations have finished: a tap during a step's transition can land on the dialog
  // rather than the control it aimed at, and the typing after it goes nowhere.
  const settled = () => page.waitForFunction(() => {
    const sheet = document.querySelector("[data-answer-sheet]")
    return !!sheet && sheet.getAnimations({ subtree: true }).length === 0
  })
  await settled()
  // The fixture's one question: a tap on its first option (SQLite) moves the sheet to the review.
  await page.tap("[data-answer-option] button")
  await page.waitForSelector("[data-answer-review]")
  await settled()
  const rpcs = () => page.evaluate(() => (window as unknown as { rpcs: Array<{ rpc: string; body: { message?: string; answers?: Array<{ chosen: string[] }> } }> }).rpcs)
  return { browser, page, errors, rpcs }
}

test("a note written on the phone's answer review leaves with the answers, as one follow-up", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, rpcs } = await phoneThread(baseUrl!)
  try {
    await page.tap("[data-answer-note]")
    await page.keyboard.type("Keep the JSON export too.")
    await page.tap("[data-answer-send]")
    await page.waitForFunction(() => (window as unknown as { rpcs: unknown[] }).rpcs.length > 0)
    await new Promise((r) => setTimeout(r, 300))
    const sent = await rpcs()
    assert.equal(sent.length, 1, "one request")
    assert.equal(sent[0].rpc, "followUp")
    assert.equal(sent[0].body.message, "Keep the JSON export too.")
    assert.deepEqual(sent[0].body.answers?.map((a) => a.chosen), [["SQLite"]])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("answers picked on the phone's sheet ride the bar's own Send with the words typed there", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, rpcs } = await phoneThread(baseUrl!)
  try {
    // Close the sheet with the pick staged, and reply from the bar instead.
    await page.keyboard.press("Escape")
    await page.waitForSelector("[data-answer-sheet]", { hidden: true })
    await page.tap("[data-phone-answer-reply]")
    await page.keyboard.type("SQLite, and keep the JSON export.")
    await page.tap("[data-phone-send]")
    await page.waitForFunction(() => (window as unknown as { rpcs: unknown[] }).rpcs.length > 0)
    await new Promise((r) => setTimeout(r, 300))
    const sent = await rpcs()
    assert.equal(sent.length, 1, "one request")
    assert.equal(sent[0].rpc, "followUp")
    assert.equal(sent[0].body.message, "SQLite, and keep the JSON export.")
    assert.deepEqual(sent[0].body.answers?.map((a) => a.chosen), [["SQLite"]])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A NOTE IS A NOTE, WHATEVER IT STARTS WITH. The sheet's Send is the prompt box's, and the box runs a
// leading `/login`, `/fork` or `/btw` as a command, which takes the send and leaves the answers unsent
// (found by review on colinhacks/frizz#272). The sheet sends its note literally.
test("a note that opens on a slash command still leaves with the answers, as words", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, rpcs } = await phoneThread(baseUrl!)
  try {
    await page.tap("[data-answer-note]")
    await page.keyboard.type("/login")
    await page.tap("[data-answer-send]")
    await page.waitForFunction(() => (window as unknown as { rpcs: unknown[] }).rpcs.length > 0, { timeout: 5_000 })
    await new Promise((r) => setTimeout(r, 300))
    const sent = await rpcs()
    assert.equal(sent.length, 1, "one request")
    assert.equal(sent[0].rpc, "followUp")
    assert.equal(sent[0].body.message, "/login")
    assert.deepEqual(sent[0].body.answers?.map((a) => a.chosen), [["SQLite"]])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// THE THREAD BEHIND THE SHEET HOLDS STILL WHILE A NOTE IS TYPED. The note is the bar's own draft, and the
// bar opened into its text box on any text in it, so each word typed on the review swapped the bar's Answer
// for that box and each wrapped line grew it, shrinking the transcript above and moving it under the sheet
// (2026-12-18). The bar keeps its resting row while the sheet is up, and takes the note once it closes.
test("typing a note on the phone's answer review leaves the thread behind the sheet where it was", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors } = await phoneThread(baseUrl!)
  try {
    const layout = () => page.evaluate(() => ({
      bar: Math.round(document.querySelector("[data-phone-composer]")!.getBoundingClientRect().height),
      answer: !!document.querySelector("[data-phone-answer-open]"),
    }))
    const before = await layout()
    assert.equal(before.answer, true, "the bar rests on its Answer behind the sheet")
    await page.tap("[data-answer-note]")
    await page.keyboard.type("A note long enough to wrap onto a second line, and then onto a third one as well.")
    await new Promise((r) => setTimeout(r, 200))
    assert.deepEqual(await layout(), before, "the bar behind the sheet changed shape as the note was typed")
    // …and while the sheet slides away: the close clears the sheet's flag at once, but the sheet stays drawn
    // through its exit, and the bar opening under it jumped to 225px and back (found in review on
    // colinhacks/frizz#305). Sampled every frame until the sheet is gone.
    await page.evaluate(() => {
      const w = window as unknown as { exitBars: number[] }
      w.exitBars = []
      const sample = () => {
        if (!document.querySelector("[data-answer-sheet]")) return
        w.exitBars.push(Math.round(document.querySelector("[data-phone-composer]")!.getBoundingClientRect().height))
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    await page.keyboard.press("Escape")
    await page.waitForSelector("[data-answer-sheet]", { hidden: true })
    const exitBars = await page.evaluate(() => (window as unknown as { exitBars: number[] }).exitBars)
    assert.ok(exitBars.length > 3, `the exit was sampled (${exitBars.length} frames)`)
    assert.deepEqual([...new Set(exitBars)], [before.bar], "the bar changed shape while the sheet was leaving")
    // Closed unsent, the note is the bar's draft, so the bar opens on it once the sheet has gone.
    await page.waitForSelector("[data-phone-composer-open]")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// …AND LETS GO WHEN THE LAST QUESTION LEAVES. A question answered or withdrawn leaves the board, and the
// sheet, with nothing left to ask, drew nothing before its exit could end: the bar waited on an exit nobody
// was left to report, and rested on the unsent note and every later draft (found in review on
// colinhacks/frizz#305).
test("when the phone's last question leaves under the answer sheet, the bar opens on the unsent note", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors } = await phoneThread(baseUrl!)
  try {
    await page.tap("[data-answer-note]")
    await page.keyboard.type("A note that was never sent.")
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-questions-gone")))
    await page.waitForSelector("[data-answer-sheet]", { hidden: true })
    await page.waitForSelector("[data-phone-composer-open]", { timeout: 2_000 })
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

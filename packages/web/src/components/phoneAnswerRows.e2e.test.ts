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
// a tap on an `owner/repo#123` in it picked the option (2026-12-04). The fixture's SQLite option carries a
// link and an `owner/repo#123` reference in its one-line description, and the JSON option a link and a
// disclosure in its multi-line body.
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
    // Which link the tap reached, read in the page: a tap that landed on a neighbor opens a tab too, and the
    // new tab's own URL arrives only once the network answers (github.com redirects an issue number that is
    // a pull request).
    await page.evaluate(() => document.addEventListener("click", (e) => {
      (window as unknown as { tapped?: string }).tapped = (e.target as Element).closest("a")?.href
    }, true))
    for (const href of ["https://example.com/sqlite", "https://github.com/colinhacks/frizz/issues/42", "https://example.com/json-format"]) {
      const link = (await page.$(`[data-answer-option] a[href="${href}"]`))!
      await link.evaluate((el) => el.scrollIntoView({ block: "center" }))
      const box = (await link.boundingBox())!
      // A real tap at the link's pixels, so the hit test decides what receives it; the tab it opens is known
      // by its opener, and the link that opened it by the click the page saw.
      const opened = browser.waitForTarget((t) => t.opener() === page.target(), { timeout: 5_000 })
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
      const tab = await (await opened).page()
      await tab?.close()
      assert.equal(await page.evaluate(() => (window as unknown as { tapped?: string }).tapped), href, `the tap aimed at ${href} reached another link`)
      assert.equal(await page.$$eval("[data-answer-option][data-on]", (rows) => rows.length), 0, `the tap on ${href} picked an option`)
    }
    // A disclosure's summary in the body is live the same way: the tap opens the section and picks nothing.
    const summary = (await page.$("[data-answer-option] details > summary"))!
    await summary.evaluate((el) => el.scrollIntoView({ block: "center" }))
    const sbox = (await summary.boundingBox())!
    await page.touchscreen.tap(sbox.x + 24, sbox.y + sbox.height / 2)
    assert.equal(await page.$eval("[data-answer-option] details", (d) => (d as HTMLDetailsElement).open), true, "the tap on the summary left the section closed")
    assert.equal(await page.$$eval("[data-answer-option][data-on]", (rows) => rows.length), 0, "the tap on the summary picked an option")
    // The button no longer wraps the text, so the text has to reach it as its description: the trade-off
    // line and the body, as the old button read them out within its name.
    const described = await page.$$eval("[data-answer-option] > button", (buttons) => buttons.map((b) =>
      (b.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent?.trim() ?? "").join(" | ")))
    assert.equal(described[0], "transactional, one settings.db to back up (why, colinhacks/frizz#42)")
    assert.match(described[1], /^No dependency, hand-editable\.[^]*Format: the spec/)
    // The control: the JSON row's label, off the link, picks it.
    const row = (await page.$$("[data-answer-option]"))[1]
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }))
    const box = (await row.boundingBox())!
    await page.touchscreen.tap(box.x + box.width - 24, box.y + 14)
    await page.waitForFunction(() => document.querySelectorAll("[data-answer-option]")[1].hasAttribute("data-on"))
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
async function phoneThread(url: string, draft?: string) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    return await openAnswered(browser, url, draft)
  } catch (error) {
    await browser.close()
    throw error
  }
}

async function openAnswered(browser: import("puppeteer").Browser, url: string, draft?: string) {
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  await page.evaluateOnNewDocument(() => {
    const w = window as unknown as { rpcs: unknown[] }
    w.rpcs = []
    window.addEventListener("fixture-rpc", (e) => w.rpcs.push((e as CustomEvent).detail))
  })
  const scroll = draft !== undefined
  await page.goto(`${url}/registered-question-fixture.html?font=sans&phone=1${scroll ? "&scroll" : ""}`, { waitUntil: "networkidle0" })
  await page.waitForSelector("[data-phone-answer-open]")
  await page.evaluate(async () => { await document.fonts.ready })
  if (draft) {
    // Focus from the Answer row exposes the same hidden field as dismissing an unsent note. Click in
    // the page so the first frame cannot slip past while the browser driver returns from a tap.
    const [first, settled] = await page.evaluate(async () => {
      const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      const bar = document.querySelector<HTMLElement>("[data-phone-composer]")!
      await frame()
      document.querySelector<HTMLElement>("[data-phone-bar-reply]")!.click()
      await frame()
      const first = bar.offsetHeight
      await frame()
      await frame()
      return [first, bar.offsetHeight]
    })
    assert.equal(first, settled, "the reply box opened at the hidden field's height")
    await page.keyboard.type(draft)
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  }
  const layout = () => page.evaluate(() => ({
    bar: document.querySelector<HTMLElement>("[data-phone-composer]")!.offsetHeight,
    // The Answer row, whose button is Send once something is picked.
    answer: !!document.querySelector("[data-phone-answer-open], [data-phone-answer-send]"),
    top: document.querySelector("[data-drawer-transcript-scroll]")!.scrollTop,
  }))
  // Start at the tail, where every pixel the bar gains shifts the transcript.
  // Scrolled as a reader scrolls, by the wheel: the transcript keeps a reader where they last scrolled, so a
  // `scrollTop` written by a script is put back on its next pass (the tap that opens the sheet), and the
  // test read that as the sheet moving the thread wherever the bar's growth had not already reached the tail.
  if (scroll) {
    const box = (await (await page.$("[data-drawer-transcript-scroll]"))!.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel({ deltaY: 4000 })
    await page.waitForFunction(() => {
      const el = document.querySelector("[data-drawer-transcript-scroll]")!
      return el.scrollHeight - el.clientHeight - el.scrollTop < 1
    })
  }
  const before = await layout()
  await page.tap(draft ? "[data-question-id]" : "[data-phone-answer-open]")
  await page.waitForSelector("[data-answer-option] button")
  // The page has slid in: a tap during its transition can land on the dialog rather than the control it aimed at.
  await page.waitForFunction(() => {
    const sheet = document.querySelector("[data-answer-sheet]")
    return !!sheet && sheet.getAnimations({ subtree: true }).length === 0
  })
  // The fixture's one question, answered with its first option (SQLite).
  await page.tap("[data-answer-option] button")
  await page.waitForSelector("[data-answer-option][data-on]")
  const rpcs = () => page.evaluate(() => (window as unknown as { rpcs: Array<{ rpc: string; body: { message?: string; answers?: Array<{ chosen: string[] }> } }> }).rpcs)
  return { browser, page, errors, rpcs, layout, before }
}

test("a note written on the phone's answer page leaves with the answers, as one follow-up", {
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
    // Settling the last question can unmount the panel before its exit. A new draft must still
    // hold the bar open on its own, without focus.
    await page.waitForSelector("[data-answer-sheet]", { hidden: true })
    await page.focus("[data-phone-composer] textarea")
    await page.keyboard.type("One more detail.")
    await page.$eval("[data-phone-composer] textarea", (el) => (el as HTMLTextAreaElement).blur())
    assert.ok(await page.$("[data-phone-composer-open]"), "a fresh draft keeps the bar open after sending")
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
    await page.tap("[data-phone-bar-reply]")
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

// The page's note is the bar's own draft. Neither opening over an existing draft (a tap on the card)
// nor typing into an empty one may move the thread. The bar fits the note once, after the exit.
for (const draft of ["", "Keep a copy of the current settings in the local project directory before importing."]) {
  test(`the phone thread stays still behind the answer sheet over ${draft ? "a multiline draft" : "the Answer row"}`, {
    skip: !baseUrl,
    timeout: 60_000,
  }, async () => {
    const { browser, page, errors, layout, before } = await phoneThread(baseUrl!, draft)
    try {
      assert.equal(before.answer, !draft)
      assert.ok(before.top > 0, "the transcript overflows")
      assert.deepEqual(await layout(), before, "opening the sheet moved the thread")
      await page.tap("[data-answer-note]")
      await page.$eval("[data-answer-note]", (el) => {
        const note = el as HTMLTextAreaElement
        note.setSelectionRange(note.value.length, note.value.length)
      })
      const text = (draft ? " " : "") + "Save the new preferences in the database and keep the file available for exporting."
      await page.keyboard.type(text)
      assert.deepEqual(await layout(), before, "typing a note moved the thread")

      // Sample through the first frames WITHOUT the sheet too. The hidden field has only its padding, and
      // using its measurement for even one frame opened the box too tall, then snapped it back.
      type Sizes = { leaving: number[]; closed: number[] }
      await page.evaluate(() => {
        const bars: Sizes = { leaving: [], closed: [] }
        ;(window as unknown as { bars: Sizes }).bars = bars
        const sample = () => {
          const heights = document.querySelector("[data-answer-sheet]") ? bars.leaving : bars.closed
          heights.push(document.querySelector<HTMLElement>("[data-phone-composer]")!.offsetHeight)
          if (bars.closed.length < 3) requestAnimationFrame(sample)
        }
        sample()
      })
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => (window as unknown as { bars: Sizes }).bars.closed.length === 3)
      const { leaving, closed } = await page.evaluate(() => (window as unknown as { bars: Sizes }).bars)
      assert.deepEqual([...new Set(leaving)], [before.bar], "the bar changed shape during dismissal")
      assert.ok(closed[0] > before.bar, "the bar opens to fit the longer note")
      assert.deepEqual([...new Set(closed)], [closed[0]], "the bar went past its final height")
      assert.equal(await page.$eval("[data-phone-composer] textarea", (el) => (el as HTMLTextAreaElement).value), draft + text)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}

// With no questions left, the panel disappears before it can report the end of its exit.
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

// THE STAR ACCEPTS WHAT THE WORKER RECOMMENDS, WHERE THE QUESTIONS STAND, and a second tap takes back exactly
// that: an answer picked by hand, before the star or after it, is never the star's to change (2026-12-22). The
// thread asks three questions (?many=1), and the recommended option of one opens two follow-ups that recommend
// nothing: the bar still says Answer there, and the page opens on what the star left.
test("the phone bar's star picks the recommendations, undoes only its own picks, and they leave as one follow-up", {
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
    await page.evaluateOnNewDocument(() => {
      const w = window as unknown as { rpcs: unknown[] }
      w.rpcs = []
      window.addEventListener("fixture-rpc", (e) => w.rpcs.push((e as CustomEvent).detail))
    })
    await page.goto(`${baseUrl}/registered-question-fixture.html?font=sans&phone=1&many=1`, { waitUntil: "networkidle0" })
    const star = "[data-phone-composer] [data-phone-answer-star]"
    await page.waitForSelector(star)
    const state = () => page.evaluate((star) => ({
      star: document.querySelector<HTMLElement>(star)!.dataset.phoneAnswerStar,
      picked: [...document.querySelectorAll("[data-compact-option][data-on]")].length,
    }), star)
    assert.deepEqual(await state(), { star: "off", picked: 0 })

    await page.tap(star)
    await page.waitForFunction((star) => document.querySelector<HTMLElement>(star)!.dataset.phoneAnswerStar === "on", {}, star)
    const accepted = await state()
    assert.ok(accepted.picked >= 3, `every question shows its pick (${accepted.picked})`)
    assert.ok(await page.$("[data-phone-answer-open]"), "two follow-ups are still open, so the button still answers")
    await page.tap(star)
    await page.waitForFunction((star) => document.querySelector<HTMLElement>(star)!.dataset.phoneAnswerStar === "off", {}, star)
    assert.deepEqual(await state(), { star: "off", picked: 0 }, "the second tap takes it all back")

    // An answer picked by hand, against the recommendation, stands through the star and its undo.
    await page.tap("[data-phone-answer-open]")
    await page.waitForSelector("[data-answer-option] button")
    await page.waitForFunction(() => document.querySelector("[data-answer-sheet]")!.getAnimations({ subtree: true }).length === 0)
    await (await page.$$("[data-answer-step]"))[0].$$("[data-answer-option] > button").then((rows) => rows[1].tap())
    await page.waitForSelector("[data-answer-option][data-on]")
    await page.tap("[data-answer-close]")
    await page.waitForSelector("[data-answer-sheet]", { hidden: true })
    const mine = await page.$eval("[data-compact-option][data-on]", (el) => el.textContent)
    await page.tap(star)
    await page.waitForFunction((star) => document.querySelector<HTMLElement>(star)!.dataset.phoneAnswerStar === "on", {}, star)
    assert.equal(await page.$eval("[data-compact-option][data-on]", (el) => el.textContent), mine, "the star left the answer picked by hand")
    await page.tap(star)
    await page.waitForFunction((star) => document.querySelector<HTMLElement>(star)!.dataset.phoneAnswerStar === "off", {}, star)
    assert.deepEqual(await page.$$eval("[data-compact-option][data-on]", (els) => els.map((el) => el.textContent)), [mine], "its undo did too")

    await page.tap(star)
    await page.waitForFunction((star) => document.querySelector<HTMLElement>(star)!.dataset.phoneAnswerStar === "on", {}, star)
    await page.tap("[data-phone-answer-open]")
    await page.waitForSelector("[data-answer-send]")
    await page.waitForFunction(() => document.querySelector("[data-answer-sheet]")!.getAnimations({ subtree: true }).length === 0)
    const steps = await page.$$eval("[data-answer-step]", (els) => els.map((el) => el.querySelector("[data-on]") !== null))
    assert.equal(steps.filter((answered) => !answered).length, 2, `the two follow-ups are left (${steps})`)
    await page.tap("[data-answer-send]")
    await page.waitForFunction(() => (window as unknown as { rpcs: unknown[] }).rpcs.length > 0)
    await new Promise((r) => setTimeout(r, 300))
    const sent = await page.evaluate(() => (window as unknown as { rpcs: Array<{ rpc: string; body: { answers?: unknown[] } }> }).rpcs)
    assert.deepEqual(sent.map((s) => [s.rpc, s.body.answers?.length]), [["followUp", 3]], "one request, with all three answers")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

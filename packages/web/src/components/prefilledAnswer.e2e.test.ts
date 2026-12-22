import assert from "node:assert/strict"
import test from "node:test"

// Opt-in, like every other e2e here: start `vite` in packages/web and point this at its origin (or run
// `nub run test:e2e`, which does both).
//   FRIZZ_PREFILLED_ANSWER_E2E_URL=http://127.0.0.1:5233 nub --test src/components/prefilledAnswer.e2e.test.ts
const baseUrl = process.env.FRIZZ_PREFILLED_ANSWER_E2E_URL

// A `text` QUESTION'S STARTING TEXT GOES BACK AS ITS ANSWER ONCE THE HUMAN CONFIRMS IT, AND NEVER BEFORE. A
// worker asked with a two-line guess in `prefill` and "if both guesses are right, send the box back
// unchanged", and the human could not: an unedited prefill counted as no answer, so the phone's Send stayed
// disabled, and the note beside it could not go either (2026-12-12). Untouched, it still rides nothing, so a template nobody filled in never goes out with a
// message meant for something else. The fixture's ?prefill=1 is that question; it echoes every RPC it stubs
// onto the window.
const PREFILL = "main\norigin"
type Sent = Array<{ rpc: string; body: { message?: string; answers?: Array<{ chosen: string[]; text?: string }> } }>

async function open(phone: boolean) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.setViewport(phone
    ? { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { width: 1000, height: 900, deviceScaleFactor: 1 })
  await page.evaluateOnNewDocument(() => {
    const w = window as unknown as { rpcs: unknown[] }
    w.rpcs = []
    window.addEventListener("fixture-rpc", (e) => w.rpcs.push((e as CustomEvent).detail))
  })
  await page.goto(`${baseUrl}/registered-question-fixture.html?font=sans&prefill=1${phone ? "&phone=1" : ""}`, { waitUntil: "networkidle0" })
  const sent = async (): Promise<Sent> => {
    await page.waitForFunction(() => (window as unknown as { rpcs: unknown[] }).rpcs.length > 0, { timeout: 5_000 })
    await new Promise((r) => setTimeout(r, 300))
    return page.evaluate(() => (window as unknown as { rpcs: Sent }).rpcs)
  }
  return { browser, page, errors, sent }
}

async function openSheet(page: Awaited<ReturnType<typeof open>>["page"]) {
  await page.waitForSelector("[data-phone-answer-open]")
  await page.tap("[data-phone-answer-open]")
  await page.waitForSelector("[data-answer-sheet]")
  await sheetSettled(page)
}

/** The page has slid in: a tap during its transition can land on the dialog rather than the box it aimed at,
 *  and the typing after it goes nowhere. */
async function sheetSettled(page: Awaited<ReturnType<typeof open>>["page"]) {
  await page.waitForFunction(() => {
    const sheet = document.querySelector("[data-answer-sheet]")
    return !!sheet && sheet.getAnimations({ subtree: true }).length === 0
  })
}

test("a prefilled answer sent unchanged from the phone's sheet leaves as the prefill, with the note beside it", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, sent } = await open(true)
  try {
    await openSheet(page)
    // The sheet opens ON the question, though its box already holds an answer: a guess is confirmed, never
    // sent unseen.
    assert.equal(await page.$eval("[data-answer-text]", (el) => (el as HTMLTextAreaElement).value), PREFILL)
    // Every footer button is on screen at a phone's width.
    const right = await page.$$eval("[data-answer-footer] button", (bs) => Math.max(...bs.map((b) => b.getBoundingClientRect().right)))
    assert.ok(right <= 390, `the footer fits the screen (right edge ${right}px)`)
    await page.tap("[data-answer-as-written][aria-checked=false]")
    await page.waitForSelector("[data-answer-as-written][aria-checked=true]")
    await page.tap("[data-answer-note]")
    await page.keyboard.type("Push the tags too.")
    await page.tap("[data-answer-send]:not([disabled])")
    const rpcs = await sent()
    assert.equal(rpcs.length, 1, "one request")
    assert.equal(rpcs[0].rpc, "followUp")
    assert.equal(rpcs[0].body.message, "Push the tags too.")
    assert.deepEqual(rpcs[0].body.answers?.map((a) => a.text), [PREFILL])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("an untouched prefill is no answer on the phone's page, and unchecking it makes it none again", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors } = await open(true)
  try {
    await openSheet(page)
    const sendDisabled = () => page.$eval("[data-answer-send]", (el) => (el as HTMLButtonElement).disabled)
    assert.equal(await sendDisabled(), true, "nothing is staged to send")
    await page.tap("[data-answer-as-written]")
    await page.waitForSelector("[data-answer-as-written][aria-checked=true]")
    assert.equal(await sendDisabled(), false, "checked, it is the answer")
    await page.tap("[data-answer-as-written]")
    await page.waitForSelector("[data-answer-as-written][aria-checked=false]")
    assert.equal(await sendDisabled(), true, "unchecked, it is none")
    assert.equal(await page.$eval("[data-answer-text]", (el) => (el as HTMLTextAreaElement).value), PREFILL)
    // Words of your own are the answer, and there is no starting text left to check.
    await page.focus("[data-answer-text]")
    await page.keyboard.type("!")
    assert.equal(await page.$("[data-answer-as-written]"), null)
    assert.equal(await sendDisabled(), false, "an edited box is the answer")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("a note under questions left unanswered sends on its own, as the bar would send it", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, sent } = await open(true)
  try {
    await openSheet(page)
    await page.tap("[data-answer-note]")
    await page.keyboard.type("Ask me again after the deploy.")
    await page.tap("[data-answer-send]:not([disabled])")
    const rpcs = await sent()
    assert.equal(rpcs.length, 1, "one request")
    assert.equal(rpcs[0].rpc, "followUp")
    assert.equal(rpcs[0].body.message, "Ask me again after the deploy.")
    // The question rides nothing: it stays open behind the note.
    assert.equal(rpcs[0].body.answers?.length ?? 0, 0)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("the desktop prompt box sends an unedited prefill the human clicked into, with the note typed there", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, sent } = await open(false)
  try {
    await page.waitForSelector("[data-question-card] textarea")
    await page.click("[data-question-card] textarea")
    // The click confirms once a double-click can no longer follow it (confirmPrefillOnClick).
    await page.waitForFunction(() => document.querySelector("[data-question-text-row]")?.className.includes("bg-selection"))
    await page.waitForSelector('textarea[data-surface="chatComposer"]')
    await page.click('textarea[data-surface="chatComposer"]')
    await page.keyboard.type("Push the tags too.")
    await page.keyboard.press("Enter")
    const rpcs = await sent()
    assert.equal(rpcs.length, 1, "one request")
    assert.equal(rpcs[0].rpc, "followUp")
    assert.equal(rpcs[0].body.message, "Push the tags too.")
    assert.deepEqual(rpcs[0].body.answers?.map((a) => a.text), [PREFILL])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("a message from the desktop prompt box leaves an untouched prefill behind", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, sent } = await open(false)
  try {
    await page.waitForSelector('textarea[data-surface="chatComposer"]')
    await page.click('textarea[data-surface="chatComposer"]')
    await page.keyboard.type("Why does it need the remote?")
    await page.keyboard.press("Enter")
    const rpcs = await sent()
    assert.equal(rpcs.length, 1, "one request")
    assert.equal(rpcs[0].rpc, "followUp")
    assert.equal(rpcs[0].body.message, "Why does it need the remote?")
    assert.equal(rpcs[0].body.answers, undefined, "the question stays open")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// FOCUS IS NOT CONFIRMATION. Tabbing through the card on the way to the prompt box staged the guess, and the
// next message carried it (found by review on colinhacks/frizz#280). The box is focused by the keyboard
// here, never clicked.
test("tabbing through the desktop box leaves an untouched prefill behind", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, sent } = await open(false)
  try {
    await page.waitForSelector('textarea[data-surface="questionAnswer"]')
    await page.focus('textarea[data-surface="questionAnswer"]')
    await page.keyboard.press("Tab")
    await page.click('textarea[data-surface="chatComposer"]')
    await page.keyboard.type("Hold off on the release for now.")
    await page.keyboard.press("Enter")
    const rpcs = await sent()
    assert.equal(rpcs.length, 1, "one request")
    assert.equal(rpcs[0].body.message, "Hold off on the release for now.")
    assert.equal(rpcs[0].body.answers, undefined, "the question stays open")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("Enter in the desktop box confirms an untouched prefill and sends it", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, sent } = await open(false)
  try {
    await page.waitForSelector('textarea[data-surface="questionAnswer"]')
    await page.focus('textarea[data-surface="questionAnswer"]')
    await page.keyboard.press("Enter")
    const rpcs = await sent()
    assert.equal(rpcs.length, 1, "one request")
    assert.deepEqual(rpcs[0].body.answers?.map((a) => a.text), [PREFILL])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A PRESS IS NOT A CLICK. A swipe that starts in the phone's box, or a right-click on the desktop's, staged
// the guess while confirming nothing (found by review on colinhacks/frizz#280).
test("a swipe from the phone's box and a right-click on the desktop's leave an untouched prefill behind", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const phone = await open(true)
  try {
    await openSheet(phone.page)
    const box = await phone.page.$eval("[data-answer-text]", (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    await phone.page.touchscreen.touchStart(box.x, box.y)
    for (let i = 1; i <= 6; i++) await phone.page.touchscreen.touchMove(box.x, box.y - i * 20)
    await phone.page.touchscreen.touchEnd()
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(await phone.page.$eval("[data-answer-as-written]", (el) => el.getAttribute("aria-checked")), "false", "the box still holds no answer")
    assert.deepEqual(phone.errors, [])
  } finally {
    await phone.browser.close()
  }
  const { browser, page, errors, sent } = await open(false)
  try {
    await page.waitForSelector('textarea[data-surface="questionAnswer"]')
    await page.click('textarea[data-surface="questionAnswer"]', { button: "right" })
    await page.keyboard.press("Escape")
    await page.click('textarea[data-surface="chatComposer"]')
    await page.keyboard.type("Hold off on the release for now.")
    await page.keyboard.press("Enter")
    const rpcs = await sent()
    assert.equal(rpcs[0].body.answers, undefined, "the question stays open")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A SELECTION IS NOT A CONFIRMATION. A mouse drag that selects text in the box still ends in a click, and
// staged the whole guess (found by review on colinhacks/frizz#280).
test("selecting text in the desktop box leaves an untouched prefill behind", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, sent } = await open(false)
  try {
    const box = 'textarea[data-surface="questionAnswer"]'
    await page.waitForSelector(box)
    const r = await page.$eval(box, (el) => {
      const b = el.getBoundingClientRect()
      const pad = parseFloat(getComputedStyle(el).paddingLeft)
      return { x: b.x + pad, y: b.y + parseFloat(getComputedStyle(el).paddingTop) + 6 }
    })
    await page.mouse.move(r.x + 1, r.y)
    await page.mouse.down()
    await page.mouse.move(r.x + 20, r.y, { steps: 5 })
    await page.mouse.up()
    assert.ok(await page.$eval(box, (el) => (el as HTMLTextAreaElement).selectionEnd > (el as HTMLTextAreaElement).selectionStart), "the drag selected text")
    await page.click('textarea[data-surface="chatComposer"]')
    await page.keyboard.type("Hold off on the release for now.")
    await page.keyboard.press("Enter")
    const rpcs = await sent()
    assert.equal(rpcs[0].body.answers, undefined, "the question stays open")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A DRAFT FROM BEFORE THE CONFIRMATION RULE. Focusing the phone sheet's box used to write the starting text
// and the edited mark into the tab's drafts, with nothing typed; read now, that pair must stay unconfirmed
// (found by review on colinhacks/frizz#280). The app writes its own keys first (a keystroke), and the test
// rewrites them to what the old focus handler stored.
test("an old draft holding just the starting text stays unconfirmed", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, sent } = await open(false)
  try {
    await page.click('textarea[data-surface="questionAnswer"]')
    await page.keyboard.type("!")
    await page.evaluate((prefill) => {
      const snapshot = JSON.parse(localStorage.getItem("frizz-drafts:v1")!)
      for (const [key, entry] of Object.entries(snapshot.entries) as Array<[string, { value: string }]>) {
        if (!key.startsWith("question:")) continue
        entry.value = key.endsWith(":edited") ? "1" : key.endsWith(":picks") ? entry.value : prefill
      }
      localStorage.setItem("frizz-drafts:v1", JSON.stringify(snapshot))
    }, PREFILL)
    await page.reload({ waitUntil: "networkidle0" })
    assert.equal(await page.$eval('textarea[data-surface="questionAnswer"]', (el) => (el as HTMLTextAreaElement).value), PREFILL)
    await page.click('textarea[data-surface="chatComposer"]')
    await page.keyboard.type("Hold off on the release for now.")
    await page.keyboard.press("Enter")
    const rpcs = await sent()
    assert.equal(rpcs.length, 1, "one request")
    assert.equal(rpcs[0].body.answers, undefined, "the question stays open")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A DOUBLE-CLICK SELECTS A WORD, AND ITS FIRST CLICK SAW NO SELECTION YET, so it staged the whole guess
// (found by review on colinhacks/frizz#280).
test("double-clicking a word in the desktop box leaves an untouched prefill behind", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, sent } = await open(false)
  try {
    const box = (await (await page.waitForSelector('textarea[data-surface="questionAnswer"]'))!.boundingBox())!
    await page.mouse.click(box.x + 22, box.y + box.height / 4, { count: 2 })
    const selected = await page.$eval('textarea[data-surface="questionAnswer"]', (el) => {
      const t = el as HTMLTextAreaElement
      return t.value.slice(t.selectionStart, t.selectionEnd)
    })
    assert.equal(selected, "main", "the double-click selected the word")
    await new Promise((r) => setTimeout(r, 600))
    await page.click('textarea[data-surface="chatComposer"]')
    await page.keyboard.type("Hold off on the release for now.")
    await page.keyboard.press("Enter")
    const rpcs = await sent()
    assert.equal(rpcs.length, 1, "one request")
    assert.equal(rpcs[0].body.answers, undefined, "the question stays open")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// NO TIMER DECIDES IT. A click confirms at once, and a multi-click's later presses take it back, so neither a
// slow double-click, nor a send made right after the click, nor a selection cleared with an arrow key lands
// on the wrong side of a wait (found by review on colinhacks/frizz#280).
test("a slow double-click, a send straight after a click, and a cleared selection all decide the prefill alike", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const box = 'textarea[data-surface="questionAnswer"]'
  const note = async (page: Awaited<ReturnType<typeof open>>["page"], sent: Awaited<ReturnType<typeof open>>["sent"]) => {
    await page.click('textarea[data-surface="chatComposer"]')
    await page.keyboard.type("Hold off on the release for now.")
    await page.keyboard.press("Enter")
    return (await sent())[0].body.answers?.map((a) => a.text)
  }
  // A double-click with 450ms between its presses, inside Windows' 500ms default.
  {
    const { browser, page, errors, sent } = await open(false)
    try {
      const r = (await (await page.waitForSelector(box))!.boundingBox())!
      // Through CDP, which takes each press's click count as given.
      const cdp = await page.createCDPSession()
      const at = { x: r.x + 22, y: r.y + r.height / 4, button: "left" as const }
      const press = async (clickCount: number) => {
        await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", clickCount, ...at })
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", clickCount, ...at })
      }
      await press(1)
      await new Promise((res) => setTimeout(res, 450))
      await press(2)
      assert.equal(await page.$eval(box, (el) => {
        const t = el as HTMLTextAreaElement
        return t.value.slice(t.selectionStart, t.selectionEnd)
      }), "main", "the second press selected the word")
      assert.deepEqual(await note(page, sent), undefined, "the slow double-click staged nothing")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
  // A click, then the note sent at once: the click already confirmed.
  {
    const { browser, page, errors, sent } = await open(false)
    try {
      await page.waitForSelector(box)
      await page.click(box)
      assert.deepEqual(await note(page, sent), [PREFILL], "the click confirmed before the send")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
  // A drag that selects, then an arrow key that clears the selection.
  {
    const { browser, page, errors, sent } = await open(false)
    try {
      const r = await page.$eval(box, (el) => {
        const b = el.getBoundingClientRect()
        const cs = getComputedStyle(el)
        return { x: b.x + parseFloat(cs.paddingLeft), y: b.y + parseFloat(cs.paddingTop) + 6 }
      })
      await page.mouse.move(r.x + 1, r.y)
      await page.mouse.down()
      await page.mouse.move(r.x + 20, r.y, { steps: 5 })
      await page.mouse.up()
      await page.keyboard.press("ArrowRight")
      assert.deepEqual(await note(page, sent), undefined, "the cleared selection staged nothing")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
})

// A MULTI-CLICK TAKES BACK ONLY ITS OWN CONFIRMATION. Double-clicking a word in a box confirmed by an earlier
// click, or edited back to the starting text, keeps the answer staged (found by review on colinhacks/frizz#280).
test("double-clicking a word in an already confirmed box keeps the answer staged", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { browser, page, errors, sent } = await open(false)
  try {
    const box = 'textarea[data-surface="questionAnswer"]'
    const r = (await (await page.waitForSelector(box))!.boundingBox())!
    await page.click(box)
    await page.waitForFunction(() => document.querySelector("[data-question-text-row]")?.className.includes("bg-selection"))
    await new Promise((res) => setTimeout(res, 700))
    await page.mouse.click(r.x + 22, r.y + r.height / 4, { count: 2 })
    await page.click('textarea[data-surface="chatComposer"]')
    await page.keyboard.type("Push the tags too.")
    await page.keyboard.press("Enter")
    const rpcs = await sent()
    assert.deepEqual(rpcs[0].body.answers?.map((a) => a.text), [PREFILL])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

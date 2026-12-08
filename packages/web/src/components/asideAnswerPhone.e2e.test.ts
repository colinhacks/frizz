import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

// AN ASIDE'S ANSWER SCROLLS WHEREVER IT OPENS. On a phone it is a bottom sheet (AsideAnswer.tsx AsideSheet),
// whose own lock lets it scroll by touch, and Add to prompt puts it in the draft. Over a narrow window's
// thread drawer, a modal Radix dialog whose scroll lock sits on its overlay, it is the desktop's panel,
// portaled out of that dialog: every wheel on it was cancelled until PopoverContent took the lock itself
// (ui/PortaledScrollLock, colinhacks/frizz#264). The panel must keep scrolling under a `/` menu opened over
// it from the same box (only the newest lock decides), and the transcript behind it must still scroll. The
// aside's two reads are answered here, so no model runs.
//
// Opt-in: it drives a real Frizz and Chrome. Against a disposable stack (the frizz-stack skill), with any
// thread on the board whose transcript is long enough to scroll:
//
//   nub scripts/adhoc-stack.mjs --port=47731 --project=/abs/throwaway-repo \
//     --claude-bin=$PWD/scripts/scripted-claude.mjs > /tmp/stack.log 2>&1      # background
//   (dispatch one thread, e.g. "[script ending=done paras=30] Aside scroll", through scripts/lib/rpc-client.mjs)
//   FRIZZ_ASIDE_PHONE_E2E_URL=http://127.0.0.1:47731/project/<slug> FRIZZ_ASIDE_PHONE_E2E_SLUG=<thread slug> \
//     nub run test packages/web/src/components/asideAnswerPhone.e2e.test.ts
const baseUrl = process.env.FRIZZ_ASIDE_PHONE_E2E_URL
const slug = process.env.FRIZZ_ASIDE_PHONE_E2E_SLUG

const ANSWER = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of the answer, long enough to wrap onto a second line on a phone.`).join("\n\n")
const ANSWER_SCROLLER = "[data-aside-answer] .overflow-y-auto"

// adhoc-stack runs without the launcher supervisor; only its status probe is answered here. The aside's
// ask and its run are answered with a finished, long answer. Every touchmove and wheel is recorded on
// window, in the bubble phase: after react-remove-scroll's document listeners.
async function preparePage(page: Page): Promise<void> {
  await page.setRequestInterception(true)
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    const json = (result: unknown) => request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ result }) })
    if (path === "/_frizz/control/status") {
      void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ protocol: 1, state: "ready", updateRestart: false }) })
    } else if (path.endsWith("/rpc/askAside")) {
      void json({ id: "aside-e2e", seenUntil: new Date().toISOString() })
    } else if (path.endsWith("/rpc/asideRun")) {
      void json({ id: "aside-e2e", question: "What happened?", at: new Date().toISOString(), status: "done", answer: ANSWER, steps: [] })
    } else void request.continue()
  })
  await page.evaluateOnNewDocument(() => {
    const w = window as unknown as { cancelled: boolean[] }
    w.cancelled = []
    for (const type of ["touchmove", "wheel"]) window.addEventListener(type, (e) => w.cancelled.push(e.defaultPrevented), { passive: true })
  })
}

/** The thread's drawer, opened over the page as a thread link opens it. */
async function openDrawer(page: Page, path: string): Promise<string> {
  await page.goto(`${baseUrl}${path}`, { waitUntil: "domcontentloaded" })
  await page.evaluate((thread) => {
    history.pushState(null, "", `${location.pathname}?thread=${thread}`)
    dispatchEvent(new PopStateEvent("popstate"))
  }, slug!)
  const prompt = "[role='dialog'] [data-thread-surface] textarea"
  await page.waitForSelector(prompt)
  await page.waitForFunction(() => document.body.hasAttribute("data-scroll-locked"))
  // A draft kept from an earlier run (Add to prompt writes one) would turn `/btw` into plain text.
  await page.$eval(prompt, (el) => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
    set.call(el, "")
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })
  return prompt
}

async function ask(page: Page, prompt: string): Promise<void> {
  await page.focus(prompt)
  await page.keyboard.type("/btw What happened?")
  await page.keyboard.press("Enter")
  await page.waitForFunction((sel) => {
    const el = document.querySelector(sel)
    return el && el.textContent?.includes("Paragraph 40") && el.scrollHeight > el.clientHeight + 200
  }, {}, ANSWER_SCROLLER)
}

const cancelled = (page: Page) => page.evaluate(() => (window as unknown as { cancelled: boolean[] }).cancelled)
const resetCancelled = (page: Page) => page.evaluate(() => { (window as unknown as { cancelled: boolean[] }).cancelled = [] })

/** The lowest point of `sel` nothing covers: a `/` menu opens over the prompt box, and over the panel's foot. */
function openPoint(page: Page, sel: string): Promise<{ x: number; y: number }> {
  return page.$eval(sel, (el) => {
    const r = el.getBoundingClientRect()
    const x = r.left + r.width / 2
    let y = r.bottom - 30
    while (y > r.top + 30 && !el.contains(document.elementFromPoint(x, y))) y -= 10
    return { x, y }
  })
}

async function wheelScrolls(page: Page, sel: string, label: string): Promise<void> {
  await page.$eval(sel, (el) => { el.scrollTop = 0 })
  const at = await openPoint(page, sel)
  await page.mouse.move(at.x, at.y)
  await resetCancelled(page)
  for (let i = 0; i < 3; i++) await page.mouse.wheel({ deltaY: 120 })
  await new Promise((resolve) => setTimeout(resolve, 400))
  const events = await cancelled(page)
  assert.ok(events.length > 0 && events.every((was) => !was), `${label}: no wheel is cancelled: ${JSON.stringify(events)}`)
  assert.ok(await page.$eval(sel, (el) => el.scrollTop) > 0, `${label}: it scrolls`)
}

test("on a phone an aside's long answer is a sheet that scrolls by touch, and Add to prompt puts it in the draft", {
  skip: !baseUrl || !slug,
  timeout: 120_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  try {
    await preparePage(page)
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    const prompt = await openDrawer(page, "")
    await page.focus(prompt)
    await page.keyboard.type("/btw What happened?")
    await page.click("[role='dialog'] button[aria-label='Send']")
    await page.waitForFunction((sel) => document.querySelector(sel)?.textContent?.includes("Paragraph 40"), {}, ANSWER_SCROLLER)

    // Settled: a drag that lands while the sheet is still rising is the sheet's, not its scroller's.
    await page.waitForFunction(() => {
      const sheet = document.querySelector("[data-aside-answer]")
      const scrim = sheet?.parentElement
      return sheet && [sheet, ...(scrim ? [scrim] : [])].every((el) => el.getAnimations({ subtree: true }).every((a) => a.playState !== "running"))
    })
    const sheet = await page.$eval("[data-aside-answer]", (el) => el.getBoundingClientRect().width)
    assert.equal(sheet, 390, "the sheet is the screen's width")
    const at = await openPoint(page, ANSWER_SCROLLER)
    await resetCancelled(page)
    await page.touchscreen.touchStart(at.x, at.y)
    for (let step = 1; step <= 6; step++) await page.touchscreen.touchMove(at.x, at.y - 25 * step)
    await page.touchscreen.touchEnd()
    await new Promise((resolve) => setTimeout(resolve, 500))
    const moves = await cancelled(page)
    assert.ok(moves.length > 0 && moves.every((was) => !was), `no touchmove on the sheet is cancelled: ${JSON.stringify(moves)}`)
    assert.ok(await page.$eval(ANSWER_SCROLLER, (el) => el.scrollTop) > 0, "the sheet scrolls")

    await page.click("[data-aside-add]")
    await page.waitForFunction(() => !document.querySelector("[data-aside-answer]"))
    assert.match(await page.$eval(prompt, (el) => (el as HTMLTextAreaElement).value), /^Asked aside: What happened\?/, "the answer is in the draft")
    assert.ok(await page.$("[role='dialog'] [data-thread-surface]"), "and the drawer is still open")
    assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
  } finally {
    await browser.close()
  }
})

test("over a narrow window's modal drawer the panel scrolls, under a / menu too, and the transcript behind it still does", {
  skip: !baseUrl || !slug,
  timeout: 120_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  try {
    await preparePage(page)
    await page.setViewport({ width: 720, height: 800, deviceScaleFactor: 1 })
    const prompt = await openDrawer(page, "/status/active")
    await ask(page, prompt)
    await wheelScrolls(page, ANSWER_SCROLLER, "the panel")

    // The transcript above the panel keeps its own scroll while the answer is up.
    await page.evaluate(() => {
      const scroller = [...document.querySelectorAll<HTMLElement>("[role='dialog'] *")].find((el) => {
        const s = getComputedStyle(el)
        return (s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 200 && !el.matches("textarea")
      })!
      scroller.setAttribute("data-e2e-transcript", "")
    })
    await wheelScrolls(page, "[data-e2e-transcript]", "the transcript behind it")

    // A panel opened over it from the same prompt box leaves it scrolling: only the newest lock decides.
    await page.focus(prompt)
    await page.keyboard.type("/")
    await page.waitForSelector("[data-slash-menu]")
    await wheelScrolls(page, ANSWER_SCROLLER, "under the / menu")
    assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
  } finally {
    await browser.close()
  }
})

// ASKED FROM A COMMENT'S SHEET, THE ANSWER STAYS UP. The comment sheet goes once the server takes the
// question, through Back, and the answer's sheet comes up in the same breath: its history entry was pushed
// before that Back landed, so the Back popped it and the answer closed at once, and the next Back closed
// the thread (lib/backDismiss.ts, review on colinhacks/frizz#265). Taps are trusted touches, as a finger's.
test("on a phone, Ask aside from a comment's sheet keeps the answer up, and Back then closes it alone", {
  skip: !baseUrl || !slug,
  timeout: 120_000,
}, () => askFromCommentSheet({ staleEntry: false }))

// The comment sheet's Back lands on a stale entry and goes on past it: the answer waits for where that Back
// stops, not for its first landing, or the step past the stale entry popped the answer's (review on
// colinhacks/frizz#265).
test("the same over a stale layer entry: the answer waits for the Back to stop, not just to land", {
  skip: !baseUrl || !slug,
  timeout: 120_000,
}, () => askFromCommentSheet({ staleEntry: true }))

async function askFromCommentSheet({ staleEntry }: { staleEntry: boolean }): Promise<void> {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  try {
    await preparePage(page)
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await openDrawer(page, "")
    // An entry a closed layer left behind (a link out of it, a reload with it up), under the comment sheet's.
    if (staleEntry) await page.evaluate(() => history.pushState({ ...(history.state ?? {}), frizzLayer: 1 }, ""))
    const cdp = await page.createCDPSession()
    const tap = async (selector: string) => {
      const at = await page.$eval(selector, (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] })
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    }
    const settled = (sel: string) => page.waitForFunction((s) => {
      const el = document.querySelector(s)
      return el !== null && el.getAnimations({ subtree: true }).length === 0
    }, {}, sel)

    // A touch selection of a passage, as a long press and its handles leave it, raises the Comment button.
    await page.evaluate(() => {
      const passage = [...document.querySelectorAll("[role='dialog'] .md-body p")].find((el) => (el.textContent ?? "").length > 40)!
      passage.scrollIntoView({ block: "center" })
      const range = document.createRange()
      range.selectNodeContents(passage)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(range)
    })
    await page.waitForSelector("[data-comment-selection]", { visible: true })
    await tap("[data-comment-selection]")
    await page.waitForSelector("[data-comment-sheet] textarea", { visible: true })
    await settled("[data-comment-sheet]")
    await page.focus("[data-comment-sheet] textarea")
    await page.keyboard.type("Why here?")
    await tap("[data-comment-sheet] [data-comment-aside]")

    await page.waitForFunction(() => !document.querySelector("[data-comment-sheet]") && document.querySelector("[data-aside-answer]"))
    // Long enough for the comment sheet's Back to have landed (its fallback is 400ms).
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.ok(await page.$("[data-aside-answer]"), "the answer is still up once the comment sheet's Back has landed")

    await page.evaluate(() => history.back())
    await page.waitForFunction(() => !document.querySelector("[data-aside-answer]"))
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.ok(await page.$("[role='dialog'] [data-thread-surface]"), "Back closed the answer and left the thread open")
    assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
  } finally {
    await browser.close()
  }
}

import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

// AN ASIDE'S ANSWER SCROLLS ON A PHONE, and the transcript behind it still does. The answer opens in a
// Radix popover portaled out of the phone's thread drawer, a modal dialog whose scroll lock sits on its
// overlay: every touchmove outside the drawer's own element was cancelled, the panel's included, so an
// answer longer than the panel could not be read past its first screen (colinhacks/frizz#264). Reopened
// over a drawer that mounts with the aside already up, it must scroll too: the prompt box it hangs from
// mounts in the same commit as the panel. And a `/` menu opened over it must not freeze it again. Trusted touch events (Input.dispatchTouchEvent), as a finger
// sends them; the aside's two reads are answered here, so no model runs.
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

type Move = { prevented: boolean; cancelable: boolean }

const ANSWER = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of the answer, long enough to wrap onto a second line on a phone.`).join("\n\n")

// adhoc-stack runs without the launcher supervisor; only its status probe is answered here. The aside's
// ask and its run are answered with a finished, long answer.
async function stubRequests(page: Page): Promise<void> {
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
}

async function drag(page: Page, x: number, y: number, dy: number): Promise<Move[]> {
  await page.evaluate(() => { (window as unknown as { moves: Move[] }).moves = [] })
  await page.touchscreen.touchStart(x, y)
  for (let step = 1; step <= 6; step++) await page.touchscreen.touchMove(x, y + (dy * step) / 6)
  await page.touchscreen.touchEnd()
  await new Promise((resolve) => setTimeout(resolve, 500))
  return page.evaluate(() => (window as unknown as { moves: Move[] }).moves)
}

const ANSWER_SCROLLER = "[data-aside-answer] .overflow-y-auto"

async function answerScrolls(page: Page, label: string): Promise<void> {
  await page.waitForFunction((sel) => {
    const el = document.querySelector(sel)
    return el && el.textContent?.includes("Paragraph 40") && el.scrollHeight > el.clientHeight + 200
  }, {}, ANSWER_SCROLLER)
  // The lowest point of the answer nothing covers: a `/` menu opens over the prompt box, and over its foot.
  const box = await page.$eval(ANSWER_SCROLLER, (el) => {
    const r = el.getBoundingClientRect()
    const x = r.left + r.width / 2
    let y = r.bottom - 30
    while (y > r.top + 30 && !el.contains(document.elementFromPoint(x, y))) y -= 10
    return { x, y, top: el.scrollTop }
  })
  assert.equal(box.top, 0, `${label}: the answer opens at its top`)
  const moves = await drag(page, box.x, box.y, -150)
  assert.ok(moves.length > 0, `${label}: the drag reached the page`)
  assert.ok(moves.every((m) => !m.prevented), `${label}: no touchmove on the answer is cancelled: ${JSON.stringify(moves)}`)
  assert.ok(await page.$eval(ANSWER_SCROLLER, (el) => el.scrollTop) > 0, `${label}: the answer scrolls`)
}

test("on a phone's thread drawer an aside's long answer scrolls, and the transcript behind it still does", {
  skip: !baseUrl || !slug,
  timeout: 120_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))

  try {
    await stubRequests(page)
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await page.evaluateOnNewDocument(() => {
      const w = window as unknown as { moves: Move[] }
      w.moves = []
      // On window, in the bubble phase: after react-remove-scroll's document listeners.
      window.addEventListener("touchmove", (e) => w.moves.push({ prevented: e.defaultPrevented, cancelable: e.cancelable }), { passive: true })
    })
    await page.goto(baseUrl!, { waitUntil: "domcontentloaded" })
    await page.waitForSelector("[data-mobile-board]")
    const open = () => page.evaluate((thread) => {
      history.pushState(null, "", `${location.pathname}?thread=${thread}`)
      dispatchEvent(new PopStateEvent("popstate"))
    }, slug!)
    await open()
    const prompt = "[role='dialog'] [data-thread-surface] textarea"
    await page.waitForSelector(prompt)
    await page.waitForFunction(() => document.body.hasAttribute("data-scroll-locked"))

    await page.focus(prompt)
    await page.keyboard.type("/btw What happened?")
    await page.click("[role='dialog'] button[aria-label='Send']")
    await answerScrolls(page, "asked")

    // The transcript above the panel keeps its own scroll while the answer is up.
    const behind = await page.evaluate(() => {
      const panel = document.querySelector("[data-aside-answer]")!.getBoundingClientRect()
      const dialog = document.querySelector("[role='dialog']")!
      const scroller = [...dialog.querySelectorAll<HTMLElement>("*")].find((el) => {
        const s = getComputedStyle(el)
        return (s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 200 && !el.matches("textarea")
      })!
      scroller.setAttribute("data-e2e-transcript", "")
      const r = scroller.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: Math.min(panel.top, r.bottom) - 40, top: scroller.scrollTop }
    })
    const onTranscript = await drag(page, behind.x, behind.y, -150)
    assert.ok(onTranscript.every((m) => !m.prevented), `no touchmove on the transcript is cancelled: ${JSON.stringify(onTranscript)}`)
    assert.notEqual(await page.$eval("[data-e2e-transcript]", (el) => el.scrollTop), behind.top, "the transcript scrolls behind the answer")

    // A panel opened over it from the same prompt box (the `/` menu) leaves the answer scrolling: only the
    // newest lock decides (review on colinhacks/frizz#264).
    await page.$eval(ANSWER_SCROLLER, (el) => { el.scrollTop = 0 })
    await page.focus(prompt)
    await page.keyboard.type("/")
    await page.waitForSelector("[data-slash-menu]")
    await answerScrolls(page, "under the / menu")
    await page.keyboard.press("Backspace")
    await page.waitForFunction(() => !document.querySelector("[data-slash-menu]"))

    // Closed and reopened with the aside still up: the drawer, its prompt box and the panel mount together.
    await page.goBack()
    await page.waitForFunction(() => !document.querySelector("[data-aside-answer]") && !document.body.hasAttribute("data-scroll-locked"))
    await open()
    await page.waitForSelector("[data-aside-answer]")
    await answerScrolls(page, "reopened")

    assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
  } finally {
    await browser.close()
  }
})

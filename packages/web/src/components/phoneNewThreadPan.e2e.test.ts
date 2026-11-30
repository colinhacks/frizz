import assert from "node:assert/strict"
import test from "node:test"

// FRIZZ_PHONE_NEW_THREAD_PAN_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_PHONE_NEW_THREAD_PAN_E2E_URL

// A DRAG ON THE PHONE'S NEW-THREAD PROMPT MUST NOT PAN THE PAGE (lib/touchPanGuard). With the keyboard
// up, iOS panned the visual viewport under any drag the page let through, and the dialog's scroll lock
// let through every drag on the focused prompt. Headless Chrome has no keyboard to pan under, so this
// pins the cause: a drag on a short prompt is cancelled, and a long prompt still scrolls, straight or
// diagonal. Trusted touch events (Input.dispatchTouchEvent), as a finger sends them.
test("the phone's new-thread page cancels a drag on its prompt unless the prompt can scroll", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))

  try {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone`, { waitUntil: "networkidle0" })
    const prompt = "[data-phone-new-thread] textarea"
    await page.waitForSelector(prompt)
    await page.evaluate(() => {
      const w = window as unknown as { moves: { prevented: boolean; cancelable: boolean }[] }
      w.moves = []
      // On window, in the bubble phase: after the page's guard and react-remove-scroll's document listener.
      window.addEventListener("touchmove", (e) => w.moves.push({ prevented: e.defaultPrevented, cancelable: e.cancelable }), { passive: true })
    })
    const drag = async (dx: number, dy: number) => {
      await page.evaluate(() => { (window as unknown as { moves: unknown[] }).moves = [] })
      const box = await page.$eval(prompt, (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
      await page.touchscreen.touchStart(box.x, box.y)
      for (let step = 1; step <= 6; step++) await page.touchscreen.touchMove(box.x + (dx * step) / 6, box.y + (dy * step) / 6)
      await page.touchscreen.touchEnd()
      return page.evaluate(() => (window as unknown as { moves: { prevented: boolean; cancelable: boolean }[] }).moves)
    }
    const scrollTop = () => page.$eval(prompt, (el) => el.scrollTop)

    await page.focus(prompt)
    await page.keyboard.type("Fix the flaky upload")
    const short = (await drag(0, -200)).filter((m) => m.cancelable)
    assert.ok(short.length > 0, "the drag sent cancelable touchmoves")
    assert.ok(short.every((m) => m.prevented), `every touchmove on a short prompt is cancelled: ${JSON.stringify(short)}`)

    // A prompt long enough to scroll inside itself.
    await page.$eval(prompt, (el) => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
      set.call(el, Array.from({ length: 400 }, (_, i) => `line ${i + 1}`).join("\n"))
      el.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await page.waitForFunction((sel) => { const el = document.querySelector(sel)!; return el.scrollHeight > el.clientHeight + 200 }, {}, prompt)

    // A drag's fling keeps scrolling after the finger lifts, and while it runs Chrome sends the next
    // drag's touchmoves uncancelable, which would pass these checks whatever the guard did.
    const settled = async () => {
      let last = await scrollTop()
      for (let i = 0; i < 40; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        const now = await scrollTop()
        if (now === last) return now
        last = now
      }
      return last
    }
    // The first move decides the whole gesture, so it is the one that must go through.
    const takenFirst = (moves: { prevented: boolean; cancelable: boolean }[]) => moves[0]?.cancelable === true && moves[0].prevented === false

    // More sideways than up, but steep enough that Chrome does not rail it onto the x axis: the prompt
    // takes its vertical part.
    const diagonal = await drag(-150, -120)
    assert.ok(takenFirst(diagonal), `a diagonal drag a long prompt can take is not cancelled: ${JSON.stringify(diagonal[0])}`)
    assert.ok((await settled()) > 0, "the diagonal drag scrolled the prompt")

    // Back to the top first: a fling can carry the prompt to its end, and a drag with no room left is
    // rightly cancelled.
    await page.$eval(prompt, (el) => { el.scrollTop = 0 })
    // Finger up, straight: toward the end.
    const straight = await drag(0, -240)
    assert.ok(takenFirst(straight), `a drag toward the end of a long prompt is not cancelled: ${JSON.stringify(straight[0])}`)
    assert.ok((await settled()) > 0, "the straight drag scrolled the prompt")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

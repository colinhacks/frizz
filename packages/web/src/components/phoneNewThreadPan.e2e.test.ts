import assert from "node:assert/strict"
import test from "node:test"

// FRIZZ_PHONE_NEW_THREAD_PAN_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_PHONE_NEW_THREAD_PAN_E2E_URL

type Move = { prevented: boolean; cancelable: boolean }

// A DRAG ON A PHONE'S TEXT BOX MUST NOT PAN THE PAGE UNDER THE KEYBOARD (lib/touchPanGuard). With the
// keyboard up, iOS panned the visual viewport under any drag the page let through, and the dialog's
// scroll lock let through every drag on the focused prompt. Headless Chrome has no keyboard, so this
// raises one the way a phone's does, by shortening the visual viewport, and pins the cause on the
// new-thread page: a drag on a short prompt is cancelled, a long prompt still scrolls, straight or
// diagonal, and the drags a phone uses to move the caret and the selection are never cancelled. With
// the keyboard down there is nothing to pan, and the guard stays out of the way. Trusted touch events
// (Input.dispatchTouchEvent), as a finger sends them.
test("with the keyboard up, the phone's new-thread page cancels a drag that can only pan it, and no text gesture", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))

  try {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await page.evaluateOnNewDocument(() => {
      const w = window as unknown as { moves: Move[]; keyboard: boolean }
      w.moves = []
      w.keyboard = false
      // On window, in the bubble phase: after the guard's and react-remove-scroll's document listeners.
      window.addEventListener("touchmove", (e) => w.moves.push({ prevented: e.defaultPrevented, cancelable: e.cancelable }), { passive: true })
      // A phone's keyboard shortens the visual viewport and leaves the layout viewport alone.
      const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "height")!
      Object.defineProperty(VisualViewport.prototype, "height", { configurable: true, get() { return w.keyboard ? 500 : height.get!.call(this) } })
    })
    await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone`, { waitUntil: "networkidle0" })
    const prompt = "[data-phone-new-thread] textarea"
    await page.waitForSelector(prompt)
    // The page slides up as it opens (lib/sheetMotion.tsx): every drag below is on a page at rest.
    await page.waitForFunction(() => {
      const dialog = document.querySelector("[data-sheet-phase]:has([data-phone-new-thread])")
      return dialog?.getAttribute("data-sheet-phase") === "open" && dialog.getAnimations().length === 0
    })
    const keyboard = async (up: boolean) => {
      await page.evaluate((up) => {
        (window as unknown as { keyboard: boolean }).keyboard = up
        window.visualViewport!.dispatchEvent(new Event("resize"))
      }, up)
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const center = () => page.$eval(prompt, (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
    const drag = async (dx: number, dy: number, from?: { x: number; y: number }, holdMs = 0) => {
      await page.evaluate(() => { (window as unknown as { moves: Move[] }).moves = [] })
      const start = from ?? await center()
      await page.touchscreen.touchStart(start.x, start.y)
      if (holdMs) await new Promise((resolve) => setTimeout(resolve, holdMs))
      for (let step = 1; step <= 6; step++) await page.touchscreen.touchMove(start.x + (dx * step) / 6, start.y + (dy * step) / 6)
      await page.touchscreen.touchEnd()
      // A drag let through can leave Chrome mid-scroll, which sends the next drag's moves uncancelable.
      await new Promise((resolve) => setTimeout(resolve, 250))
      return page.evaluate(() => (window as unknown as { moves: Move[] }).moves)
    }
    const cancelled = (moves: Move[]) => {
      const cancelable = moves.filter((m) => m.cancelable)
      return cancelable.length > 0 && cancelable.every((m) => m.prevented)
    }
    const select = (start: number, end: number) => page.$eval(prompt, (el, start, end) => (el as HTMLTextAreaElement).setSelectionRange(start, end), start, end)
    const scrollTop = () => page.$eval(prompt, (el) => el.scrollTop)

    await page.focus(prompt)
    await page.keyboard.type("Fix the flaky upload")

    // Keyboard down: nothing to pan, so the guard leaves the drag to the dialog's lock, which lets a
    // drag on the focused box through.
    assert.equal(cancelled(await drag(0, -200)), false, "with the keyboard down a drag on the prompt is left alone")

    await keyboard(true)
    const short = await drag(0, -200)
    assert.ok(short.some((m) => m.cancelable), "the drag sent cancelable touchmoves")
    assert.ok(cancelled(short), `every touchmove on a short prompt is cancelled: ${JSON.stringify(short)}`)
    assert.ok(cancelled(await drag(0, 200)), "and toward the top, too")

    // The phone's own text gestures, each of which a cancelled touchmove breaks on an iPhone.
    assert.equal(cancelled(await drag(0, -120, undefined, 400)), false, "a long press, then a drag: the loupe moving the caret")
    // A finger that moves at once but slowly is panning, not holding. Its first pixels never reach the guard's
    // own listener (lib/tapDrift), and Chrome sends none of a real drag's, so these moves are dispatched by hand.
    const slow = await page.evaluate(async (sel) => {
      const target = document.querySelector(sel)!
      const r = target.getBoundingClientRect()
      const [x, y] = [r.left + r.width / 2, r.top + r.height / 2]
      const fire = (type: string, dy: number) => {
        const touch = new Touch({ identifier: 1, target, clientX: x, clientY: y + dy })
        const held = type === "touchend" ? [] : [touch]
        const event = new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: held, targetTouches: held, changedTouches: [touch] })
        target.dispatchEvent(event)
        return event.defaultPrevented
      }
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      fire("touchstart", 0)
      await wait(50)
      fire("touchmove", -3)
      await wait(300)
      const moves = [fire("touchmove", -20), fire("touchmove", -60)]
      fire("touchend", -60)
      return moves
    }, prompt)
    assert.deepEqual(slow, [true, true], "a slow pan is still a pan")
    await select(0, 3)
    assert.equal(cancelled(await drag(0, -120)), false, "a drag with a range selected may be on a handle")
    await select(0, 0)
    const caret = await page.$eval(prompt, (el) => {
      const r = el.getBoundingClientRect()
      const s = getComputedStyle(el)
      return { x: r.left + parseFloat(s.paddingLeft), y: r.top + parseFloat(s.paddingTop) + parseFloat(s.lineHeight) / 2 }
    })
    assert.equal(cancelled(await drag(0, 120, caret)), false, "a drag that starts on the caret picks it up")
    const away = await drag(0, -120, { x: caret.x + 80, y: caret.y })
    const selection = await page.$eval(prompt, (el) => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd])
    assert.ok(cancelled(away), `the same line, away from the caret, is a pan: ${JSON.stringify({ away, selection, caret })}`)

    // A prompt long enough to scroll inside itself.
    await page.$eval(prompt, (el) => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
      set.call(el, Array.from({ length: 400 }, (_, i) => `line ${i + 1}`).join("\n"))
      el.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await page.waitForFunction((sel) => { const el = document.querySelector(sel)!; return el.scrollHeight > el.clientHeight + 200 }, {}, prompt)
    await page.$eval(prompt, (el) => { el.scrollTop = 0 })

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
    const takenFirst = (moves: Move[]) => moves[0]?.cancelable === true && moves[0].prevented === false

    assert.ok(cancelled(await drag(0, 120)), "at the top of a long prompt, a pull down has nothing to scroll")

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

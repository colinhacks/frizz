import assert from "node:assert/strict"
import test from "node:test"

// A SELECTION ON A PHONE (components/TranscriptComments.tsx). The browser makes a touch selection and
// decides what a tap or a scroll does to it; the Comment control only has to keep out of the way. On a
// phone that control is the Comment bar's button, floating over the transcript above the prompt box
// (PhoneCommentsLine), and nothing is drawn over the passage itself.
//
// Safari is what it got in the way of, and no headless browser here is Safari (the iPhone readings are in
// the layer's own comment). What these pin is the cause, which any engine shows: a finger's press must not
// take the button away, since Safari drops a tap whose press changed the page, and the button must not
// wait for an end event, since an iPhone's handle sends none. Then the button does its job: the comment
// is written in the touch sheet and lands on the passage that was selected.
//
// An isolated adhoc-stack seeded by scripts/seed-done-thread.mjs. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port>        (prints the board url and the sandbox HOME)
//   nub scripts/seed-done-thread.mjs --home=<HOME> --port=<port>
//   FRIZZ_SELECTION_TOUCH_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
const url = process.env.FRIZZ_SELECTION_TOUCH_E2E_URL

test("a finger's press leaves the Comment button and the selection to the browser", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", error => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(`${url}?thread=done-thread`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-commentable]", { visible: true })
    await page.$eval("[data-commentable]", (el) => el.scrollIntoView({ block: "start" }))
    const cdp = await page.createCDPSession()

    /** Select `length` characters of the first agent message's first long line, as a long press or a handle does. */
    const select = (length: number) => page.evaluate((length) => {
      const walker = document.createTreeWalker(document.querySelector("[data-commentable]")!, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode())) if (node.textContent!.trim().length > 20) break
      const range = document.createRange()
      range.setStart(node!, 0)
      range.setEnd(node!, length)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(range)
      const box = range.getBoundingClientRect()
      return { x: box.x, y: box.y, right: box.right, bottom: box.bottom, text: range.toString() }
    }, length)
    /** One pointer event on the passage, as the page hears it. */
    const pointer = (type: string, pointerType: string) => page.evaluate((type, pointerType) => {
      document.querySelector("[data-commentable]")!.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType, button: 0, clientX: 40, clientY: 700 }))
    }, type, pointerType)
    const frames = () => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 60)))))
    // The Comment bar's button. Its frame stays in the page while it fades out, so "gone" waits for it to
    // leave the DOM, and "shows" for it to be there and visible.
    const COMMENT = "[data-comment-selection]"
    const comment = () => page.$(COMMENT).then(Boolean)
    const selected = () => page.evaluate(() => String(getSelection()))
    const commentShows = () => page.waitForSelector(COMMENT, { visible: true })
    const commentGone = () => page.waitForFunction((sel) => !document.querySelector(sel), {}, COMMENT)
    const clear = async () => {
      await page.evaluate(() => getSelection()!.removeAllRanges())
      await commentGone()
    }

    // A press anywhere in the thread, while a passage is selected, draws nothing and removes nothing.
    await select(15)
    await commentShows()
    assert.equal(await page.$("[data-comment-button]"), null, "the bar offers Comment, so nothing floats over the passage")
    await pointer("pointerdown", "touch")
    await frames()
    assert.equal(await comment(), true, "a finger's press leaves the Comment button where it was")
    await pointer("pointerup", "touch")

    // An iPhone's handle: a pointerdown, the selection moving, and no end event at all.
    await clear()
    await select(8)
    await commentShows()
    await pointer("pointerdown", "touch")
    await select(15)
    await frames()
    assert.equal(await comment(), true, "a dragged handle leaves Comment on the passage it selected")

    // A mouse's press leaves it too, through either end event. The floating button over the passage hid
    // while a mouse dragged out a selection under it; the bar stands over the transcript, apart from the
    // passage, and follows the selection alone.
    for (const end of ["pointerup", "pointercancel"]) {
      await clear()
      await select(15)
      await commentShows()
      await pointer("pointerdown", "mouse")
      await frames()
      assert.equal(await comment(), true, "a mouse's press leaves the bar's Comment")
      await pointer(end, "mouse")
      await frames()
      assert.equal(await comment(), true, `and so does its ${end}`)
    }

    // Real touches, which the browser acts on itself: a scroll keeps the passage and its Comment, a tap
    // elsewhere drops both.
    const touch = async (x: number, y: number, to?: { x: number; y: number }) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
      for (let i = 1; to && i <= 8; i++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (to.x - x) * i / 8, y: y + (to.y - y) * i / 8 }] })
        await new Promise((r) => setTimeout(r, 16))
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    }
    /** A finger's tap on the middle of an element. */
    const tap = async (selector: string) => {
      const at = await page.$eval(selector, (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
      await touch(at.x, at.y)
    }
    await clear()
    const box = await select(15)
    await commentShows()
    await touch(box.x + 200, box.bottom + 160, { x: box.x + 200, y: box.bottom + 80 })
    await frames()
    assert.notEqual(await selected(), "", "a scroll keeps the passage")
    assert.equal(await comment(), true, "and its Comment button")
    await touch(box.x + 200, box.bottom + 160)
    await commentGone()
    assert.equal(await selected(), "", "a tap elsewhere drops the passage")

    // The bar's Comment writes the comment in the touch sheet, which quotes the passage, and Add comment
    // leaves it on that passage: one pending comment, held over the text that was selected.
    const passage = await select(15)
    await commentShows()
    // The bar fades and slides in: a finger taps it where it comes to rest.
    await page.waitForSelector('[data-comment-selection-bar][data-presence="static"]')
    // "Jump to latest" over the bar, mounted after it: the seeded thread fits the screen, so a spacer at its
    // end puts the reader away from the tail with the passage still in view.
    await page.evaluate(() => {
      const scroller = document.querySelector("[data-commentable]")!.closest("[data-scroll-view]")!
      const spacer = document.createElement("div")
      spacer.style.height = "3000px"
      scroller.firstElementChild!.append(spacer)
    })
    // The thread follows its tail onto the spacer; a reader scrolling back up leaves it.
    await frames()
    await page.mouse.move(200, 300)
    await page.mouse.wheel({ deltaY: -4000 })
    await page.waitForFunction(() => document.querySelector("[data-jump-to-latest]")?.closest<HTMLElement>("[data-presence]")?.dataset.presence === "static")
    // NO DEAD GAP: every point from "Jump to latest" down to the prompt box, edge to edge, is Comment or
    // Cancel. A point between them used to reach the transcript, and a tap there cleared the selection and
    // took the bar away with it.
    const band = await page.evaluate(() => {
      const bar = document.querySelector("[data-comment-selection-bar]")!
      const buttons = [...bar.querySelectorAll("button")]
      const pills = Math.min(...buttons.map((b) => b.getBoundingClientRect().top))
      // Whatever stands above the bar in the layer, whichever of them mounted first.
      const above = [...bar.parentElement!.children].filter((el) => el !== bar).map((el) => el.getBoundingClientRect().bottom).filter((y) => y <= pills)
      const top = above.length ? Math.max(...above) : pills
      const bottom = document.querySelector("[data-thread-chat-footer]")!.getBoundingClientRect().top
      const missed: string[] = []
      // Every pixel: a seam one pixel wide is still a tap that clears the selection. Whole pixels, since
      // Chrome rounds the point it hit-tests and x = 389.5 would land past a 390px screen's edge.
      for (let y = Math.ceil(top); y < bottom; y++) {
        for (let x = 0; x < innerWidth; x++) {
          const hit = document.elementFromPoint(x, y)
          // A toast is drawn over everything and takes its own taps.
          if (!buttons.some((b) => b.contains(hit)) && !hit?.closest("[data-toast]")) missed.push(`${x},${y} ${hit?.outerHTML.slice(0, 80)}`)
        }
      }
      return { missed, corner: { x: 4, y: bottom - 4 } }
    })
    assert.deepEqual(band.missed.slice(0, 5), [], "no point around the bar's buttons reaches the transcript")
    // A swipe from what was the gap, under Comment's pill at the screen's edge, is not a tap: it keeps the
    // passage and opens nothing. A tap from the same point is Comment.
    await touch(band.corner.x, band.corner.y, { x: band.corner.x + 10, y: band.corner.y - 120 })
    await frames()
    assert.equal(await page.$("[data-comment-sheet]"), null, "a swipe from the bar opens no comment")
    assert.equal(await selected(), passage.text, "and keeps the passage")
    await touch(band.corner.x, band.corner.y)
    await page.waitForSelector("[data-comment-sheet] textarea", { visible: true })
    // The sheet slides up and takes the focus itself: a finger taps into its box once it is at rest.
    await page.waitForFunction(() => new Promise<boolean>((done) => {
      const top = () => document.querySelector("[data-comment-sheet]")!.getBoundingClientRect().top
      const was = top()
      setTimeout(() => done(top() === was), 120)
    }))
    assert.equal(await page.$eval("[data-comment-sheet-quote]", (el) => el.textContent), passage.text, "the sheet quotes the selected passage")
    // The passage is lit the whole time the comment is written on it. The open sheet is a modal dialog,
    // which marks the rest of the app aria-hidden: the transcript's text still counts as transcript.
    /** The passages a highlight paints now. */
    const highlighted = (name: string) => page.evaluate((name) => [...(CSS.highlights.get(name) ?? [])].map((range) => String(range)), name)
    assert.equal(await page.$eval("#root", (el) => el.getAttribute("aria-hidden")), "true", "the sheet hides the app from a screen reader while it is open")
    assert.deepEqual(await highlighted("frizz-comment-active"), [passage.text], "the passage being written on is lit")
    await tap("[data-comment-sheet] textarea")
    await page.keyboard.type("Say which one.")
    await frames()
    assert.deepEqual(await highlighted("frizz-comment-active"), [passage.text], "and stays lit as the words are typed")
    // Add comment leaves it on that passage at once: one pending comment, held over the text that was selected.
    await tap("[data-comment-sheet] [data-comment-save]")
    await page.waitForFunction(() => !document.querySelector("[data-comment-sheet]"))
    await page.waitForSelector('[data-pending-comments="1"]', { visible: true })
    await frames()
    assert.deepEqual(await highlighted("frizz-comment"), [passage.text], "the comment is held over the passage that was selected, with no reload")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

import assert from "node:assert/strict"
import test from "node:test"

// A SELECTION ON A PHONE (components/TranscriptComments.tsx). The browser makes a touch selection and
// decides what a tap or a scroll does to it; the Comment button only has to keep out of the way.
//
// Safari is what it got in the way of, and no headless browser here is Safari (the iPhone readings are in
// the layer's own comment). What these pin is the cause, which any engine shows: a finger's press must not
// take the button away, since Safari drops a tap whose press changed the page, and the button must not
// wait for an end event, since an iPhone's handle sends none.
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
      return { x: box.x, y: box.y, right: box.right, bottom: box.bottom }
    }, length)
    /** One pointer event on the passage, as the page hears it. */
    const pointer = (type: string, pointerType: string) => page.evaluate((type, pointerType) => {
      document.querySelector("[data-commentable]")!.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType, button: 0, clientX: 40, clientY: 700 }))
    }, type, pointerType)
    const frames = () => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 60)))))
    const comment = () => page.$("[data-comment-button]").then(Boolean)
    const selected = () => page.evaluate(() => String(getSelection()))
    const commentShows = () => page.waitForSelector("[data-comment-button]", { visible: true })
    const commentGone = () => page.waitForFunction(() => !document.querySelector("[data-comment-button]"))
    const clear = async () => {
      await page.evaluate(() => getSelection()!.removeAllRanges())
      await commentGone()
    }

    // A press anywhere in the thread, while a passage is selected, draws nothing and removes nothing.
    await select(15)
    await commentShows()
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

    // A mouse's drag does hide it, until whichever end event comes.
    for (const end of ["pointerup", "pointercancel"]) {
      await clear()
      await select(15)
      await commentShows()
      await pointer("pointerdown", "mouse")
      await commentGone()
      await pointer(end, "mouse")
      await commentShows()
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

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

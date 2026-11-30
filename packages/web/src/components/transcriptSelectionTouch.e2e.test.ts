import assert from "node:assert/strict"
import test from "node:test"

// A SELECTION ON A PHONE (components/TranscriptComments.tsx): a touch away from a passage selected in the
// transcript clears it, a touch on the passage or a handle's reach of it keeps it, and a long press that
// ends in `pointercancel` (the browser's selection gesture taking the touch over) still shows Comment.
//
// The touches are dispatched as pointer events rather than tapped, so what clears the selection is the
// layer's own handler and not the browser's default for a tap, which differs between engines.
//
// An isolated adhoc-stack seeded by scripts/seed-done-thread.mjs. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port>        (prints the board url and the sandbox HOME)
//   nub scripts/seed-done-thread.mjs --home=<HOME> --port=<port>
//   FRIZZ_SELECTION_TOUCH_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub --test <this file>
const url = process.env.FRIZZ_SELECTION_TOUCH_E2E_URL

test("a touch away from a transcript selection clears it, and a long press still offers Comment", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", error => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(`${url}?thread=done-thread`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-commentable]", { visible: true })

    // A word range in the first agent message, the way a long press leaves it, then the press ending.
    const select = (end: "pointerup" | "pointercancel") => page.evaluate((end) => {
      const message = document.querySelector("[data-commentable]")!
      const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode())) if (node.textContent!.trim().length > 20) break
      const range = document.createRange()
      range.setStart(node!, 0)
      range.setEnd(node!, 15)
      const box = range.getBoundingClientRect()
      message.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", clientX: box.x + 4, clientY: box.y + 4 }))
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(range)
      document.dispatchEvent(new PointerEvent(end, { bubbles: true, pointerType: "touch" }))
      return { x: box.x, y: box.y, right: box.right, bottom: box.bottom }
    }, end)
    const touch = (selector: string, x: number, y: number) => page.evaluate((selector, x, y) => {
      document.querySelector(selector)!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", clientX: x, clientY: y }))
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", clientX: x, clientY: y }))
    }, selector, x, y)
    const selected = () => page.evaluate(() => String(getSelection()))

    // A long press ends in pointercancel: Comment shows all the same.
    const box = await select("pointercancel")
    await page.waitForSelector("[data-comment-button]", { visible: true })

    // A touch on the passage, or just past its end where a handle hangs, keeps it.
    await touch("[data-commentable]", box.x + 6, box.y + 6)
    assert.notEqual(await selected(), "", "a touch on the passage keeps it")
    await touch("[data-commentable]", box.right + 20, box.bottom + 10)
    assert.notEqual(await selected(), "", "a touch within a handle's reach keeps it")

    // A finger that lands away from the passage and then pans the transcript ends in pointercancel: the
    // browser took the touch for a scroll, and the selection stays, as a phone keeps it while scrolling.
    const header = await page.$eval("[data-mobile-thread-header]", (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
    await page.evaluate((x, y) => {
      document.querySelector("[data-mobile-thread-header]")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", clientX: x, clientY: y }))
      document.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerType: "touch", clientX: x, clientY: y }))
    }, header.x, header.y)
    assert.notEqual(await selected(), "", "a touch that becomes a scroll keeps it")

    // A tap on the header, far from the passage, clears it, and Comment goes with it.
    await touch("[data-mobile-thread-header]", header.x, header.y)
    assert.equal(await selected(), "", "a touch away from the passage clears it")
    await page.waitForFunction(() => !document.querySelector("[data-comment-button]"))

    // A mouse is not a finger: a desktop click keeps the browser's own rules.
    await select("pointerup")
    await page.evaluate((x, y) => {
      document.querySelector("[data-mobile-thread-header]")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", clientX: x, clientY: y }))
    }, header.x, header.y)
    assert.notEqual(await selected(), "", "a mouse press is left to the browser")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

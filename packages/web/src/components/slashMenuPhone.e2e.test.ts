import assert from "node:assert/strict"
import test from "node:test"

// FRIZZ_SLASH_MENU_PHONE_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_SLASH_MENU_PHONE_E2E_URL

type Move = { prevented: boolean; cancelable: boolean }

// THE `/` MENU SCROLLS ON A PHONE, and a long description leaves the rest of the list in view. The phone's
// new-thread page is a modal dialog whose scroll lock cancelled every touchmove on the menu, which is
// portaled outside it (ui/AnchoredLayer), so a list of a hundred skills showed its first few and no more.
// And a description written for the model, at the 1024-character cap, filled the whole menu with its
// highlighted row. Trusted touch events (Input.dispatchTouchEvent), as a finger sends them.
test("on the phone's new-thread page the / menu scrolls, and a long description keeps the list in view", {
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
      const w = window as unknown as { moves: Move[] }
      w.moves = []
      // On window, in the bubble phase: after react-remove-scroll's document listeners.
      window.addEventListener("touchmove", (e) => w.moves.push({ prevented: e.defaultPrevented, cancelable: e.cancelable }), { passive: true })
    })
    await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone&skills`, { waitUntil: "networkidle0" })
    const prompt = "[data-phone-new-thread] textarea"
    await page.waitForSelector(prompt)
    await page.waitForFunction(() => {
      const dialog = document.querySelector("[data-sheet-phase]:has([data-phone-new-thread])")
      return dialog?.getAttribute("data-sheet-phase") === "open" && dialog.getAnimations().length === 0
    })
    await page.focus(prompt)
    await page.keyboard.type("/")
    await page.waitForSelector("[data-slash-menu] [data-full-description]")

    const menu = await page.$eval("[data-slash-menu]", (el) => {
      const r = el.getBoundingClientRect()
      const rows = [...el.querySelectorAll("button")].filter((row) => {
        const b = row.getBoundingClientRect()
        return b.top >= r.top && b.bottom <= r.bottom
      })
      return { x: r.left + r.width / 2, bottom: r.bottom, wholeRowsInView: rows.length }
    })
    assert.ok(menu.wholeRowsInView >= 3, `the long description leaves other rows in view: ${menu.wholeRowsInView} whole rows`)

    const drag = async (x: number, y: number) => {
      await page.evaluate(() => { (window as unknown as { moves: Move[] }).moves = [] })
      await page.touchscreen.touchStart(x, y)
      for (let step = 1; step <= 6; step++) await page.touchscreen.touchMove(x, y - (60 * step) / 6)
      await page.touchscreen.touchEnd()
      await new Promise((resolve) => setTimeout(resolve, 500))
      return page.evaluate(() => (window as unknown as { moves: Move[] }).moves)
    }

    const description = await page.$eval("[data-full-description]", (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.left + 40, y: r.top + r.height / 2, overflows: el.scrollHeight > el.clientHeight }
    })
    assert.ok(description.overflows, "the 1024-character description is cut to a few lines")
    const onDescription = await drag(description.x, description.y)
    assert.ok(onDescription.every((m) => !m.prevented), `no touchmove on the description is cancelled: ${JSON.stringify(onDescription)}`)
    assert.ok(await page.$eval("[data-full-description]", (el) => el.scrollTop) > 0, "the description scrolls to its rest")

    const onList = await drag(menu.x, menu.bottom - 20)
    assert.ok(onList.every((m) => !m.prevented), `no touchmove on the list is cancelled: ${JSON.stringify(onList)}`)
    assert.ok(await page.$eval("[data-slash-menu]", (el) => el.scrollTop) > 0, "the list scrolls")

    // The menu's lock must not take the prompt's own scroll: a long draft, `/` at its top, the menu up,
    // and a drag on the prompt below the menu (review on colinhacks/frizz#251).
    await page.$eval(prompt, (el) => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
      set.call(el, `/\n${Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n")}`)
      el.dispatchEvent(new Event("input", { bubbles: true }))
      const box = el as HTMLTextAreaElement
      box.setSelectionRange(0, 0)
      box.scrollTop = 0
    })
    // A real key moves the caret onto the token, as a person would; React reads the caret on its keyup.
    await page.keyboard.press("ArrowRight")
    await page.waitForSelector("[data-slash-menu]")
    const below = await page.$eval(prompt, (el) => {
      const box = el.getBoundingClientRect()
      const menuBottom = document.querySelector("[data-slash-menu]")!.getBoundingClientRect().bottom
      return { x: box.left + box.width / 2, y: Math.min(box.bottom - 40, menuBottom + 120), scrolls: el.scrollHeight > el.clientHeight + 200 }
    })
    assert.ok(below.scrolls, "the draft is long enough to scroll")
    const onPrompt = await drag(below.x, below.y)
    assert.ok(onPrompt.every((m) => !m.prevented), `no touchmove on the prompt is cancelled: ${JSON.stringify(onPrompt)}`)
    assert.ok(await page.$eval(prompt, (el) => el.scrollTop) > 0, "the prompt scrolls with the menu up")
    assert.ok(await page.$("[data-slash-menu]"), "and the menu is still up")
    assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
  } finally {
    await browser.close()
  }
})

// The description's cap must not hide it from a keyboard (review on colinhacks/frizz#251): Page Down reads
// on inside it, without completing the skill or leaving the box, and Page Up comes back.
test("Page Down and Page Up read the highlighted description past its cap, from the prompt", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  try {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone&skills`, { waitUntil: "networkidle0" })
    const prompt = "[data-phone-new-thread] textarea"
    await page.waitForSelector(prompt)
    await page.focus(prompt)
    await page.keyboard.type("/anthropic")
    await page.waitForSelector("[data-slash-menu] [data-expanded] [data-full-description]")
    const top = () => page.$eval("[data-full-description]", (el) => el.scrollTop)
    await page.keyboard.press("PageDown")
    await page.waitForFunction(() => document.querySelector("[data-full-description]")!.scrollTop > 0)
    const down = await top()
    assert.equal(await page.$eval(prompt, (el) => (el as HTMLTextAreaElement).value), "/anthropic", "nothing was completed")
    assert.equal(await page.evaluate((sel) => document.activeElement === document.querySelector(sel), prompt), true, "the box kept focus")
    await page.keyboard.press("PageUp")
    await page.waitForFunction((was) => document.querySelector("[data-full-description]")!.scrollTop < was, {}, down)
  } finally {
    await browser.close()
  }
})

// A match found by its description reads in full on a phone too, where a tap picks a row at once: the
// preview does not wait for a selection a finger cannot make (review on colinhacks/frizz#251).
test("a description-only match shows its preview on a phone before a tap picks it", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  try {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone&skills`, { waitUntil: "networkidle0" })
    const prompt = "[data-phone-new-thread] textarea"
    await page.waitForSelector(prompt)
    await page.focus(prompt)
    // "effort" is in `/code-review`'s description and in no name.
    await page.keyboard.type("/effort")
    await page.waitForSelector("[data-slash-menu]")
    const row = await page.$eval("[data-slash-menu] button", (el) => ({
      name: el.querySelector("[data-skill-name]")?.textContent,
      selected: el.hasAttribute("data-selected"),
      hint: el.querySelector("[data-argument-hint]")?.textContent ?? null,
      full: el.querySelector("[data-full-description]")?.textContent ?? null,
    }))
    assert.equal(row.name, "/code-review")
    assert.equal(row.selected, false, "found by its description, so not selected")
    assert.match(row.hint ?? "", /^\[low\|medium/, "its argument hint shows")
    assert.match(row.full ?? "", /effort level given first$/, "and its whole description")
    await page.tap("[data-slash-menu] button")
    await page.waitForFunction((sel) => (document.querySelector(sel) as HTMLTextAreaElement).value === "/code-review ", {}, prompt)
  } finally {
    await browser.close()
  }
})

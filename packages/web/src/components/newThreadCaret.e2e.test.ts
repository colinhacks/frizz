import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

// FRIZZ_NEW_THREAD_CARET_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_NEW_THREAD_CARET_E2E_URL

// THE NEW THREAD BOX REOPENS WITH ITS CARET WHERE IT WAS LEFT (lib/composerSelection.ts). It kept its draft
// across a close and came back with the caret on the first character and the text scrolled to the top: a
// new textarea's first focus puts the caret at 0 (reported on an iPhone, 2026-12-01). On the phone's page
// and the desktop's dialog, which are one composer: a selection in the middle of a long prompt comes back
// as it was, with its line on screen; a draft with no kept selection (after a reload) comes back with the
// caret at the end and the last line showing. And a box that was not focused on mount takes the kept
// caret on a focus from the keyboard, while a click puts it where it lands.

const LINES = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of the task`)
const PROMPT = LINES.join("\n")
const box = "textarea[data-surface='newComposer']"

type Caret = { start: number; end: number; focused: boolean; visible: boolean; detail: string }

async function caret(page: Page, sel = box): Promise<Caret> {
  return page.$eval(sel, (node) => {
    const el = node as HTMLTextAreaElement
    const style = getComputedStyle(el)
    const lineHeight = parseFloat(style.lineHeight)
    // The fixture's lines never wrap, so the caret's line is the count of newlines before it.
    const index = el.selectionDirection === "backward" ? el.selectionStart : el.selectionEnd
    const line = el.value.slice(0, index).split("\n").length - 1
    const rect = el.getBoundingClientRect()
    const top = rect.top + el.clientTop + parseFloat(style.paddingTop) + line * lineHeight - el.scrollTop
    const bottom = top + lineHeight
    const views: Array<[string, number, number]> = [["textarea", rect.top + el.clientTop, rect.top + el.clientTop + el.clientHeight], ["window", 0, window.innerHeight]]
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      const overflow = getComputedStyle(n).overflowY
      if ((overflow === "auto" || overflow === "scroll") && n.scrollHeight > n.clientHeight) {
        const r = n.getBoundingClientRect()
        views.push([n.tagName, r.top + n.clientTop, r.top + n.clientTop + n.clientHeight])
      }
    }
    const visible = views.every(([, from, to]) => top >= from - 0.5 && bottom <= to + 0.5)
    return {
      start: el.selectionStart,
      end: el.selectionEnd,
      focused: document.activeElement === el,
      visible,
      detail: JSON.stringify({ line, top, bottom, scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, views }),
    }
  })
}

async function fill(page: Page, text: string, sel = box): Promise<void> {
  await page.$eval(sel, (el, text) => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
    set.call(el, text)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  }, text)
  await page.waitForFunction((sel) => { const el = document.querySelector(sel)!; return el.scrollHeight > el.clientHeight + 200 }, {}, sel)
}

const frames = (page: Page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

for (const surface of [
  { name: "the phone's page", viewport: { width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true } },
  { name: "the desktop's dialog", viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
]) {
  test(`${surface.name} reopens a kept draft with the caret where it was left, else at the end, and its line in view`, {
    skip: !baseUrl,
    timeout: 90_000,
  }, async () => {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    const browser = await launchHeadless()
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    const phone = surface.viewport.width < 600
    const close = async () => {
      if (phone) await page.click("[data-phone-new-thread-close]")
      else await page.keyboard.press("Escape")
      await page.waitForFunction((sel) => !document.querySelector(sel), {}, box)
    }
    // The box is focused on open, though not always on mount: a page that slides up focuses its prompt
    // once it has arrived (lib/sheetMotion.tsx), so this waits for the focus rather than for the box.
    const reopen = async () => {
      await page.click("[data-fixture-open-new-thread]")
      await page.waitForSelector(box)
      await page.waitForFunction((sel) => document.activeElement === document.querySelector(sel), { timeout: 5_000 }, box)
        .catch(() => assert.fail("the box is focused on open"))
      await frames(page)
    }

    try {
      await page.setViewport(surface.viewport)
      await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone`, { waitUntil: "networkidle0" })
      await page.waitForSelector(box)
      await page.waitForFunction((sel) => document.activeElement === document.querySelector(sel), { timeout: 5_000 }, box)
        .catch(() => assert.fail("the box is focused on open"))
      if (phone) assert.ok(await page.$("[data-phone-new-thread]"), "the phone's page is what opened")
      await fill(page, PROMPT)

      // A selection in the middle of the prompt, two lines long, made from the end backward.
      const start = PROMPT.indexOf("line 20 of")
      const end = PROMPT.indexOf("line 22 of") + 4
      await page.$eval(box, (el, start, end) => { (el as HTMLTextAreaElement).focus(); (el as HTMLTextAreaElement).setSelectionRange(start, end, "backward") }, start, end)
      await close()
      await reopen()
      const kept = await caret(page)
      assert.equal(kept.focused, true, "the box is focused on open")
      assert.deepEqual([kept.start, kept.end], [start, end], `the selection comes back as it was left: ${kept.detail}`)
      assert.equal(await page.$eval(box, (el) => (el as HTMLTextAreaElement).selectionDirection), "backward", "with its direction")
      assert.ok(kept.visible, `its moving end's line is on screen: ${kept.detail}`)

      // A collapsed caret near the end: the box scrolls down to it, not up from it.
      const late = PROMPT.indexOf("line 55 of") + 3
      await page.$eval(box, (el, at) => (el as HTMLTextAreaElement).setSelectionRange(at, at), late)
      await close()
      await reopen()
      const lateCaret = await caret(page)
      assert.deepEqual([lateCaret.start, lateCaret.end], [late, late], `the caret comes back where it was: ${lateCaret.detail}`)
      assert.ok(lateCaret.visible, `on screen: ${lateCaret.detail}`)

      // No kept selection: a reload keeps the words (localStorage) and not the caret, which goes to the end.
      await page.reload({ waitUntil: "networkidle0" })
      await page.waitForSelector(box)
      await page.waitForFunction((sel) => document.activeElement === document.querySelector(sel), { timeout: 5_000 }, box)
        .catch(() => assert.fail("the box is focused on open after a reload"))
      await frames(page)
      const reloaded = await caret(page)
      assert.equal(await page.$eval(box, (el) => (el as HTMLTextAreaElement).value), PROMPT, "the draft survived the reload")
      assert.deepEqual([reloaded.start, reloaded.end], [PROMPT.length, PROMPT.length], `the caret is at the end: ${reloaded.detail}`)
      assert.ok(reloaded.visible, `the last line is on screen: ${reloaded.detail}`)
      assert.ok(await page.$eval(box, (el) => el.scrollTop > 0), "the box scrolled down to it")

      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}

// The sidebar's box is the same draft and is not focused on mount: the kept caret waits for a focus that
// is not a press on the text (Tab here), and a click on the text puts the caret where the click lands.
test("an unfocused New thread box takes the kept caret on a keyboard focus, and a click's caret over it", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  try {
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 })
    await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html`, { waitUntil: "networkidle0" })
    await page.waitForSelector(box)
    await page.focus(box)
    await fill(page, PROMPT)
    await page.reload({ waitUntil: "networkidle0" })
    await page.waitForSelector(box)
    assert.equal((await caret(page)).focused, false, "the box mounts unfocused")
    await page.$eval(box, (el) => (el as HTMLTextAreaElement).focus({ preventScroll: true }))
    await frames(page)
    const focused = await caret(page)
    assert.deepEqual([focused.start, focused.end], [PROMPT.length, PROMPT.length], `a focus from script puts the caret at the end: ${focused.detail}`)
    assert.ok(focused.visible, `with the last line on screen: ${focused.detail}`)

    // Reloaded again, then clicked on its first line: the click's caret, not the end.
    await page.reload({ waitUntil: "networkidle0" })
    await page.waitForSelector(box)
    const point = await page.$eval(box, (el) => {
      const r = el.getBoundingClientRect()
      const s = getComputedStyle(el)
      return { x: r.left + parseFloat(s.paddingLeft) + 2, y: r.top + parseFloat(s.paddingTop) + parseFloat(s.lineHeight) / 2 - el.scrollTop }
    })
    await page.$eval(box, (el) => { el.scrollTop = 0 })
    await page.mouse.click(point.x, point.y)
    await frames(page)
    const clicked = await caret(page)
    assert.ok(clicked.focused, "the click focused the box")
    assert.ok(clicked.start <= 1 && clicked.end === clicked.start, `the caret is where the click landed, on the first line: ${clicked.detail}`)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// THE SIDEBAR'S BOX IS THE SAME DRAFT, AND STAYS MOUNTED. Two ways it could hand back the wrong caret:
// it read its target when it mounted, so a selection the dialog kept over it afterwards was lost; and on a
// key change (the page pointed at another project) its cleanup ran with the next draft already in the
// box, and kept that draft's caret under the old key, or dropped the old key's when the next was empty.
const sidebarBox = `[data-fixture-sidebar] ${box}`
const dialogBox = `[role="dialog"] ${box}`

async function sidebarPage(): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 })
  await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone&sidebar`, { waitUntil: "networkidle0" })
  await page.waitForSelector(sidebarBox)
  return { page, errors, close: () => browser.close() }
}

/** Focus the box from script, as a keyboard's Tab or the app does: not a press on its text. */
async function focusFromScript(page: Page, sel: string): Promise<void> {
  await page.$eval(sel, (el) => (el as HTMLTextAreaElement).focus({ preventScroll: true }))
  await frames(page)
}

test("the sidebar's box takes the selection the dialog kept over it, not the one it mounted with", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { page, errors, close } = await sidebarPage()
  try {
    // A draft on load, and the sidebar's box never focused: it owes its first focus a restore.
    await fill(page, PROMPT, sidebarBox)
    await page.reload({ waitUntil: "networkidle0" })
    await page.waitForSelector(sidebarBox)
    assert.equal((await caret(page, sidebarBox)).focused, false, "the sidebar's box mounts unfocused")

    // The dialog opens over it on the same draft, and the human leaves a selection in the middle.
    await page.click("[data-fixture-open-new-thread]")
    await page.waitForFunction((sel) => document.activeElement === document.querySelector(sel), { timeout: 5_000 }, dialogBox)
    const start = PROMPT.indexOf("line 20 of")
    const end = PROMPT.indexOf("line 21 of") + 4
    await page.$eval(dialogBox, (el, start, end) => (el as HTMLTextAreaElement).setSelectionRange(start, end), start, end)
    await page.keyboard.press("Escape")
    await page.waitForFunction((sel) => !document.querySelector(sel), {}, dialogBox)

    await focusFromScript(page, sidebarBox)
    const taken = await caret(page, sidebarBox)
    assert.deepEqual([taken.start, taken.end], [start, end], `the sidebar's box takes the dialog's selection: ${taken.detail}`)
    assert.ok(taken.visible, `with its line on screen: ${taken.detail}`)
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("pointing the page at another project keeps the first project's caret for when it comes back", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { page, errors, close } = await sidebarPage()
  try {
    await page.focus(sidebarBox)
    await fill(page, PROMPT, sidebarBox)
    const at = PROMPT.indexOf("line 30 of") + 2
    await page.$eval(sidebarBox, (el, at) => (el as HTMLTextAreaElement).setSelectionRange(at, at), at)

    // To the other project, whose draft is empty, then back. The box stays mounted throughout.
    await page.click("[data-fixture-switch-project]")
    await page.waitForFunction((sel) => (document.querySelector(sel) as HTMLTextAreaElement).value === "", {}, sidebarBox)
    // Something typed there, so the next project's draft is not empty either way round.
    await fill(page, "another project's task\n".repeat(40), sidebarBox)
    await page.click("[data-fixture-switch-project]")
    await page.waitForFunction((sel, text) => (document.querySelector(sel) as HTMLTextAreaElement).value === text, {}, sidebarBox, PROMPT)

    await focusFromScript(page, sidebarBox)
    const back = await caret(page, sidebarBox)
    assert.deepEqual([back.start, back.end], [at, at], `the first project's caret comes back with its draft: ${back.detail}`)
    assert.ok(back.visible, `with its line on screen: ${back.detail}`)
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

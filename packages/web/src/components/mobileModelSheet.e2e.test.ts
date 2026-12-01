import assert from "node:assert/strict"
import test, { after } from "node:test"
import type { Browser, Page } from "puppeteer"

// THE PHONE'S MODEL SHEET, RESTRUCTURED (2026-12-01): provider tabs, one provider's list at a time with
// a search and section headers once it is long, an effort footer pinned outside the scroll area, and a
// strip of recent picks. Driven on the model fixture at phone sizes, with `?opencode=large` standing in
// for the 80-model OpenCode list that made the old single scroll 4,293px tall.
//
// Skipped unless a Vite URL serving the fixtures is provided (same pattern as the other *.e2e.test.ts
// here): `nub run test:e2e` sets it, or start `vite` in packages/web and set
// FRIZZ_MOBILE_MODEL_SHEET_E2E_URL to its origin.
const baseUrl = process.env.FRIZZ_MOBILE_MODEL_SHEET_E2E_URL

let sharedBrowser: Browser | undefined
after(async () => {
  if (!sharedBrowser) return
  const b = sharedBrowser
  sharedBrowser = undefined
  await b.close()
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function openPage(query: string, size: { width: number; height: number } = { width: 390, height: 844 }) {
  if (!sharedBrowser) {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    sharedBrowser = await launchHeadless({ protocolTimeout: 30_000 })
  }
  // A fresh context per page, so one test's recent picks (localStorage) never reach another's.
  const context = await sharedBrowser.createBrowserContext()
  const page = await context.newPage()
  await page.setViewport({ ...size, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  const errors: string[] = []
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
  page.on("pageerror", (e) => errors.push(String(e)))
  try {
    await page.goto(`${baseUrl}/model-edition-fixture.html?${query}`, { waitUntil: "networkidle0" })
  } catch (error) {
    await context.close()
    throw error
  }
  return { page, errors, close: () => context.close() }
}

async function openSheet(page: Page) {
  await page.waitForSelector("[data-phone-profile-chip]")
  await page.tap("[data-phone-profile-chip]")
  await page.waitForSelector("[data-mobile-model-sheet]")
  // The 200ms slide-up, so every box below is at its resting place.
  await sleep(300)
}

const profile = (page: Page) => page.$eval("[data-fixture-profile]", (el) => JSON.parse(el.getAttribute("data-fixture-profile")!))

const LARGE = "view=dispatch&codex=full&antigravity=ultra&opencode=large"

test("tabs switch the list between providers, and the sheet opens on the current value's", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage(LARGE)
  try {
    await openSheet(page)
    const tabs = await page.$$eval("[data-mobile-model-tab]", (els) => els.map((el) => [el.getAttribute("data-mobile-model-tab"), el.getAttribute("data-state")]))
    assert.deepEqual(tabs, [["claude", "active"], ["codex", "inactive"], ["antigravity", "inactive"], ["opencode", "inactive"]])
    const rowsOf = () => page.$$eval("[data-mobile-model-row]", (els) => els.map((el) => el.getAttribute("data-mobile-model-row")))
    assert.deepEqual(await rowsOf(), ["fable", "opus", "sonnet", "haiku"])

    await page.tap("[data-mobile-model-tab='codex']")
    await page.waitForSelector("[data-mobile-model-panel='codex']")
    assert.deepEqual(await rowsOf(), ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-luna"])
    // "Other models" still folds the older versions on the phone.
    await page.tap("[data-mobile-model-more='codex']")
    assert.ok((await rowsOf()).includes("gpt-6-astra"))

    // Switching tabs checks nothing: the footer still names the checked model, on its own tab.
    assert.match(await page.$eval("[data-mobile-effort-model]", (el) => el.textContent ?? ""), /Claude Code · Opus 5\.5/)
    // Checking a Codex model moves the footer to it, and still writes nothing until the sheet closes.
    await page.tap("[data-mobile-model-row='gpt-6-luna']")
    assert.match(await page.$eval("[data-mobile-effort-model]", (el) => el.textContent ?? ""), /Codex · GPT-6 Luna/)
    assert.deepEqual(await profile(page), { provider: "claude", model: "opus", effort: "high" })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("the effort footer sits outside the list, on screen without scrolling, and an effort commits and closes", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage(`${LARGE}&selected=opencode`)
  try {
    await openSheet(page)
    // Opened on OpenCode, whose list is long once it loads.
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row]").length > 50)
    const layout = await page.evaluate(() => {
      const footer = document.querySelector("[data-mobile-model-footer]")!
      const list = document.querySelector<HTMLElement>("[data-mobile-model-list]")!
      return {
        footerInList: list.contains(footer),
        footerBottom: footer.getBoundingClientRect().bottom,
        listScrolls: list.scrollHeight > list.clientHeight + 1,
        viewport: innerHeight,
      }
    })
    assert.equal(layout.footerInList, false)
    assert.ok(layout.listScrolls, "the long list scrolls in its own area")
    assert.ok(layout.footerBottom <= layout.viewport, `footer bottom ${layout.footerBottom} within ${layout.viewport}`)
    // The checked row was brought into view (it sits ~70 rows down).
    const checkedVisible = await page.evaluate(() => {
      const list = document.querySelector("[data-mobile-model-list]")!.getBoundingClientRect()
      const row = document.querySelector("[data-mobile-model-row][aria-checked='true']")!.getBoundingClientRect()
      return row.top >= list.top && row.bottom <= list.bottom
    })
    assert.ok(checkedVisible, "the checked row is scrolled into view")
    // Two providers list "GPT-6 Luna", so the footer says whose; "Step 5" is listed once (the configured
    // model's alias carries the same name, and is not a second row), so it says nothing more.
    const footerModel = () => page.$eval("[data-mobile-effort-model]", (el) => el.textContent)
    assert.equal(await footerModel(), "OpenCode · GPT-6 Luna (opencode-go)")
    await page.evaluate(() => document.querySelector("[data-mobile-model-row='opencode:opencode-go/step-5']")!.scrollIntoView({ block: "center" }))
    await page.tap("[data-mobile-model-row='opencode:opencode-go/step-5']")
    assert.equal(await footerModel(), "OpenCode · Step 5")
    await page.evaluate(() => document.querySelector("[data-mobile-model-row='opencode:opencode-go/gpt-6-luna']")!.scrollIntoView({ block: "center" }))
    await page.tap("[data-mobile-model-row='opencode:opencode-go/gpt-6-luna']")
    await page.tap("[data-mobile-effort='medium']")
    await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
    assert.deepEqual(await profile(page), { provider: "opencode", model: "opencode:opencode-go/gpt-6-luna", effort: "medium" })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a long provider list loads on its tab, gets a search field and section headers, and the search filters", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage(LARGE)
  try {
    await openSheet(page)
    // Nothing asked of OpenCode until its tab shows.
    await page.tap("[data-mobile-model-tab='opencode']")
    await page.waitForSelector("[data-mobile-model-panel='opencode']")
    // The Experimental chip heads the panel, never a model's row.
    const chip = await page.$eval("[data-mobile-model-panel='opencode'] [data-experimental-chip]", (el) => el.closest("[data-mobile-model-row]") === null)
    assert.equal(chip, true)
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row]").length === 80)
    const sections = await page.$$eval("[data-mobile-model-section]", (els) => els.map((el) => [el.textContent, getComputedStyle(el).position]))
    assert.deepEqual(sections, [["opencode", "sticky"], ["opencode-go", "sticky"]])
    const search = await page.$eval("[data-mobile-model-search]", (el) => {
      const input = el as HTMLInputElement
      return { font: getComputedStyle(input).fontSize, caps: input.getAttribute("autocapitalize"), correct: input.getAttribute("autocorrect"), placeholder: input.placeholder }
    })
    // 16px, or iOS zooms the page into the field.
    assert.deepEqual(search, { font: "16px", caps: "off", correct: "off", placeholder: "Search 80 models" })

    await page.tap("[data-mobile-model-search]")
    await page.keyboard.type("luna")
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row]").length < 80)
    const found = await page.$$eval("[data-mobile-model-section]", (headers) => headers.map((header) => ({
      section: header.textContent,
      rows: [...header.parentElement!.querySelectorAll("[data-mobile-model-row]")].map((row) => row.textContent),
    })))
    // The two "GPT-6 Luna" rows read identically; the headers say which provider each belongs to.
    assert.deepEqual(found, [
      { section: "opencode", rows: ["GPT-6 Luna"] },
      { section: "opencode-go", rows: ["GPT-5.6 Luna", "GPT-6 Luna"] },
    ])
    // A section name filters too.
    await page.$eval("[data-mobile-model-search]", (el) => { (el as HTMLInputElement).select() })
    await page.keyboard.type("opencode-go step")
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row]").length === 1)
    assert.equal(await page.$eval("[data-mobile-model-row]", (el) => el.getAttribute("data-mobile-model-row")), "opencode:opencode-go/step-5")
    await page.$eval("[data-mobile-model-search]", (el) => { (el as HTMLInputElement).select() })
    await page.keyboard.type("zzz")
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row]").length === 0)
    assert.match(await page.$eval("[data-mobile-model-list]", (el) => el.textContent ?? ""), /No models match/)
    // Return puts the keyboard away (the field's form blurs it) and leaves the sheet and the query as they are.
    await page.keyboard.press("Enter")
    await page.waitForFunction(() => !document.activeElement?.matches("[data-mobile-model-search]"))
    assert.equal(await page.$eval("[data-mobile-model-search]", (el) => (el as HTMLInputElement).value), "zzz")
    assert.ok(await page.$("[data-mobile-model-sheet]"))
    // Claude Code's short list has no search field.
    await page.tap("[data-mobile-model-tab='claude']")
    await page.waitForSelector("[data-mobile-model-panel='claude']")
    assert.equal(await page.$("[data-mobile-model-search]"), null)
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("each tab opens its own list at the top, however far down the last tab was left", { skip: !baseUrl, timeout: 60_000 }, async () => {
  // A phone held sideways: the sheet is short enough that Antigravity's list scrolls as well as OpenCode's.
  const { page, errors, close } = await openPage(LARGE, { width: 390, height: 400 })
  try {
    await openSheet(page)
    const scrollTop = () => page.$eval("[data-mobile-model-list]", (el) => el.scrollTop)
    await page.tap("[data-mobile-model-tab='opencode']")
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row]").length === 80)
    await page.$eval("[data-mobile-model-list]", (el) => { el.scrollTop = 1500 })
    assert.ok((await scrollTop()) > 1000)
    // One panel shows each tab in turn; without a key per tab its scroller was reused, and Antigravity
    // opened at the foot of its list, as far down as OpenCode had been left.
    await page.tap("[data-mobile-model-tab='antigravity']")
    await page.waitForSelector("[data-mobile-model-panel='antigravity']")
    assert.ok(await page.$eval("[data-mobile-model-list]", (el) => el.scrollHeight > el.clientHeight + 40))
    assert.equal(await scrollTop(), 0)
    await page.tap("[data-mobile-model-tab='opencode']")
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row]").length === 80)
    assert.equal(await scrollTop(), 0)
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("going back to the checked model's tab brings its row into view again", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage(`${LARGE}&selected=opencode`, { width: 390, height: 600 })
  try {
    await openSheet(page)
    const checkedVisible = () => page.evaluate(() => {
      const list = document.querySelector("[data-mobile-model-list]")!.getBoundingClientRect()
      const row = document.querySelector("[data-mobile-model-row][aria-checked='true']")?.getBoundingClientRect()
      return !!row && row.top >= list.top && row.bottom <= list.bottom
    })
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row]").length === 80)
    assert.ok(await checkedVisible(), "revealed on open")
    // Each tab's list mounts afresh at the top, so the reveal has to run again on every showing.
    await page.tap("[data-mobile-model-tab='codex']")
    await page.waitForSelector("[data-mobile-model-panel='codex']")
    await page.tap("[data-mobile-model-tab='opencode']")
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row]").length === 80)
    assert.ok(await checkedVisible(), "revealed again on return")
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a committed pick shows as a recent chip next time, and tapping it commits and closes", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage(LARGE)
  try {
    await openSheet(page)
    // Nothing picked through this sheet yet in this browser: no strip.
    assert.equal(await page.$("[data-mobile-model-recent]"), null)
    await page.tap("[data-mobile-model-tab='codex']")
    await page.tap("[data-mobile-model-row='gpt-6-luna']")
    await page.tap("[data-mobile-effort='medium']")
    await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
    assert.deepEqual(await profile(page), { provider: "codex", model: "gpt-6-luna", effort: "medium" })

    await openSheet(page)
    // The current value is not offered; the value it replaced is, as the way back.
    const chips = await page.$$eval("[data-mobile-model-recent-pick]", (els) => els.map((el) => el.textContent))
    assert.deepEqual(chips, ["Opus 5.5 · high"])
    await page.tap("[data-mobile-model-recent-pick]")
    await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
    assert.deepEqual(await profile(page), { provider: "claude", model: "opus", effort: "high" })

    await openSheet(page)
    assert.deepEqual(await page.$$eval("[data-mobile-model-recent-pick]", (els) => els.map((el) => el.textContent)), ["GPT-6 Luna · medium"])
    // A close that changes nothing records nothing.
    await page.keyboard.press("Escape")
    await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
    await openSheet(page)
    assert.deepEqual(await page.$$eval("[data-mobile-model-recent-pick]", (els) => els.map((el) => el.textContent)), ["GPT-6 Luna · medium"])
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

// OpenCode's list loads only when asked (it starts OpenCode's service to answer), so on a sheet that opens
// on Claude Code an OpenCode pick is unknown until its group is asked. The sheet asks the groups its
// stored picks need, holds each such chip as pending in its place, and fills it in once the list arrives.
test("a recent pick from a lazily listed provider shows on another provider's sheet, and commits", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage(LARGE)
  try {
    await openSheet(page)
    await page.tap("[data-mobile-model-tab='opencode']")
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row]").length === 80)
    await page.evaluate(() => document.querySelector("[data-mobile-model-row='opencode:opencode-go/gpt-6-luna']")!.scrollIntoView({ block: "center" }))
    await page.tap("[data-mobile-model-row='opencode:opencode-go/gpt-6-luna']")
    await page.tap("[data-mobile-effort='medium']")
    await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
    // Back to Claude Code, through the strip's way back.
    await openSheet(page)
    await page.tap("[data-mobile-model-recent-pick]")
    await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
    assert.deepEqual(await profile(page), { provider: "claude", model: "opus", effort: "high" })

    // A fresh page: nothing has asked OpenCode for its list.
    await page.reload({ waitUntil: "networkidle0" })
    await page.waitForSelector("[data-phone-profile-chip]")
    await page.tap("[data-phone-profile-chip]")
    await page.waitForSelector("[data-mobile-model-sheet]")
    const key = JSON.stringify(["opencode", "opencode:opencode-go/gpt-6-luna", "medium"])
    const chip = `[data-mobile-model-recent-pick='${key}']`
    // The strip is drawn at once, with the chip pending in its place, so nothing below it moves when the
    // list arrives.
    const tabTop = () => page.evaluate(() =>
      document.querySelector("[data-mobile-model-tab]")!.getBoundingClientRect().top - document.querySelector("[data-mobile-model-sheet]")!.getBoundingClientRect().top)
    assert.ok(await page.$(chip), "the OpenCode chip is drawn while its list loads")
    const before = await tabTop()
    await page.waitForSelector(`${chip}:not([data-pending])`)
    assert.equal(await tabTop(), before)
    // Two of OpenCode's providers list "GPT-6 Luna", so the chip says whose.
    assert.equal(await page.$eval(chip, (el) => el.textContent), "OpenCode GPT-6 Luna (opencode-go) · medium")
    // The chip is capped, and its name is longer than the cap: the NAME truncates, never the effort. The
    // effort's own text ends inside the chip's content box, so " · medium" reads whole.
    const effortInk = await page.$eval(chip, (el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode()) && !node.textContent!.includes("medium"));
      const range = document.createRange()
      range.selectNodeContents(node!)
      const box = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      const contentRight = box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth)
      return { text: range.toString(), right: range.getBoundingClientRect().right, contentRight }
    })
    assert.match(effortInk.text, /· medium$/)
    assert.ok(effortInk.right <= effortInk.contentRight + 0.5, `the effort ends at ${effortInk.right}, inside ${effortInk.contentRight}`)
    await sleep(100)
    await page.tap(chip)
    await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
    assert.deepEqual(await profile(page), { provider: "opencode", model: "opencode:opencode-go/gpt-6-luna", effort: "medium" })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

for (const size of [{ width: 375, height: 667 }, { width: 390, height: 844 }]) {
  test(`no chip is clipped at ${size.width}px: tabs, effort and recent`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const { page, errors, close } = await openPage(LARGE, size)
    try {
      // Seed one recent so the strip is drawn too.
      await openSheet(page)
      await page.tap("[data-mobile-model-tab='codex']")
      await page.tap("[data-mobile-model-row='gpt-6-luna']")
      await page.tap("[data-mobile-effort='high']")
      await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
      await openSheet(page)
      // Claude Code's six levels are the widest set a grid provider offers.
      await page.tap("[data-mobile-model-tab='claude']")
      await page.tap("[data-mobile-model-row='opus']")
      const clipped = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-mobile-effort], [data-mobile-model-tab], [data-mobile-model-recent-pick]")]
        .map((el) => {
          const box = el.getBoundingClientRect()
          const text = el.querySelector("span") ?? el
          return { el: el.textContent, offscreen: box.left < 0 || box.right > innerWidth + 0.5, truncated: text.scrollWidth > text.clientWidth + 0.5 }
        })
        .filter((chip) => chip.offscreen || chip.truncated))
      assert.deepEqual(clipped, [])
      assert.deepEqual(await page.$$eval("[data-mobile-effort]", (els) => els.map((el) => el.textContent)), ["Low", "Medium", "High", "X-high", "Max", "Ultracode"])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
}

// A headless browser has no software keyboard, so this one stands in for it the way the phones report it
// (lib/keyboardInset.ts): the visual viewport loses its bottom 300px and the layout viewport does not.
// It pins the sheet's reaction, not the phones' own behavior.
test("with the keyboard up, the search field and the matches stay in the visible band", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage(`${LARGE}&selected=opencode`, { width: 375, height: 667 })
  try {
    await openSheet(page)
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row]").length === 80)
    await page.evaluate(() => {
      const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: innerHeight - 300, width: innerWidth, scale: 1 })
      Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport })
    })
    await page.tap("[data-mobile-model-search]")
    await page.keyboard.type("gpt")
    await page.waitForFunction(() => !document.querySelector("[data-mobile-model-footer]"))
    const band = await page.evaluate(() => {
      const visibleBottom = innerHeight - 300
      const sheet = document.querySelector("[data-mobile-model-sheet]")!.getBoundingClientRect()
      const search = document.querySelector("[data-mobile-model-search]")!.getBoundingClientRect()
      const list = document.querySelector<HTMLElement>("[data-mobile-model-list]")!
      const firstRow = list.querySelector("[data-mobile-model-row]")!.getBoundingClientRect()
      return {
        sheetTopVisible: sheet.top >= 0,
        searchAbove: search.bottom <= visibleBottom,
        listEndsAtKeyboard: Math.abs(list.getBoundingClientRect().bottom - visibleBottom) <= 1,
        firstRowAbove: firstRow.bottom <= visibleBottom,
        listAtTop: list.scrollTop === 0,
      }
    })
    assert.deepEqual(band, { sheetTopVisible: true, searchAbove: true, listEndsAtKeyboard: true, firstRowAbove: true, listAtTop: true })
    // A tap on a match while the field still has focus checks that row on the FIRST tap: the field keeps
    // focus through the press, so the sheet does not reflow under the finger before the click lands.
    const match = await page.$eval("[data-mobile-model-list] [data-mobile-model-row][aria-checked='false']", (el) => ({
      model: el.getAttribute("data-mobile-model-row")!,
      label: el.textContent!,
    }))
    await page.tap(`[data-mobile-model-row='${match.model}']`)
    assert.equal(await page.$eval(`[data-mobile-model-row='${match.model}']`, (el) => el.getAttribute("aria-checked")), "true")
    // Then the keyboard goes away and the sheet folds back, so the effort can be picked for it.
    await page.waitForSelector("[data-mobile-model-footer]")
    assert.equal(await page.evaluate(() => document.activeElement?.matches("[data-mobile-model-search]") ?? false), false)
    assert.ok(
      (await page.$eval("[data-mobile-effort-model]", (el) => el.textContent ?? "")).startsWith(`OpenCode · ${match.label}`),
      "the footer names the tapped match",
    )
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a running thread's picker, with one provider, draws no tabs and keeps the upgrade note above the effort", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage("view=thread&state=available", { width: 375, height: 667 })
  try {
    await openSheet(page)
    assert.equal(await page.$("[data-mobile-model-tab]"), null)
    const order = await page.evaluate(() => {
      const upgrade = document.querySelector("[data-mobile-model-upgrade]")!.getBoundingClientRect()
      const effort = document.querySelector("[data-mobile-effort]")!.getBoundingClientRect()
      return upgrade.bottom <= effort.top
    })
    assert.ok(order)
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

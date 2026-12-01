import assert from "node:assert/strict"
import test, { after } from "node:test"
import type { Browser, Page } from "puppeteer"

// THE PHONE'S MODEL SHEET WITH A LONG LIST (colinhacks/frizz#131): a dropdown group (OpenCode, an ACP
// agent) is one row until it is opened, as on the desktop, its rows sit under sticky provider headings, and
// the effort chips are a footer pinned outside the scroll area. Driven on the model fixture at phone sizes,
// with `?opencode=large` standing in for the 80-model OpenCode list that made the sheet 4,692px tall.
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
const rowsOf = (page: Page, prefix: string) =>
  page.$$eval("[data-mobile-model-row]", (els, prefix) => els.map((el) => el.getAttribute("data-mobile-model-row")!).filter((model) => model.startsWith(prefix)), prefix)
const tapRow = async (page: Page, model: string) => {
  await page.$eval(`[data-mobile-model-row='${model}']`, (el) => el.scrollIntoView({ block: "center" }))
  await page.tap(`[data-mobile-model-row='${model}']`)
}

const LARGE = "view=dispatch&codex=full&antigravity=ultra&opencode=large&acp=2"

test("a dropdown group is one row until it is opened, and opening it lists its models under provider headings", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage(LARGE)
  try {
    await openSheet(page)
    // OpenCode and both ACP agents are folded: one trigger each, none of their models listed.
    const triggers = await page.$$eval("[data-mobile-model-dropdown]", (els) => els.map((el) => [el.getAttribute("data-mobile-model-dropdown"), el.getAttribute("aria-expanded")]))
    assert.deepEqual(triggers, [["opencode", "false"], ["acp:cursor", "false"], ["acp:gemini", "false"]])
    assert.deepEqual(await rowsOf(page, "opencode:"), [])
    // The grid groups keep their rows, as before.
    assert.deepEqual(await rowsOf(page, "gpt-6"), ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-luna"])

    // Opening OpenCode asks for its list, which the fixture answers 400ms later.
    await page.$eval("[data-mobile-model-dropdown='opencode']", (el) => el.scrollIntoView({ block: "center" }))
    await page.tap("[data-mobile-model-dropdown='opencode']")
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row^='opencode:']").length === 80)
    // It is the last group but one, so its rows opened below the fold: the list scrolls them up to the finger.
    await page.waitForFunction(() => {
      const list = document.querySelector("[data-mobile-model-list]")!.getBoundingClientRect()
      const trigger = document.querySelector("[data-mobile-model-dropdown='opencode']")!.getBoundingClientRect()
      return Math.abs(trigger.top - list.top) <= 1
    }, { timeout: 3_000 })
    const sections = await page.$$eval("[data-mobile-model-section]", (els) => els.map((el) => [el.getAttribute("data-mobile-model-section"), getComputedStyle(el).position]))
    assert.deepEqual(sections, [["opencode", "sticky"], ["opencode-go", "sticky"]])
    // Both providers list GPT-6 Luna; each row sits under its own provider's heading.
    const luna = await page.$$eval("[data-mobile-model-row$='/gpt-6-luna']", (els) => els.map((el) => el.closest("[role='group']")?.getAttribute("aria-label")))
    assert.deepEqual(luna, ["opencode", "opencode-go"])

    // A model is checked inside the list, and the effort footer follows it.
    await tapRow(page, "opencode:opencode-go/step-5")
    assert.ok(await page.$("[data-mobile-effort='']"), "an OpenCode model offers its own default level")
    // Folding it again keeps the pick, and the trigger names it.
    await page.tap("[data-mobile-model-dropdown='opencode']")
    assert.deepEqual(await rowsOf(page, "opencode:"), [])
    await page.tap("[data-mobile-effort='']")
    await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
    assert.deepEqual(await profile(page), { provider: "opencode", model: "opencode:opencode-go/step-5", effort: "" })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

for (const size of [{ width: 375, height: 667 }, { width: 390, height: 844 }]) {
  test(`at ${size.width}px the effort footer sits outside the list and on screen, and the checked row is in view`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    // The sheet opens on OpenCode's current model, so its group opens and its list loads under the finger.
    const { page, errors, close } = await openPage(`${LARGE}&selected=opencode`, size)
    try {
      await openSheet(page)
      assert.equal(await page.$eval("[data-mobile-model-dropdown='opencode']", (el) => el.getAttribute("aria-expanded")), "true")
      await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row^='opencode:']").length === 80)
      // Let the reveal run once the list has arrived.
      await sleep(100)
      const layout = await page.evaluate(() => {
        const footer = document.querySelector("[data-mobile-model-footer]")!
        const list = document.querySelector<HTMLElement>("[data-mobile-model-list]")!
        const listBox = list.getBoundingClientRect()
        const row = document.querySelector("[data-mobile-model-row][aria-checked='true']")!
        const rowBox = row.getBoundingClientRect()
        return {
          footerInList: list.contains(footer),
          footerOnScreen: footer.getBoundingClientRect().bottom <= innerHeight,
          listScrolls: list.scrollHeight > list.clientHeight + 1,
          checked: row.getAttribute("data-mobile-model-row"),
          checkedInView: rowBox.top >= listBox.top && rowBox.bottom <= listBox.bottom,
        }
      })
      assert.deepEqual(layout, { footerInList: false, footerOnScreen: true, listScrolls: true, checked: "opencode:opencode-go/gpt-6-luna", checkedInView: true })
      // An effort commits the checked pair and closes, with the list still scrolled wherever it is.
      await page.tap("[data-mobile-effort='medium']")
      await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
      assert.deepEqual(await profile(page), { provider: "opencode", model: "opencode:opencode-go/gpt-6-luna", effort: "medium" })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  test(`at ${size.width}px every effort chip is whole`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const { page, errors, close } = await openPage(LARGE, size)
    try {
      await openSheet(page)
      // Claude Code's six levels are the widest set a grid provider offers.
      const clipped = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-mobile-effort]")]
        .map((el) => {
          const box = el.getBoundingClientRect()
          const text = el.querySelector("span") ?? el
          return { el: el.getAttribute("data-mobile-effort"), offscreen: box.left < 0 || box.right > innerWidth + 0.5, truncated: text.scrollWidth > text.clientWidth + 0.5 }
        })
        .filter((chip) => chip.offscreen || chip.truncated))
      assert.deepEqual(clipped, [])
      assert.deepEqual(await page.$$eval("[data-mobile-effort]", (els) => els.map((el) => el.getAttribute("data-mobile-effort"))), ["low", "medium", "high", "xhigh", "max", "ultracode"])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
}

test("a running thread's picker keeps its upgrade note in the footer, under the effort", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage("view=thread&state=available", { width: 375, height: 667 })
  try {
    await openSheet(page)
    const order = await page.evaluate(() => {
      const footer = document.querySelector("[data-mobile-model-footer]")!
      const upgrade = document.querySelector("[data-mobile-model-upgrade]")!
      const effort = document.querySelector("[data-mobile-effort]")!.getBoundingClientRect()
      return { inFooter: footer.contains(upgrade), below: upgrade.getBoundingClientRect().top >= effort.bottom }
    })
    assert.deepEqual(order, { inFooter: true, below: true })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

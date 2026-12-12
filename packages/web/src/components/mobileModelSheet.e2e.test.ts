import assert from "node:assert/strict"
import test, { after } from "node:test"
import type { Browser, Page } from "puppeteer"

// THE PHONE'S MODEL SHEET WITH A LONG LIST (colinhacks/frizz#131): a dropdown group (OpenCode, an ACP
// agent) is one row until it is opened, as on the desktop, and its rows sit under sticky provider headings.
// The effort is a list of levels under the checked row (2026-12-02), and the sheet commits on Done, the scrim or
// Escape. Driven on the model fixture at phone sizes,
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

/** Taps one of the checked model's effort levels, as a finger would. */
async function tapEffort(page: Page, effort: string) {
  // A row just checked opens its levels over 240ms; a finger lands on one once they have.
  const level = `[data-mobile-effort-levels] [data-mobile-effort='${effort}']`
  await page.waitForFunction((level) => {
    const button = document.querySelector(level)
    const shell = button?.closest<HTMLElement>(".grid")
    return Boolean(button && shell && getComputedStyle(shell).opacity === "1" && button.getBoundingClientRect().height >= 30)
  }, {}, level)
  await page.$eval(level, (el) => el.scrollIntoView({ block: "nearest" }))
  await page.tap(level)
}
const levelsModel = (page: Page) => page.$eval("[data-mobile-effort-levels]", (el) => el.getAttribute("data-mobile-effort-levels"))
const checkedLevels = (page: Page) =>
  page.$$eval("[data-mobile-effort-levels] [role='radio'][aria-checked='true']", (els) => els.map((el) => el.getAttribute("data-mobile-effort")))
const done = async (page: Page) => {
  await page.tap("[data-mobile-model-done]")
  await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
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
    assert.deepEqual(await rowsOf(page, "gpt-6"), ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"])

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

    // A model is checked inside the list, and its levels open under it.
    await tapRow(page, "opencode:opencode-go/step-5")
    assert.equal(await levelsModel(page), "opencode:opencode-go/step-5")
    // The level carries over from Opus. The model's own default is no level checked, not a row of its own,
    // and tapping the checked level returns to it.
    assert.equal(await page.$("[data-mobile-effort-levels] [data-mobile-effort='']"), null)
    assert.deepEqual(await checkedLevels(page), ["high"])
    await tapEffort(page, "high")
    assert.deepEqual(await checkedLevels(page), [])
    // Folding it again keeps the pick, and the trigger names it.
    await page.tap("[data-mobile-model-dropdown='opencode']")
    assert.deepEqual(await rowsOf(page, "opencode:"), [])
    await done(page)
    assert.deepEqual(await profile(page), { provider: "opencode", model: "opencode:opencode-go/step-5", effort: "" })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

for (const size of [{ width: 375, height: 667 }, { width: 390, height: 844 }]) {
  test(`at ${size.width}px the checked row and its levels are in view, whole, and Done commits what was picked`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    // The sheet opens on OpenCode's current model, so its group opens and its list loads under the finger.
    const { page, errors, close } = await openPage(`${LARGE}&selected=opencode`, size)
    try {
      await openSheet(page)
      assert.equal(await page.$eval("[data-mobile-model-dropdown='opencode']", (el) => el.getAttribute("aria-expanded")), "true")
      await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row^='opencode:']").length === 80)
      // Let the reveal run once the list has arrived.
      await sleep(100)
      const layout = await page.evaluate(() => {
        const list = document.querySelector<HTMLElement>("[data-mobile-model-list]")!
        const listBox = list.getBoundingClientRect()
        const row = document.querySelector("[data-mobile-model-row][aria-checked='true']")!
        const item = row.closest("[data-mobile-model-item]")!.getBoundingClientRect()
        const levels = [...document.querySelectorAll("[data-mobile-effort-levels] [role='radio']")].map((el) => el.getBoundingClientRect())
        return {
          listScrolls: list.scrollHeight > list.clientHeight + 1,
          checked: row.getAttribute("data-mobile-model-row"),
          levels: document.querySelector("[data-mobile-effort-levels]")!.getAttribute("data-mobile-effort-levels"),
          checkedInView: item.top >= listBox.top && item.bottom <= listBox.bottom,
          levelsInside: levels.length > 1 && levels.every((box) => box.left >= 0 && box.right <= innerWidth),
        }
      })
      assert.deepEqual(layout, { listScrolls: true, checked: "opencode:opencode-go/gpt-6-luna", levels: "opencode:opencode-go/gpt-6-luna", checkedInView: true, levelsInside: true })
      assert.deepEqual(await checkedLevels(page), ["high"])
      // Picking a level writes nothing; Done writes the pair once.
      await tapEffort(page, "medium")
      assert.deepEqual(await checkedLevels(page), ["medium"])
      assert.deepEqual(await profile(page), { provider: "opencode", model: "opencode:opencode-go/gpt-6-luna", effort: "high" })
      await done(page)
      assert.deepEqual(await profile(page), { provider: "opencode", model: "opencode:opencode-go/gpt-6-luna", effort: "medium" })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
}

test("one list of levels, under the checked model: checking another moves it there, and the one it left closes", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage(LARGE)
  try {
    await openSheet(page)
    assert.equal(await levelsModel(page), "opus")
    assert.deepEqual(await checkedLevels(page), ["high"])
    await tapRow(page, "sonnet")
    // Mid-move: the row it left still draws its levels, inert and shutting; only the checked one answers.
    const during = await page.evaluate(() => ({
      panels: document.querySelectorAll("[data-mobile-model-item] .grid").length,
      live: [...document.querySelectorAll("[data-mobile-effort-levels]")].map((el) => el.getAttribute("data-mobile-effort-levels")),
      inert: Boolean(document.querySelector("[data-mobile-model-item='opus'] [inert]")),
    }))
    assert.deepEqual(during, { panels: 2, live: ["sonnet"], inert: true })
    await sleep(400)
    assert.equal(await page.$$eval("[data-mobile-model-item] .grid", (els) => els.length), 1)
    assert.equal(await levelsModel(page), "sonnet")
    // A model with no effort axis (an ACP agent) draws no levels at all.
    await page.$eval("[data-mobile-model-dropdown='acp:cursor']", (el) => el.scrollIntoView({ block: "center" }))
    await page.tap("[data-mobile-model-dropdown='acp:cursor']")
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row^='acp:cursor']").length > 0, { timeout: 3_000 })
    const acpRow = await page.$eval("[data-mobile-model-row^='acp:cursor']", (el) => el.getAttribute("data-mobile-model-row")!)
    await tapRow(page, acpRow)
    await sleep(400)
    assert.equal(await page.$("[data-mobile-effort-levels]"), null)
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("an effort that is none of the model's levels checks no level, and its first level can still be picked", { skip: !baseUrl, timeout: 60_000 }, async () => {
  // An Antigravity model agy names no current level for, saved on "" (its own default): no level may read
  // as checked, and Low must be one tap away.
  const { page, errors, close } = await openPage("view=dispatch&antigravity=ultra&selected=unset-effort")
  try {
    await openSheet(page)
    await page.waitForSelector("[data-mobile-effort-levels='antigravity:gemini-4-hydrogen']")
    assert.deepEqual(await checkedLevels(page), [])
    await tapEffort(page, "low")
    assert.deepEqual(await checkedLevels(page), ["low"])
    await done(page)
    assert.equal((await profile(page)).effort, "low")
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a tap on the checked chip of a model saved on its own default writes nothing", { skip: !baseUrl, timeout: 60_000 }, async () => {
  // Antigravity's Neon lists no "" level and names High its default, so a saved "" checks High. Tapping it
  // changes nothing on screen and must hand nothing off.
  const { page, errors, close } = await openPage("view=dispatch&antigravity=ultra&selected=default-effort")
  try {
    await openSheet(page)
    await page.waitForSelector("[data-mobile-effort-levels='antigravity:gemini-4-neon']")
    assert.deepEqual(await checkedLevels(page), ["high"])
    await tapEffort(page, "high")
    assert.deepEqual(await checkedLevels(page), ["high"])
    await done(page)
    assert.deepEqual(await profile(page), { provider: "antigravity", model: "antigravity:gemini-4-neon", effort: "" })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a level picked with a tap commits on Escape, as on Done", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage(LARGE)
  try {
    await openSheet(page)
    await tapEffort(page, "ultracode")
    assert.deepEqual(await checkedLevels(page), ["ultracode"])
    await page.keyboard.press("Escape")
    await page.waitForSelector("[data-mobile-model-sheet]", { hidden: true })
    assert.deepEqual(await profile(page), { provider: "claude", model: "opus", effort: "ultracode" })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a running thread's picker keeps its upgrade note in a footer under the list, on screen", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage("view=thread&state=available", { width: 375, height: 667 })
  try {
    await openSheet(page)
    const order = await page.evaluate(() => {
      const footer = document.querySelector("[data-mobile-model-footer]")!
      const list = document.querySelector("[data-mobile-model-list]")!
      const upgrade = document.querySelector("[data-mobile-model-upgrade]")!
      return { inFooter: footer.contains(upgrade), inList: list.contains(footer), onScreen: upgrade.getBoundingClientRect().bottom <= innerHeight }
    })
    assert.deepEqual(order, { inFooter: true, inList: false, onScreen: true })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

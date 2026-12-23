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
    return button?.closest("[data-fold]")?.getAttribute("data-fold") === "static"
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
      panels: document.querySelectorAll("[data-mobile-model-item] [data-fold]").length,
      live: [...document.querySelectorAll("[data-mobile-effort-levels]")].map((el) => el.getAttribute("data-mobile-effort-levels")),
      inert: Boolean(document.querySelector("[data-mobile-model-item='opus'] [inert]")),
    }))
    assert.deepEqual(during, { panels: 2, live: ["sonnet"], inert: true })
    await sleep(400)
    assert.equal(await page.$$eval("[data-mobile-model-item] [data-fold]", (els) => els.length), 1)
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

// The levels move from one row to the next in ui/Fold, and the sheet slides to its new height (useSheetSlide), so
// the whole move is laid out once. Each frame of it: no row or sheet edge starts away from where it stood, goes
// the wrong way or past its place, and nothing but the bodies' own reveal is left to the main thread. On a list
// taller than the sheet, on one the sheet is as tall as, and at a list's end, where losing the levels scrolls it back.
for (const view of [
  { name: "a long list", query: LARGE, from: "opus", to: "sonnet" },
  { name: "a long list, upward", query: LARGE, from: "sonnet", to: "opus" },
  { name: "the end of a list, to a model with no levels", query: "view=dispatch&codex=full&acp=2", from: "last", to: "acp" },
  // A screen tall enough to show the whole list, so the sheet is as tall as it and changes with it.
  { name: "a sheet that shrinks with its list", query: "view=dispatch&codex=full&acp=2", from: "last", to: "acp", height: 1800 },
  { name: "a sheet that grows with its list", query: "view=dispatch&codex=full&acp=2", from: "acp", to: "sonnet", height: 1800 },
]) {
  test(`the levels move without a row jumping: ${view.name}`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const { page, errors, close } = await openPage(view.query, { width: 390, height: view.height ?? 844 })
    try {
      await openSheet(page)
      const pickAt = async (model: string) => {
        await page.$eval(`[data-mobile-model-row='${model}']`, (el) => (el as HTMLElement).click())
        await sleep(600)
      }
      const rows = await rowsOf(page, "")
      let [from, to] = [view.from, view.to]
      if (to === "acp" || from === "acp") {
        await page.$eval("[data-mobile-model-dropdown='acp:cursor']", (el) => (el as HTMLElement).click())
        await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-row^='acp:cursor']").length > 0, { timeout: 3_000 })
        await sleep(600)
        const acp = (await rowsOf(page, "acp:cursor"))[0]
        if (from === "acp") from = acp
        else [from, to] = [rows.filter((row) => !row.startsWith("acp")).at(-1)!, acp]
      }
      await pickAt(from)
      await page.$eval("[data-mobile-model-list]", (el, end) => { if (end) el.scrollTop = el.scrollHeight }, view.to === "acp")
      const { frames, animated } = await page.evaluate((to) => new Promise<{ frames: Record<string, number>[]; animated: string[] }>((resolve) => {
        const sheet = document.querySelector("[data-mobile-model-sheet]")!
        const read = () => Object.fromEntries([["sheet", sheet.getBoundingClientRect().top], ...[...document.querySelectorAll("[data-mobile-model-row]")].map((el) => [el.getAttribute("data-mobile-model-row")!, el.getBoundingClientRect().top] as const)
          .filter(([, top]) => top > 0 && top < innerHeight)])
        const frames = [read()]
        const animated = new Set<string>()
        document.querySelector<HTMLElement>(`[data-mobile-model-row='${to}']`)!.click()
        const started = performance.now()
        const tick = () => {
          frames.push(read())
          for (const a of sheet.getAnimations({ subtree: true })) {
            if (a instanceof CSSTransition) animated.add(a.transitionProperty)
            else for (const k of (a.effect as KeyframeEffect).getKeyframes()) for (const key of Object.keys(k)) if (!["offset", "computedOffset", "easing", "composite"].includes(key)) animated.add(key)
          }
          // Short of the scroll that brings the new levels up, which starts once they are open.
          if (performance.now() - started < 225) requestAnimationFrame(tick)
          else resolve({ frames, animated: [...animated].sort() })
        }
        requestAnimationFrame(tick)
      }), to)
      assert.deepEqual(animated.filter((property) => !["background-color", "clipPath", "opacity", "translate"].includes(property)), [])
      assert.ok(frames.length > 6, `${frames.length} frames`)
      let moved = 0
      for (const key of Object.keys(frames[0])) {
        const tops = frames.map((frame) => frame[key]).filter((top) => top !== undefined)
        const way = Math.sign(tops.at(-1)! - tops[0])
        if (Math.abs(tops.at(-1)! - tops[0]) > 4) moved++
        const back = Math.max(...tops.slice(1).map((top, i) => (way || 1) * (tops[i] - top)), ...(way ? [] : tops.map((top) => Math.abs(top - tops[0]))))
        assert.ok(back <= 1.5, `${key} went back ${back.toFixed(1)}px: ${tops.map(Math.round).join(" ")}`)
        const leap = Math.abs(tops[1] - tops[0])
        assert.ok(leap < Math.max(12, 0.6 * Math.abs(tops.at(-1)! - tops[0])), `${key} jumped ${leap.toFixed(1)}px on the first frame: ${tops.map(Math.round).join(" ")}`)
      }
      assert.ok(moved > 0, "something moved")
      if (view.height) assert.ok(Math.abs(frames.at(-1)!.sheet - frames[0].sheet) > 20, "the sheet changed height")
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
}

// Two lines of levels becoming one, or none: the sheet slides down to a shorter list, and until it is there the
// list must still reach as far as the rows sliding up into it, or the row just tapped is cut off.
for (const view of [
  { name: "under a list alone", query: "view=thread&state=current" },
  { name: "over the upgrade note", query: "view=thread&state=available" },
]) {
  test(`the tapped row is never cut off and the footer never moves: ${view.name}`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const { page, errors, close } = await openPage(view.query)
    try {
      await openSheet(page)
      const watch = (model: string) => page.evaluate((model) => new Promise<{ sheet: number; cut: number; foot: number | null }[]>((resolve) => {
        const row = document.querySelector<HTMLElement>(`[data-mobile-model-row='${model}']`)!
        const list = document.querySelector("[data-mobile-model-list]")!
        const read = () => {
          const [r, l] = [row.getBoundingClientRect(), list.getBoundingClientRect()]
          return {
            sheet: document.querySelector("[data-mobile-model-sheet]")!.getBoundingClientRect().top,
            cut: Math.max(l.top - r.top, r.bottom - l.bottom),
            foot: document.querySelector("[data-mobile-model-footer]")?.getBoundingClientRect().bottom ?? null,
          }
        }
        const out = [read()]
        row.click()
        const started = performance.now()
        const tick = () => {
          out.push(read())
          if (performance.now() - started < 600) requestAnimationFrame(tick)
          else resolve(out)
        }
        requestAnimationFrame(tick)
      }), model)
      // Six levels take two lines and five take one, at a width that depends on the machine's fonts.
      const linesAt = async (width: number) => {
        await page.setViewport({ width, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
        const heights: number[] = []
        for (const model of ["haiku", "opus"]) {
          await watch(model)
          heights.push(await page.$eval("[data-mobile-effort-levels]", (el) => (el as HTMLElement).offsetHeight))
        }
        return heights[1] - heights[0]
      }
      let width = 370
      while (await linesAt(width) < 20) assert.ok((width += 20) <= 470, "no width puts five levels on one line and six on two")
      for (const model of ["haiku", "opus"]) {
        const frames = await watch(model)
        assert.ok(Math.abs(frames.at(-1)!.sheet - frames[0].sheet) > 20, `${model}: the sheet changed height`)
        const cut = Math.max(...frames.map((frame) => frame.cut))
        assert.ok(cut <= 1, `${model} was cut off by ${cut.toFixed(1)}px: ${frames.map((frame) => Math.round(frame.cut)).join(" ")}`)
        const foot = frames.map((frame) => frame.foot).filter((bottom) => bottom !== null)
        assert.equal(foot.length > 0, view.query.endsWith("available"))
        if (foot.length) assert.ok(Math.max(...foot) - Math.min(...foot) <= 1.5, `the footer moved at ${model}: ${foot.map(Math.round).join(" ")}`)
      }
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
}

// The levels of the list's last row close with nothing under them, at the list's end, for a model that has none: the
// list is that much shorter, so it scrolls back. What the closing body still draws is no part of the list's length
// (styles.css `.fold[data-fold="leaving"]`), or it all came back at once when the body went, and the provider heading
// stuck over the rows does not travel with them (ui/Fold `data-fold-sticky`).
test("closing the last row's levels eases the list back under a heading that stays put", { skip: !baseUrl, timeout: 60_000 }, async () => {
  // No agent after OpenCode, so its last row is the list's.
  const { page, errors, close } = await openPage("view=dispatch&opencode=large")
  try {
    await openSheet(page)
    await page.$eval("[data-mobile-model-dropdown='opencode']", (el) => (el as HTMLElement).click())
    await page.waitForFunction(() => document.querySelectorAll("[data-mobile-model-section]").length > 0)
    const [last, plain] = await page.$$eval("[data-mobile-model-item*='/']", (items) => [
      items.at(-1)!, items.filter((item) => item.children.length === 1).at(-1)!,
    ].map((item) => item.getAttribute("data-mobile-model-item")!))
    await page.$eval(`[data-mobile-model-row='${last}']`, (el) => (el as HTMLElement).click())
    await sleep(600)
    await page.$eval("[data-mobile-model-list]", (el) => { el.scrollTop = el.scrollHeight })
    await sleep(100)
    const { rows, headings } = await page.evaluate((plain) => new Promise<{ rows: number[]; headings: number[] }>((resolve) => {
      const list = document.querySelector("[data-mobile-model-list]")!.getBoundingClientRect().top
      const row = document.querySelector<HTMLElement>(`[data-mobile-model-row='${plain}']`)!
      const heading = [...document.querySelectorAll("[data-mobile-model-section]")].find((el) => Math.abs(el.getBoundingClientRect().top - list) < 1)!
      const rows = [row.getBoundingClientRect().top]
      const headings = [heading.getBoundingClientRect().top]
      row.click()
      const started = performance.now()
      const tick = () => {
        rows.push(row.getBoundingClientRect().top)
        headings.push(heading.getBoundingClientRect().top)
        if (performance.now() - started < 450) requestAnimationFrame(tick)
        else resolve({ rows, headings })
      }
      requestAnimationFrame(tick)
    }), plain)
    const way = rows.at(-1)! - rows[0]
    const step = Math.max(...rows.slice(1).map((top, i) => Math.abs(top - rows[i])))
    assert.ok(way > 40, `the list scrolled back (${way}px)`)
    assert.ok(step < 0.6 * way, `it went ${step.toFixed(1)} of its ${way}px in one frame: ${rows.map(Math.round).join(" ")}`)
    assert.ok(headings.every((top) => Math.abs(top - headings[0]) < 1), `the heading stayed put: ${headings.map(Math.round).join(" ")}`)
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

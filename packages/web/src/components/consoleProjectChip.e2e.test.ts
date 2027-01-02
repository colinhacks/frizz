import assert from "node:assert/strict"
import test from "node:test"
import { DRAFT_STORAGE_KEY, draftKey } from "../lib/drafts.ts"

// THE CONSOLE'S PROJECT CHIP (ConsoleProjectChip.tsx): inline at the start of the prompt box's first line, the
// placeholder and the prompt following it on that line (maintainer 2026-11-15). It stood in the
// status row above the box from 2026-11-06 to 2026-11-15, which is now the house and the icons. Its menu is the
// breadcrumb's (ProjectMenu.tsx, 2026-12-08). A plain click on a row picks the project a prompt goes to; every
// row is a link to its project, so ⌘-click opens it in a new tab, and that must not move the pick: a pick nobody
// meant sends the next thread to the wrong project.
//
// Real server, two projects and the built-in Home (nothing is dispatched):
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<throwaway repo> --also-project=<another>
//   FRIZZ_CONSOLE_PROJECT_CHIP_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
const baseUrl = process.env.FRIZZ_CONSOLE_PROJECT_CHIP_E2E_URL

const CHIP = "[data-console-project-chip]"
const PICK_KEY = draftKey.dispatchProject()
const storedDraft = (storageKey: string, key: string) => JSON.parse(localStorage.getItem(storageKey) ?? "{}").entries?.[key]?.value

test("the chip stands inline at the start of the prompt box's text, and its menu picks a project or ⌘-click opens one in a new tab", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  // The Console lists the projects the server has opened, and a server opens one on its first read.
  const projects = (await createRpcClient(`${baseUrl}/`).query("projectsList")) as { id: string }[]
  await Promise.all(projects.map((project) => createRpcClient(`${baseUrl}/`, project.id).query("board")))
  // The row's house, which the first reading below expects at the row's head, stands there only while the
  // project rail is off, and the rail is on by default since 2026-11-30.
  const api = createRpcClient(`${baseUrl}/`)
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  await api.mutate("settingsSet", { ...settings, projectRail: false })
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(`${baseUrl}/console`, { waitUntil: "networkidle2" })
    await page.waitForSelector(`[data-composer-box] ${CHIP}`)

    // On the text's first line, centered on it, in the box's top-left corner at the model chip's inset and height:
    // the textarea indents its first line past the chip, so the placeholder starts beside it rather
    // than under it. The status row above keeps only the house at its left end, and the box stands as tall as a project's.
    const place = await page.evaluate((chip) => {
      const box = document.querySelector("[data-composer-box]")!
      const row = document.querySelector("[data-status-row]")!
      const text = box.querySelector("textarea")!
      const style = getComputedStyle(text)
      const t = text.getBoundingClientRect()
      const button = document.querySelector(chip)!
      const c = button.getBoundingClientRect()
      const lineTop = t.top + parseFloat(style.paddingTop)
      const lineMiddle = lineTop + parseFloat(style.lineHeight) / 2
      const textLeft = t.left + parseFloat(style.paddingLeft)
      const b = box.getBoundingClientRect()
      const model = box.querySelector("[data-prompt-control-group]")!.getBoundingClientRect()
      return {
        rowLeads: row.firstElementChild!.matches('a[aria-label="Projects"]') && row.firstElementChild!.getAttribute("href") === "/?home=projects",
        rowHasChip: row.querySelector(chip) !== null,
        inBox: box.contains(button),
        centeredOnFirstLine: Math.abs((c.top + c.bottom) / 2 - lineMiddle) < 1,
        onModelEdge: Math.abs(c.left - model.left) < 0.5,
        cornerInset: Math.abs(c.left - b.left - (c.top - b.top)) < 0.5 && Math.abs(c.top - b.top - (b.bottom - model.bottom)) < 0.5,
        modelHeight: Math.abs(c.height - model.height) < 0.5,
        indentClearsChip: Math.abs(textLeft + parseFloat(style.textIndent) - (Math.ceil(c.width) + 6 + c.left)) < 0.5,
        // The chevron by name: the chip's square is an svg too when the picked project is Home.
        chevrons: button.querySelectorAll("svg.lucide-chevron-down").length,
        height: box.getBoundingClientRect().height,
      }
    }, CHIP)
    assert.deepEqual(place, { rowLeads: true, rowHasChip: false, inBox: true, centeredOnFirstLine: true, onModelEdge: true, cornerInset: true, modelHeight: true, indentClearsChip: true, chevrons: 1, height: 129 })

    const shown = () => page.$eval(CHIP, (el) => el.getAttribute("data-console-project-chip")!)
    const start = await shown()
    const OPTION = "[data-project-menu] [data-project-menu-option]"
    const option = (slug: string) => `[data-project-menu-option="${slug}"]`
    const openMenu = async () => {
      await page.click(CHIP)
      await page.waitForSelector(OPTION)
    }
    const closed = () => page.waitForFunction((o) => !document.querySelector(o), { timeout: 5_000 }, OPTION)

    await openMenu()
    const slugs = await page.$$eval(OPTION, (rows) => rows.map((r) => r.getAttribute("data-project-menu-option")!))
    // Every open project, the built-in Home among them, which a fresh server registers.
    assert.equal(slugs.length, projects.length)
    const other = slugs.find((slug) => slug !== start)!
    // Each row is a link to its project, opened in place by nothing: a plain click picks.
    assert.deepEqual(await page.$eval(option(other), (a) => ({ tag: a.tagName, href: a.getAttribute("href"), target: a.getAttribute("target") })), {
      tag: "A",
      href: `/project/${other}`,
      target: null,
    })

    // The breadcrumb's menu (2026-12-08): the picked row checked and nothing else marked, no All projects row
    // and no new-tab column, the squares under the chip's, and the breadcrumb's width.
    const layout = await page.evaluate((chip, o) => {
      const rows = [...document.querySelectorAll(o)]
      const menu = rows[0].closest("[data-project-menu]")!
      const chipSquare = document.querySelector(chip)!.firstElementChild!.getBoundingClientRect()
      // A check is drawn on every row and shown on one: Home's square draws its glyph as an svg too.
      const checks = rows.filter((r) => [...r.querySelectorAll("svg.lucide-check")].some((svg) => getComputedStyle(svg).visibility === "visible"))
      return {
        checked: rows.filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.getAttribute("data-project-menu-option")),
        checks: checks.map((r) => r.getAttribute("data-project-menu-option")),
        allProjects: menu.querySelector("[data-project-menu-console]") !== null,
        newTabLinks: menu.querySelectorAll('a[target="_blank"]').length,
        squaresUnderChip: rows.every((r) => Math.abs(r.firstElementChild!.getBoundingClientRect().left - chipSquare.left) < 0.5),
        width: menu.getBoundingClientRect().width,
      }
    }, CHIP, OPTION)
    assert.deepEqual(layout, { checked: [start], checks: [start], allProjects: false, newTabLinks: 0, squaresUnderChip: true, width: 272 })

    // ⌘-click opens the other project in a new tab, closes the menu and leaves the pick alone.
    const before = new Set(browser.targets())
    await page.keyboard.down("Meta")
    await page.click(option(other))
    await page.keyboard.up("Meta")
    const target = await browser.waitForTarget((t) => t.type() === "page" && !before.has(t), { timeout: 10_000 })
    assert.equal(new URL(target.url()).pathname, `/project/${other}`)
    await (await target.page())!.close()
    // A tab behind the new one draws no frames, and puppeteer's click waits on one.
    await page.bringToFront()
    await closed()
    assert.equal(await shown(), start, "opening a project does not pick it")
    assert.notEqual(await page.evaluate(storedDraft, DRAFT_STORAGE_KEY, PICK_KEY), other)
    assert.equal(new URL(page.url()).pathname, "/console", "and the page stays where it was")

    // The arrow keys walk the rows, and Enter picks the one they reach.
    await openMenu()
    const focused = (selector: string) => page.waitForFunction((s) => document.activeElement?.matches(s), { timeout: 3_000 }, selector)
    await page.keyboard.press("ArrowDown")
    await focused(option(slugs[0]))
    await page.keyboard.press("ArrowDown")
    await focused(option(slugs[1]))
    const viaKeys = slugs[1]
    await page.keyboard.press("Enter")
    await page.waitForSelector(`${CHIP}[data-console-project-chip="${viaKeys}"]`)
    await closed()
    assert.equal(new URL(page.url()).pathname, "/console", "Enter picks; it goes nowhere")

    // The row picks: the chip follows, and the choice is remembered.
    const clicked = viaKeys === other ? start : other
    await openMenu()
    await page.click(option(clicked))
    await page.waitForSelector(`${CHIP}[data-console-project-chip="${clicked}"]`)
    await closed()
    assert.equal(await page.evaluate(storedDraft, DRAFT_STORAGE_KEY, PICK_KEY), clicked)
    assert.equal(new URL(page.url()).pathname, "/console")

    // The dialog's box carries the chip inline too, on the same pick.
    await page.evaluate(async () => {
      const store = "/src/store.ts"
      const { openNewThread } = await import(/* @vite-ignore */ store)
      openNewThread({ typing: true })
    })
    await page.waitForSelector(`[role="dialog"] ${CHIP}[data-console-project-chip="${clicked}"]`)
    assert.equal(await page.evaluate((chip) => {
      const text = document.querySelector('[role="dialog"] [data-composer-box] textarea')!
      const own = document.querySelector(`[role="dialog"] ${chip}`)!.getBoundingClientRect()
      const textLeft = text.getBoundingClientRect().left + parseFloat(getComputedStyle(text).paddingLeft)
      return textLeft + parseFloat(getComputedStyle(text).textIndent) > own.right && own.top < text.getBoundingClientRect().top + parseFloat(getComputedStyle(text).lineHeight) + 10
    }, CHIP), true)

    assert.deepEqual(errors, [])
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

// ON A PHONE THE PROJECT IS THE NEW-THREAD PAGE'S TITLE (ConsoleProjectChip.tsx PhoneProjectTitle), and the
// prompt keeps the caret through every press on the page: a press that took focus closed the iOS keyboard and
// reflowed the page under the menu it opened, which is what the tool row's project chip did until 2026-11-30.
// No headless browser has a software keyboard, so focus staying on the textarea is the reading that stands
// for it.
test("the phone's new-thread title opens a project list that never takes the prompt's focus", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const projects = (await createRpcClient(`${baseUrl}/`).query("projectsList")) as { id: string; slug: string }[]
  await Promise.all(projects.map((project) => createRpcClient(`${baseUrl}/`, project.id).query("board")))
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const tap = async (selector: string) => {
      const box = (await (await page.waitForSelector(selector))!.boundingBox())!
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    }
    const TITLE = "[data-phone-new-thread-title]"
    const LIST = "[data-phone-project-list]"
    const read = () => page.evaluate((title, list) => ({
      focus: document.activeElement?.tagName,
      title: document.querySelector(title)?.querySelector(".truncate")?.textContent,
      expanded: document.querySelector(title)?.getAttribute("aria-expanded"),
      list: document.querySelector(list) !== null,
    }), TITLE, LIST)
    const closed = () => page.waitForFunction((list) => !document.querySelector(list), { timeout: 5_000 }, LIST)

    await page.goto(`${baseUrl}/console`, { waitUntil: "networkidle2" })
    await tap("[data-mobile-new-thread]")
    await page.waitForSelector("[data-phone-new-thread] textarea")
    await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA", { timeout: 5_000 })
    // The tool row no longer carries a project chip, and the header has one line.
    assert.equal(await page.$("[data-phone-tool-row] [data-console-project-chip]"), null)
    assert.equal((await page.$eval(TITLE, (el) => el.tagName)), "BUTTON")
    // EVERY CONTROL ON THE PAGE, not only the title: each cancels the mousedown that would move focus to it, so
    // one added later cannot take the keyboard down either. Close is the exception, since it takes the page
    // down, keyboard and all. (The model chip keeps the caret on the press, then closes the keyboard itself
    // before its sheet slides up: MobileModelSheet.tsx.) A disabled button takes no focus but cancels nothing
    // either, so it is left out, and the check waits for the model chip to finish loading so it covers that too.
    const takingFocus = (selector: string) => page.$$eval(selector, (els) => els
      .filter((el) => el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })))
      .map((el) => el.getAttribute("aria-label") ?? el.textContent))
    await page.waitForSelector('[data-phone-tool-row] button[aria-label="Model and effort"]:not(:disabled)', { timeout: 15_000 })
    const CONTROLS = "[data-phone-new-thread] header button:not([data-phone-new-thread-close]):not(:disabled), [data-phone-tool-row] button:not(:disabled)"
    assert.ok((await page.$$(CONTROLS)).length >= 3)
    assert.deepEqual(await takingFocus(CONTROLS), [])

    // Open: the list's rows are 48px, the chosen one checked, and the prompt still has the caret.
    await tap(TITLE)
    await page.waitForSelector(LIST)
    assert.deepEqual(await takingFocus(`${LIST} button`), [])
    const rows = await page.$$eval(`${LIST} [role="radio"]`, (els) => els.map((el) => ({
      slug: el.getAttribute("data-console-project-option"),
      name: el.querySelector(".truncate")?.textContent,
      checked: el.getAttribute("aria-checked"),
      height: Math.round(el.getBoundingClientRect().height),
    })))
    assert.equal(rows.length, projects.length)
    assert.ok(rows.every((row) => row.height === 48), JSON.stringify(rows))
    assert.equal(rows.filter((row) => row.checked === "true").length, 1)
    assert.deepEqual(await read(), { focus: "TEXTAREA", title: rows.find((row) => row.checked === "true")!.name, expanded: "true", list: true })
    // iOS paints a focused field's caret above everything on the page, so the list hides it by color.
    const caret = () => page.$eval("[data-phone-new-thread] textarea", (el) => getComputedStyle(el).caretColor)
    assert.equal(await caret(), "rgba(0, 0, 0, 0)")

    // A pick names the project in the title, is remembered, and leaves the caret where it was.
    // The title shows the project's name, and the URL takes its slug: the two differ for a folder like "My App".
    const { slug: other, name: otherName } = rows.find((row) => row.checked !== "true")! as { slug: string; name: string }
    await tap(`${LIST} [data-console-project-option="${other}"]`)
    await closed()
    const picked = await read()
    assert.equal(picked.focus, "TEXTAREA")
    assert.equal(picked.title, otherName)
    assert.equal(await page.evaluate(storedDraft, DRAFT_STORAGE_KEY, PICK_KEY), other)
    assert.notEqual(await caret(), "rgba(0, 0, 0, 0)")

    // Escape, the scrim and a keystroke each put the list away, and none closes the page.
    for (const close of [
      () => page.keyboard.press("Escape"),
      () => tap("[data-phone-project-list-scrim]"),
      () => page.keyboard.type("x"),
    ]) {
      await tap(TITLE)
      await page.waitForSelector(LIST)
      await close()
      await closed()
      assert.equal((await read()).focus, "TEXTAREA")
      assert.ok(await page.$("[data-phone-new-thread]"))
    }

    // A project's own page: the title is that project, and there is nothing to open.
    await page.goto(`${baseUrl}/project/${other}`, { waitUntil: "networkidle2" })
    await tap("[data-mobile-new-thread]")
    await page.waitForSelector(TITLE)
    // The square beside it draws the project's initials, so the name is read from its own span.
    assert.deepEqual(await page.$eval(TITLE, (el) => ({ tag: el.tagName, name: el.querySelector(".truncate")?.textContent })), { tag: "DIV", name: otherName })

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

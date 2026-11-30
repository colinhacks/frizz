import assert from "node:assert/strict"
import test from "node:test"

// THE KEYBOARD, ON A REAL BOARD (lib/shortcuts.ts, App.tsx's KEYBOARD MODEL): ⌘K reaches every project, "?"
// opens the sheet of what works here, and ⌘1–⌘9 and ⌘, are Frizz's in an installed app window and the
// browser's in a tab.
//
// THE APP WINDOW IS STUBBED IN THE PAGE. CDP's `Emulation.setEmulatedMedia` takes `display-mode`, and in
// chrome-headless-shell it changes nothing: `(display-mode: standalone)` stays false and `browser` true
// (tried 2026-11-30). So the page's own `window.matchMedia` answers the standalone query true, installed
// before any script runs, which is the one thing lib/displayMode.ts reads.
//
// Point it at a board URL on an isolated adhoc stack with two or more projects and a thread in the queue:
//   nub scripts/adhoc-stack.mjs --port=47731 --project=<repo a> --also-project=<repo b> --also-project=<repo c> > stack.log 2>&1
//   nub scripts/seed-console-bands.mjs --home=<home> --project=<a id>=<a dir> --project=<b id>=<b dir> --done=3,2
//   FRIZZ_SHORTCUTS_E2E_URL=http://127.0.0.1:47731/project/<a> nub run test packages/web/src/components/keyboardShortcuts.e2e.test.ts
// The rail setting is put back as it was found.
const boardUrl = process.env.FRIZZ_SHORTCUTS_E2E_URL?.replace(/\/$/, "")

type PuppeteerModule = typeof import("puppeteer")
type Browser = Awaited<ReturnType<PuppeteerModule["launch"]>>
type Page = Awaited<ReturnType<Browser["newPage"]>>

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function open(browser: Browser, url: string, appWindow: boolean): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  if (appWindow) {
    await page.evaluateOnNewDocument(() => {
      const real = window.matchMedia.bind(window)
      window.matchMedia = (query: string) => {
        const list = real(query)
        if (!/display-mode:\s*standalone/.test(query)) return list
        return new Proxy(list, {
          get(target, prop) {
            if (prop === "matches") return true
            const value = Reflect.get(target, prop)
            return typeof value === "function" ? value.bind(target) : value
          },
        })
      }
    })
  }
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(url, { waitUntil: "networkidle2" })
  await page.waitForSelector("[data-status-row]", { timeout: 20_000 })
  await settle(800)
  // Nothing focused: the chords land on the page itself.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  return { page, errors }
}

type Key = Parameters<Page["keyboard"]["press"]>[0]

async function chord(page: Page, key: Key, modifier: Key = "Meta"): Promise<void> {
  await page.keyboard.down(modifier)
  await page.keyboard.press(key)
  await page.keyboard.up(modifier)
}

const path = (page: Page) => page.evaluate(() => location.pathname)
const settingsOpen = (page: Page) => page.evaluate(() => document.querySelector('[role="dialog"][aria-label="Settings"]') !== null)
const tooltip = (page: Page) => page.evaluate(() => document.querySelector("[data-radix-popper-content-wrapper]")?.textContent ?? null)

test("keyboard shortcuts: the palette's projects, the ? sheet, and ⌘1–9 / ⌘, only in an app window", { skip: !boardUrl, timeout: 240_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  await api.waitForHealth()
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const projects = (await api.query("projectsList")) as { slug: string; stale: boolean; builtin?: string }[]
  const order = [...projects.filter((p) => p.builtin), ...projects.filter((p) => !p.builtin)].map((p) => p.slug)
  const here = new URL(boardUrl!).pathname.split("/")[2]!
  const elsewhere = order.find((slug) => slug !== here && !slug.startsWith("home"))!
  assert.ok(order.length >= 3 && elsewhere, "the stack has projects to move between")
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  try {
    await api.mutate("settingsSet", { ...settings, projectRail: true })

    // IN A TAB.
    {
      const { page, errors } = await open(browser, boardUrl!, false)
      // ⌘K: a Projects group in rail order, the current one marked, no chord hints (they are the browser's).
      await chord(page, "k")
      await page.waitForSelector("[cmdk-input]")
      const rows = await page.evaluate(() => [...document.querySelectorAll("[data-palette-project]")].map((row) => ({
        slug: row.getAttribute("data-palette-project"),
        current: row.getAttribute("aria-current") === "page",
        hint: row.querySelector("[data-key-hint]")?.textContent ?? null,
      })))
      assert.deepEqual(rows.map((row) => row.slug), order.filter((slug) => !projects.find((p) => p.slug === slug)!.stale), "every live project, in rail order")
      assert.deepEqual(rows.filter((row) => row.current).map((row) => row.slug), [here], "the page's own project is marked")
      assert.ok(rows.every((row) => row.hint === null), "no ⌘N in a tab")
      const actions = await page.evaluate(() => [...document.querySelectorAll("[cmdk-item]")].map((item) => item.textContent))
      assert.ok(actions.includes("Settings") && actions.includes("Keyboard shortcuts?"), `the actions: ${JSON.stringify(actions)}`)
      // Type a project's name, Enter: there.
      await page.keyboard.type(elsewhere)
      await page.keyboard.press("Enter")
      await page.waitForFunction((slug) => location.pathname === `/project/${slug}`, { timeout: 10_000 }, elsewhere)
      await page.waitForSelector("[data-status-row]", { timeout: 20_000 })
      await settle(600)
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

      // ?: the sheet, without the app window's chords, saying why; Escape closes it.
      await page.keyboard.press("?")
      await page.waitForSelector("[data-shortcut-sheet]", { timeout: 5_000 })
      const sheet = await page.evaluate(() => ({
        ids: [...document.querySelectorAll("[data-shortcut]")].map((row) => row.getAttribute("data-shortcut")),
        note: document.querySelector("[data-shortcut-sheet-tab-note]") !== null,
      }))
      assert.ok(!sheet.ids.includes("settings") && !sheet.ids.includes("project"), "⌘, and ⌘1–9 are not listed in a tab")
      assert.ok(sheet.ids.includes("palette") && sheet.ids.includes("moveProject"), "the palette, and the rail's own keys while it shows")
      assert.equal(sheet.note, true, "the sheet says where ⌘1–9 and ⌘, went")
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => !document.querySelector("[data-shortcut-sheet]"), { timeout: 5_000 })
      // A ? typed into the prompt box is a character.
      await page.click("textarea")
      await page.keyboard.type("?")
      await settle(300)
      assert.equal(await page.$("[data-shortcut-sheet]"), null, "no sheet from the prompt box")
      assert.equal(await page.$eval("textarea", (box) => (box as HTMLTextAreaElement).value), "?")
      await page.keyboard.press("Backspace")
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      // ⌘1 and ⌘, are the browser's: the page does not move and Settings does not open.
      const before = await path(page)
      await chord(page, "1")
      await chord(page, ",")
      await settle(800)
      assert.equal(await path(page), before, "⌘1 is the browser's tab switch")
      assert.equal(await settingsOpen(page), false, "⌘, is the browser's settings")
      // The rail's tooltips name no chord.
      await page.hover("[data-rail-settings]")
      await settle(400)
      assert.equal(await tooltip(page), "Settings")
      assert.deepEqual(errors, [])
      await page.close()
    }

    // IN AN APP WINDOW.
    {
      const { page, errors } = await open(browser, boardUrl!, true)
      assert.equal(await page.evaluate(() => matchMedia("(display-mode: standalone)").matches), true, "the stub is in")
      await page.hover("[data-rail-settings]")
      await settle(400)
      assert.equal(await tooltip(page), "Settings⌘,", "the gear names its chord")
      await page.hover(`nav[aria-label="Projects"] a[href="/project/${order[1]}"]`)
      await settle(400)
      assert.match((await tooltip(page)) ?? "", /⌘2$/, "the second square is ⌘2")
      await page.mouse.move(700, 450)
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await chord(page, "2")
      await page.waitForFunction((slug) => location.pathname === `/project/${slug}`, { timeout: 10_000 }, order[1])
      await page.waitForSelector("[data-status-row]", { timeout: 20_000 })
      await settle(600)
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      // Ctrl is the same modifier, as everywhere in the app.
      await chord(page, "3", "Control")
      await page.waitForFunction((slug) => location.pathname === `/project/${slug}`, { timeout: 10_000 }, order[2])
      await page.waitForSelector("[data-status-row]", { timeout: 20_000 })
      await settle(600)
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await chord(page, ",")
      await page.waitForSelector('[role="dialog"][aria-label="Settings"]', { timeout: 5_000 })
      await page.keyboard.press("Escape")
      await settle(600)
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.keyboard.press("?")
      await page.waitForSelector("[data-shortcut-sheet]", { timeout: 5_000 })
      const sheet = await page.evaluate(() => ({
        ids: [...document.querySelectorAll("[data-shortcut]")].map((row) => row.getAttribute("data-shortcut")),
        note: document.querySelector("[data-shortcut-sheet-tab-note]") !== null,
      }))
      assert.ok(sheet.ids.includes("settings") && sheet.ids.includes("project"), "⌘, and ⌘1–9 are listed in an app window")
      assert.equal(sheet.note, false)
      await page.keyboard.press("Escape")
      await settle(300)
      await chord(page, "k")
      await page.waitForSelector("[cmdk-input]")
      const hints = await page.evaluate(() => [...document.querySelectorAll("[data-palette-project] [data-key-hint]")].map((hint) => hint.textContent))
      assert.deepEqual(hints.slice(0, 3), ["⌘1", "⌘2", "⌘3"], "the palette names each project's chord")
      assert.deepEqual(errors, [])
      await page.close()
    }
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

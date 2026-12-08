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

test("keyboard shortcuts: the palette's projects, the ? sheet, and ⌘1–9 / ⌘, only in an app window, with either rail style", { skip: !boardUrl, timeout: 480_000 }, async () => {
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
    // Both rail styles (Settings.projectRailStyle, 2026-12-04): the squares, and the labeled rows.
    for (const style of ["icons", "labeled"] as const) {
      await api.mutate("settingsSet", { ...settings, projectRail: true, projectRailStyle: style })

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

        // ?: the sheet, without the app window's chords; Escape closes it.
        await page.keyboard.press("?")
        await page.waitForSelector("[data-shortcut-sheet]", { timeout: 5_000 })
        const ids = await page.evaluate(() => [...document.querySelectorAll("[data-shortcut]")].map((row) => row.getAttribute("data-shortcut")))
        assert.ok(!ids.includes("settings") && !ids.includes("project"), "⌘, and ⌘1–9 are not listed in a tab")
        assert.ok(ids.includes("palette") && ids.includes("moveProject"), `the palette, and the rail's own keys while it shows: ${JSON.stringify(ids)}`)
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
        assert.equal(await tooltip(page), "Settings", `${style}: the gear names no chord in a tab`)
        assert.deepEqual(errors, [])
        await page.close()
      }

      // IN AN APP WINDOW.
      {
        const { page, errors } = await open(browser, boardUrl!, true)
        assert.equal(await page.evaluate(() => matchMedia("(display-mode: standalone)").matches), true, "the stub is in")
        await page.hover("[data-rail-settings]")
        await settle(400)
        assert.equal(await tooltip(page), "Settings⌘,", `${style}: the gear names its chord`)
        await page.hover(`nav[aria-label="Projects"] a[href="/project/${order[1]}"]`)
        await settle(400)
        assert.match((await tooltip(page)) ?? "", /⌘2$/, `${style}: the second square is ⌘2`)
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
        const ids = await page.evaluate(() => [...document.querySelectorAll("[data-shortcut]")].map((row) => row.getAttribute("data-shortcut")))
        assert.ok(ids.includes("settings") && ids.includes("project"), "⌘, and ⌘1–9 are listed in an app window")
        await page.keyboard.press("Escape")
        await settle(300)
        await chord(page, "k")
        await page.waitForSelector("[cmdk-input]")
        const hints = await page.evaluate(() => [...document.querySelectorAll("[data-palette-project] [data-key-hint]")].map((hint) => hint.textContent))
        assert.deepEqual(hints.slice(0, 3), ["⌘1", "⌘2", "⌘3"], "the palette names each project's chord")
        await page.keyboard.press("Escape")
        await settle(300)

        // The launching project's own board, unprefixed (`/status/…`): ⌘N on its own square stays put. Its path
        // names no slug, and the handler once compared against the path and remounted the board to "go" there.
        const launcher = ((await createRpcClient(`${new URL(boardUrl!).origin}/`).query("board")) as { projectSlug?: string }).projectSlug!
        await page.goto(`${new URL(boardUrl!).origin}/status/active`, { waitUntil: "networkidle2" })
        await page.waitForSelector("[data-status-row]", { timeout: 20_000 })
        await settle(600)
        await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); document.querySelector("[data-status-row]")!.setAttribute("data-e2e-mark", "") })
        await chord(page, String(order.indexOf(launcher) + 1) as Key)
        await settle(1_000)
        assert.equal(await path(page), "/status/active", "⌘N on the board's own project does not navigate")
        assert.ok(await page.$("[data-status-row][data-e2e-mark]"), "and the board is not remounted")
        assert.deepEqual(errors, [])
        await page.close()
      }
    }
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

// ⌥↑/⌥↓ IS THREE THINGS' CHORD: it steps the pane through the queue from anywhere, and on a focused rail
// square or pinned row it moves that square or row instead (ProjectRail.tsx, Sidebar.tsx, ThreadPane.tsx).
// At a band's END, and on the pinned Home square, there is nowhere to move, and the key is still the square's:
// the pane stepped there until the handlers took it before checking the ends (pullfrog on #103).
test("⌥↑ on the first and ⌥↓ on the last rail square or pinned row leave the pane where it is, in either rail style", { skip: !boardUrl, timeout: 480_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  await api.waitForHealth()
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const board = (await api.query("board")) as { threads: { id: string; sessionId?: string; archived?: boolean }[] }
  const live = board.threads.filter((t) => !t.archived)
  // The queue's first two threads are where the pane starts: ⌥↓ is tried from the first, so it has a next
  // to step to, and ⌥↑ from the second, so it has a previous; each case's control below proves that step
  // happens from the page. The two pinned rows are the board's LAST two threads (the seed's snoozed ones),
  // because a pinned thread leaves the queue.
  const [first, second] = [live[0]!.id, live[1]!.id]
  const pins = live.slice(-2)
  assert.ok(live.length >= 4 && !pins.some((t) => t.id === first || t.id === second), "the board has two threads to pin beyond the first two")
  const SQUARE = 'nav[aria-label="Projects"] a[data-rail-reorderable]'
  // The pinned Home square: a project's square that is never reorderable (the rail's top link is the grid's).
  const PINNED = 'nav[aria-label="Projects"] a[href*="/project/"]:not([data-rail-reorderable])'
  // A row's door, its first button, which is what the band focuses after a move: the hover strip's Unpin
  // takes no focus until the row is hovered.
  const ROW = "[data-pinned-band] > [data-pinned-row]"
  const ends: [string, string, "first" | "last", Key][] = [
    ["the first rail square", SQUARE, "first", "ArrowUp"],
    ["the last rail square", SQUARE, "last", "ArrowDown"],
    ["the first pinned row", ROW, "first", "ArrowUp"],
    ["the last pinned row", ROW, "last", "ArrowDown"],
    ["the pinned Home square", PINNED, "first", "ArrowDown"],
  ]
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  try {
    // Both rail styles (Settings.projectRailStyle, 2026-12-04): the squares, and the labeled rows.
    for (const style of ["icons", "labeled"] as const) {
      await api.mutate("settingsSet", { ...settings, projectRail: true, projectRailStyle: style })
      for (const t of pins) await api.mutate("setThreadPinned", { slug: t.id, sessionId: t.sessionId ?? "", pinned: true })
      for (const [name, selector, end, key] of ends) {
        const arrow = key === "ArrowUp" ? "⌥↑" : "⌥↓"
        const { page, errors } = await open(browser, `${boardUrl}?thread=${key === "ArrowUp" ? second : first}`, false)
        await page.waitForSelector("[data-pinned-row] [data-sidebar-row-link]", { timeout: 10_000 })
        const read = () => page.evaluate(() => ({
          search: location.search,
          squares: [...document.querySelectorAll('nav[aria-label="Projects"] a[data-rail-reorderable]')].map((a) => a.getAttribute("href")),
          rows: [...document.querySelectorAll("[data-pinned-row]")].map((row) => row.getAttribute("data-pinned-row")),
        }))
        const before = await read()
        assert.ok(before.squares.length >= 2 && before.rows.length === 2)
        const focused = await page.evaluate((sel, which) => {
          const all = [...document.querySelectorAll<HTMLElement>(sel)].map((el) => (el.matches("a") ? el : el.querySelector<HTMLElement>("[data-sidebar-row-link]")))
          const target = which === "first" ? all[0] : all[all.length - 1]
          target?.focus()
          return target != null && document.activeElement === target
        }, selector, end)
        assert.ok(focused, `${style}: ${name} takes the focus`)
        await chord(page, key, "Alt")
        await settle(600)
        assert.deepEqual(await read(), before, `${style}: ${arrow} on ${name} neither steps the pane nor moves anything`)
        // The control: from the page itself the same chord does step the pane.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await chord(page, key, "Alt")
        await page.waitForFunction((was) => location.search !== was, { timeout: 5_000 }, before.search)
        assert.deepEqual(errors, [])
        await page.close()
      }
    }
  } finally {
    for (const t of pins) await api.mutate("setThreadPinned", { slug: t.id, sessionId: t.sessionId ?? "", pinned: false }).catch(() => undefined)
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

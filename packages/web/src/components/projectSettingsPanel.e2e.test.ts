import assert from "node:assert/strict"
import test from "node:test"

// A PROJECT'S SETTINGS PANEL HOLDS WHAT IT IS SET TO (ProjectActions.tsx). The rail's right-click menu and the
// Projects page's tile open it; it lists each setting with its value on its row, a row steps into its page
// in place and ‹ comes back, and Remove project… is the panel's foot. The status row's crumb is a switcher
// with one way out, to the repo, which stays in view however many projects there are: the switcher scrolls
// in a band of its own (ProjectCrumb.tsx). On the launcher's unprefixed pages (`/status/active`), whose
// address names no project, a phone's title still opens the launcher's sheet, and removing the launcher
// there leaves for the Projects page (ProjectActions.tsx useSlugInView); the grid, which keeps the last
// board's feed, is no board in view. The test adds the launcher back at its end.
//
// Real server, eight projects, the launcher with a github.com origin and a seeded thread so its board draws
// the status row:
//   git init app && git -C app remote add origin https://github.com/acme/app.git
//   for p in p2 p3 p4 p5 p6 p7 doomed; do git init $p; done   (each with one commit)
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs app> --also-project=<abs p2> … --also-project=<abs doomed>
//   nub scripts/seed-done-thread.mjs --home=<stack home> --port=<port> --cwd=<abs app>
//   FRIZZ_PROJECT_SETTINGS_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
const baseUrl = process.env.FRIZZ_PROJECT_SETTINGS_E2E_URL

type Project = { id: string; slug: string; name: string; path: string }

test("every desktop door opens the project's settings panel, whose rows reach their pages and back, and remove", { skip: !baseUrl, timeout: 180_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  const projects = (await api.query("projectsList")) as Project[]
  const app = projects.find((p) => p.name === "app")
  const doomed = projects.find((p) => p.name === "doomed")
  assert.ok(app && doomed && projects.length >= 8, `the stack lists app, doomed and six more: ${JSON.stringify(projects.map((p) => p.name))}`)
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
    const PANEL = '[role="dialog"]'
    const onPage = (name: string) => page.waitForSelector(`${PANEL} [data-project-settings-page="${name}"]`, { visible: true })

    // THE DROPDOWN, at a width with no rail: a switcher, and the way out to the repo inside the menu's box.
    await page.setViewport({ width: 780, height: 820 })
    await page.goto(`${baseUrl}/project/${app.slug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-project-crumb]", { visible: true })
    await page.click("[data-project-crumb]")
    await page.waitForSelector("[data-project-crumb-github]", { visible: true })
    const fit = await page.$eval("[data-project-crumb-menu]", (menu) => {
      const box = menu.getBoundingClientRect()
      const band = menu.querySelector("[data-project-crumb-projects]")!
      return {
        rows: [...menu.querySelectorAll("[data-project-crumb-github], [data-project-crumb-action]")].map((row) => {
          const r = row.getBoundingClientRect()
          return { row: row.getAttribute("data-project-crumb-action") ?? "github", inside: r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5 }
        }),
        github: menu.querySelector("[data-project-crumb-github]")?.textContent?.trim(),
        bandScrolls: band.scrollHeight > band.clientHeight,
        current: (() => { const r = band.querySelector('[aria-current="page"]')!.getBoundingClientRect(), b = band.getBoundingClientRect(); return r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 })(),
      }
    })
    assert.deepEqual(fit.rows, [{ row: "github", inside: true }])
    assert.equal(fit.github, "Open acme/app on GitHub")
    assert.equal(fit.bandScrolls, true, "eight projects overflow the switcher's band, not the menu")
    assert.equal(fit.current, true, "the band opens with the project in view showing")

    await page.keyboard.press("Escape")
    await page.waitForSelector("[data-project-crumb-menu]", { hidden: true })

    // THE PANEL, from the rail's right-click on the project in view: each setting with its value, Remove at the
    // foot.
    await page.setViewport({ width: 1280, height: 820 })
    const openFromRail = async (slug: string) => {
      const square = await page.waitForSelector(`nav a[href$="/project/${slug}"]`, { visible: true })
      const box = (await square!.boundingBox())!
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" })
      await page.waitForSelector("[role=menu]", { visible: true })
      const rows = await page.$$eval("[role=menu] [role=menuitem]", (items) => items.map((i) => i.textContent?.trim() ?? ""))
      await page.$$eval("[role=menu] [role=menuitem]", (items) => (items.at(-1) as HTMLElement).click())
      await onPage("settings")
      return rows
    }
    await openFromRail(app.slug)
    assert.deepEqual(await page.$$eval(`${PANEL} [data-project-setting]`, (rows) => rows.map((r) => r.getAttribute("data-project-setting"))), ["icon", "name", "remove"])
    assert.equal(await page.$eval(`${PANEL} [data-project-setting-value="name"]`, (v) => v.textContent), "app")
    assert.equal(await page.$(`${PANEL} [data-dialog-back]`), null, "the list is the panel's first page")

    // Each row steps in, and ‹ comes back.
    await page.click(`${PANEL} [data-project-setting="icon"]`)
    await onPage("icon")
    await page.click(`${PANEL} [data-dialog-back]`)
    await onPage("settings")
    await page.click(`${PANEL} [data-project-setting="name"]`)
    await onPage("rename")
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Project name", "the rename opens with its field focused")
    await page.click(`${PANEL} [data-dialog-back]`)
    await onPage("settings")
    await page.click(`${PANEL} [data-project-setting="remove"]`)
    await onPage("remove")
    await page.click(`${PANEL} [data-dialog-back]`)
    await onPage("settings")
    await page.keyboard.press("Escape")
    await page.waitForSelector(PANEL, { hidden: true })

    // Another project's square: the link menu's own rows, then Project settings…, and its panel removes it.
    assert.deepEqual(await openFromRail(doomed.slug), ["Open in a new tab", "Copy link", "Project settings…"])
    await page.click(`${PANEL} [data-project-setting="remove"]`)
    await onPage("remove")
    await page.click(`${PANEL} [data-project-settings-remove-go]`)
    await page.waitForSelector(PANEL, { hidden: true, timeout: 10_000 })
    const after = (await api.query("projectsList")) as Project[]
    assert.equal(after.some((p) => p.id === doomed.id), false, "the panel's Remove removed it")

    // THE GRID SHOWS NO BOARD, though it keeps the last one's feed: removing that project from its tile leaves
    // the grid's entry alone. A probe on the entry stands for its state, which a navigation would replace.
    const last = after.find((p) => p.name === "p7")
    assert.ok(last)
    await page.goto(`${baseUrl}/project/${last.slug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-status-row] [data-project-crumb]", { visible: true })
    // The rail is on at this width, so the house is its head: the row draws none beside it (StatusRow.tsx).
    await page.click("[data-rail-home]")
    await page.waitForSelector(`[data-home-tile="${last.slug}"]`, { visible: true })
    await page.waitForFunction(() => location.pathname === "/" && location.search === "")
    await page.evaluate(() => history.replaceState({ ...history.state, probe: 1 }, ""))
    await page.hover(`[data-home-tile="${last.slug}"]`)
    await page.click(`[data-home-tile="${last.slug}"] button[aria-label="More actions for p7"]`)
    await page.waitForSelector("[role=menu]", { visible: true })
    await page.$$eval("[role=menu] [role=menuitem]", (items) => (items.at(-1) as HTMLElement).click())
    await onPage("settings")
    await page.click(`${PANEL} [data-project-setting="remove"]`)
    await onPage("remove")
    await page.click(`${PANEL} [data-project-settings-remove-go]`)
    await page.waitForSelector(PANEL, { hidden: true, timeout: 10_000 })
    await page.waitForSelector(`[data-home-tile="${last.slug}"]`, { hidden: true, timeout: 10_000 })
    await new Promise((r) => setTimeout(r, 500)) // past the removal's navigation, a task after its toast
    assert.equal(await page.evaluate(() => (history.state as { probe?: number } | null)?.probe), 1, "the grid's entry was not replaced")

    // THE LAUNCHER'S UNPREFIXED PAGES: the phone's title opens the launcher's sheet, and its settings…
    const phone = await browser.newPage()
    phone.on("pageerror", (e) => errors.push(String(e)))
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await phone.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
    await phone.goto(`${baseUrl}/status/active`, { waitUntil: "networkidle2" })
    await phone.waitForSelector("button[data-mobile-board-title]", { visible: true, timeout: 15_000 })
    await phone.tap("button[data-mobile-board-title]")
    await phone.waitForSelector("[data-mobile-project-sheet] [data-mobile-project-settings]", { visible: true })
    await phone.click("[data-mobile-project-sheet] [data-mobile-project-settings]")
    await phone.waitForSelector("[data-mobile-project-sheet] [data-mobile-project-settings-page]", { visible: true })
    assert.equal(await phone.$eval('[data-mobile-project-sheet] [data-mobile-project-setting-value="name"]', (v) => v.textContent), "app")
    await phone.close()

    // …and on the desktop the rail's, whose Remove there leaves the launcher's board for the Projects page.
    await page.goto(`${baseUrl}/status/active`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-status-row] [data-project-crumb]", { visible: true })
    await openFromRail(app.slug)
    assert.equal(await page.$eval(`${PANEL} [data-project-setting-value="name"]`, (v) => v.textContent), "app")
    try {
      await page.click(`${PANEL} [data-project-setting="remove"]`)
      await onPage("remove")
      await page.click(`${PANEL} [data-project-settings-remove-go]`)
      // The Projects page, and it stays: at this width the rail is on (the right-click above), and a bare `/`
      // with the rail on forwards to the last board, the one just removed, which fell through to the Console.
      await page.waitForFunction(() => location.pathname === "/" && document.querySelector("[data-home-grid]") !== null, { timeout: 10_000 })
      await new Promise((r) => setTimeout(r, 1_500))
      assert.equal(await page.evaluate(() => location.pathname + location.search), "/", "still on the Projects page")
    } finally {
      const left = (await api.query("projectsList")) as Project[]
      if (!left.some((p) => p.path === app.path)) await api.mutate("projectAdd", { path: app.path })
    }

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

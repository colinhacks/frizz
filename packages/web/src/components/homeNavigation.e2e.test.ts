import assert from "node:assert/strict"
import test from "node:test"

// THE WAY BETWEEN THE TWO HOMES, the grid at `/` and the Console at `/console` (lib/homeView.ts), now that no
// switcher stands between them. A Projects | Console pill headed both pages until 2026-11-10 (maintainer: "we
// just drop the entire tab switcher between console and the projects page").
//
//   · Neither page draws a pill.
//   · The grid's way to the Console is the All projects tile, second after "Add a project" (ProjectGrid.tsx
//     AllProjectsTile), drawn once there are two projects: with one (e.g. only the built-in Home project),
//     the Console is that project's board again. It is a link, so ⌘-click works. The house is "Projects",
//     so the two names never cross.
//   · The Console's way out is the house at the head of its status row, and like every house it goes to the
//     grid even while the Console is the kept home.
//   · A bare `/` forwards to a kept Console; the launcher's `/?add=<dir>` offer does not.
//   · The grid's icons stand in the middle of the page when they do not fill a row.
//   · A Console over projects that have never run a thread is the centred first-task box, as a new project's
//     board is (maintainer 2026-11-10), with the Console's house over it and the chip inside it. The first task sent from it
//     goes to the project the chip names, and the Console becomes the sidebar and the pane, a reload included.
//   · A board reaches the Console from its rail's first square, or, with the rail off, from the first row of
//     the project crumb's menu (ProjectRail.tsx RailAllProjects, ProjectCrumb.tsx).
//   · With only the built-in Home project remaining, the grid, the rail and the crumb's menu all drop All
//     projects (since Home is the only project, lib/allProjects.ts), and deleting Home is refused.
//
// Real server, one project with no threads, and the scripted stand-in for `claude` (it holds no login, so it
// raises no keychain dialog). The test adds a second project, sends one scripted task to it, takes the
// launching project out of the registry for a moment, and puts the registry back as it was:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<throwaway repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_HOME_NAV_E2E_URL=http://127.0.0.1:<port> FRIZZ_HOME_NAV_E2E_ADD_DIR=<another repo, not added> \
//     nub run test <this file>
const baseUrl = process.env.FRIZZ_HOME_NAV_E2E_URL
const addDir = process.env.FRIZZ_HOME_NAV_E2E_ADD_DIR

const KEY = "frizz:home-view"
const HOUSE = '[data-status-row] a[aria-label="Projects"]'

type Page = import("puppeteer").Page
type Project = { id: string; slug: string; path: string }

const kept = (page: Page) => page.evaluate((key) => localStorage.getItem(key), KEY)
const at = (page: Page) => page.evaluate(() => location.pathname + location.search)
const onGrid = (page: Page) => page.waitForFunction(() => location.pathname === "/" && document.querySelector("[data-home-grid]") !== null, { timeout: 15_000 })
const pills = (page: Page) => page.evaluate(() => document.querySelectorAll("[data-home-switcher], [data-home-tab], [role='tablist'][aria-label='Home']").length)

test("no switcher: the grid links to the Console once there are two projects, and the Console's house goes back; a Console with no thread is the first-task box", { skip: !baseUrl || !addDir, timeout: 180_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  // The house this test follows stands in the status row only while the project rail is off (the rail's own
  // house is the next test's), and the rail is on by default since 2026-11-30.
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  await api.mutate("settingsSet", { ...settings, projectRail: false })
  const initial = (await api.query("projectsList")) as Project[]
  const launching = initial.find((p) => p.slug !== "home")
  const home = initial.find((p) => p.slug === "home")
  assert.ok(launching, "the stack registers its project")
  assert.ok(home, "the server provides the built-in Home project")
  const browser = await launchHeadless()
  const errors: string[] = []
  const open = async (width = 1440) => {
    const page = await browser.newPage()
    await page.setViewport({ width, height: 900 })
    page.on("pageerror", (e) => errors.push(String(e)))
    return page
  }
  let added: Project | undefined
  try {
    // TWO PROJECTS AT BOOT (launching + built-in Home): the grid draws its icons in the middle of the page,
    // no pill, and the All projects tile right after "Add a project".
    const page = await open()
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle2" })
    await onGrid(page)
    await page.waitForSelector(`[data-home-tile="${launching.slug}"]`)
    await page.waitForSelector(`[data-home-tile="${home.slug}"]`)
    assert.equal(await pills(page), 0, "the grid draws no pill")
    await page.waitForSelector("[data-home-console]")
    assert.equal(await page.$eval("[data-home-console]", (a) => a.getAttribute("href")), "/console")
    assert.equal(await page.$eval("[data-home-console-name]", (el) => el.textContent), "All projects")
    assert.equal(await page.$eval("[data-home-grid]", (grid) => grid.children[1]?.matches("[data-home-console]")), true, "second, after Add a project")
    assert.equal(await page.$$eval("[data-home-console-folder] > *", (squares) => squares.length), 2, "the folder holds both projects")
    const centre = await page.evaluate(() => {
      const cells = [...document.querySelectorAll("[data-home-grid] > *")].map((el) => el.getBoundingClientRect())
      const left = Math.min(...cells.map((r) => r.left))
      const right = Math.max(...cells.map((r) => r.right))
      return (left + right) / 2 - innerWidth / 2
    })
    assert.ok(Math.abs(centre) < 1, `the icons stand in the middle of the page (off by ${centre})`)

    // ADD ANOTHER PROJECT: the Console lists open projects, and All projects opens /console.
    added = ((await api.mutate("projectAdd", { path: addDir })) as { project: Project }).project
    // The Console lists the projects the server has opened, and a test stack opens one on its first read.
    await createRpcClient(`${baseUrl}/`, added.id).query("board")
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector("[data-home-console]")
    await page.click("[data-home-console]")
    await page.waitForFunction(() => location.pathname === "/console", { timeout: 15_000 })
    await page.waitForSelector(HOUSE)
    assert.equal(await pills(page), 0, "the Console draws no pill")
    assert.equal(await kept(page), "console", "arriving on the Console keeps it as home")

    // No project has run a thread: the Console is the centred first-task box, not a sidebar beside an empty
    // inbox. Its status row leads with the house (after the project sidebar's show/hide button), and the
    // project chip rides inside the box once the project list has answered.
    await page.waitForSelector("[data-composer-box] [data-console-project-chip]")
    const firstTask = await page.evaluate(() => {
      const box = document.querySelector("[data-composer-box]")!.getBoundingClientRect()
      return {
        sidebar: document.querySelector("[data-console-sidebar]") !== null,
        heading: [...document.querySelectorAll("h2")].some((h) => h.textContent === "What should the agent do?"),
        centreOffset: (box.left + box.right) / 2 - innerWidth / 2,
        // The row's marks, left to right: the project sidebar's show/hide button leads wherever the rail could
        // stand (StatusRow.tsx ProjectRailToggle), and the house comes straight after it.
        houseLeads: (() => {
          const marks = [...document.querySelectorAll("[data-status-row] a, [data-status-row] button")]
          return marks[0]!.matches("[data-project-rail-toggle]") && marks[1]!.matches("a[aria-label='Projects']")
        })(),
        chipInBox: document.querySelector("[data-composer-box] [data-console-project-chip]") !== null,
        chipInRow: document.querySelector("[data-status-row] [data-console-project-chip]") !== null,
      }
    })
    assert.equal(firstTask.sidebar, false, "no sidebar on a Console with no thread")
    assert.equal(firstTask.heading, true)
    assert.ok(Math.abs(firstTask.centreOffset) < 1, `the prompt box stands in the middle of the page (off by ${firstTask.centreOffset})`)
    assert.deepEqual([firstTask.houseLeads, firstTask.chipInBox, firstTask.chipInRow], [true, true, false])
    assert.equal(await page.$eval(HOUSE, (a) => a.getAttribute("href")), "/?home=projects")

    // A bare `/` forwards to the kept Console; the launcher's offer to add a folder does not.
    const other = await open()
    await other.goto(`${baseUrl}/`, { waitUntil: "networkidle2" })
    await other.waitForFunction(() => location.pathname === "/console", { timeout: 15_000 })
    // Closed, or the test's own page stays a background tab, where a waitForFunction never polls again.
    await other.close()
    const offer = await open()
    await offer.goto(`${baseUrl}/?add=${encodeURIComponent(addDir!)}`, { waitUntil: "networkidle2" })
    await offer.waitForFunction(() => document.querySelector('[role="dialog"]')?.textContent?.includes("Add this folder as a project?"), { timeout: 15_000 })
    assert.equal(await offer.evaluate(() => location.pathname), "/", "the offer is not forwarded to the Console")
    assert.equal(await kept(offer), "console", "an offer is not a choice of home")
    await offer.close()

    // ⌘-click on the Console's house opens the grid in a new tab and leaves this one where it is.
    const before = new Set(browser.targets())
    await page.keyboard.down("Meta")
    await page.click(HOUSE)
    await page.keyboard.up("Meta")
    const target = await browser.waitForTarget((t) => t.type() === "page" && !before.has(t), { timeout: 10_000 })
    const opened = (await target.page())!
    opened.on("pageerror", (e) => errors.push(String(e)))
    await onGrid(opened)
    await opened.waitForFunction((key) => localStorage.getItem(key) === "projects" && location.search === "", { timeout: 5_000 }, KEY)
    assert.equal(await at(page), "/console", "a ⌘-click does not navigate the tab it was made in")
    await opened.close()

    // A plain click on the house lands on the grid at a plain `/`, and keeps the grid as home.
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForFunction((key) => localStorage.getItem(key) === "console", { timeout: 5_000 }, KEY)
    await page.waitForSelector(HOUSE)
    await page.click(HOUSE)
    await onGrid(page)
    await page.waitForFunction((key) => localStorage.getItem(key) === "projects" && location.search === "", { timeout: 5_000 }, KEY)
    assert.equal(await at(page), "/")

    // The house on a project page goes to the grid too, while the Console is the kept home.
    await page.goto(`${baseUrl}/console`, { waitUntil: "networkidle2" })
    await page.waitForFunction((key) => localStorage.getItem(key) === "console", { timeout: 5_000 }, KEY)
    await page.goto(`${baseUrl}/project/${launching.slug}`, { waitUntil: "domcontentloaded" })
    const boardHouse = '[data-status-row] a[aria-label="Projects"]'
    await page.waitForSelector(boardHouse)
    // With the rail off, the project crumb's menu is the board's other way to the Console: its first row.
    await page.click("[data-project-crumb]")
    await page.waitForSelector("[data-project-crumb-menu] [data-project-crumb-console]")
    assert.equal(await page.$eval("[data-project-crumb-console]", (a) => a.getAttribute("href")), "/console")
    await page.keyboard.press("Escape")
    await page.click(boardHouse)
    await onGrid(page)
    assert.equal(await at(page), "/")

    // THE FIRST TASK, sent from the Console's box to the project its chip names: it lands there and nowhere
    // else, and the Console becomes the sidebar and the pane, and stays so through a reload.
    await page.goto(`${baseUrl}/console`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-console-project-chip]")
    await page.click("[data-console-project-chip]")
    await page.waitForSelector(`[data-console-project-option="${added.slug}"]`)
    await page.click(`[data-console-project-option="${added.slug}"]`)
    await page.waitForFunction((slug) => document.querySelector("[data-console-project-chip]")?.getAttribute("data-console-project-chip") === slug, { timeout: 5_000 }, added.slug)
    await page.click("[data-composer-box] textarea")
    await page.keyboard.type("[script ending=done paras=1] Write the README")
    await page.keyboard.down("Meta")
    await page.keyboard.press("Enter")
    await page.keyboard.up("Meta")
    await page.waitForSelector("[data-console-sidebar] [data-sidebar-item]", { timeout: 30_000 })
    const sent = (await createRpcClient(`${baseUrl}/`, added.id).query("board")) as { threads: { id: string }[] }
    const stayed = (await createRpcClient(`${baseUrl}/`, launching.id).query("board")) as { threads: { id: string }[] }
    assert.equal(sent.threads.length, 1, "the task went to the project the chip named")
    assert.equal(stayed.threads.length, 0, "and to no other")
    assert.equal(await page.$("[data-console-sidebar]") !== null && await page.$("[data-pane-layout]") !== null, true, "the sidebar and the pane")
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector("[data-console-sidebar] [data-sidebar-item]", { timeout: 15_000 })

    // ONE PROJECT LEFT (only the built-in Home project): All projects disappears because the Console
    // would only be Home's board again, and deleting Home is refused.
    await api.mutate("projectRemove", { id: added.id, deleteData: true })
    added = undefined
    await api.mutate("projectRemove", { id: launching.id })
    await assert.rejects(() => api.mutate("projectRemove", { id: home.id }), /built-in/i)
    try {
      await page.goto(`${baseUrl}/?home=projects`, { waitUntil: "networkidle2" })
      await onGrid(page)
      await page.waitForSelector(`[data-home-tile="${home.slug}"]`)
      assert.equal(await page.$("[data-home-console]"), null, "one project: the Console would be its board again")
      // Nor do the crumb's menu and the rail offer it.
      await page.goto(`${baseUrl}/project/${home.slug}`, { waitUntil: "networkidle2" })
      await page.click("[data-project-crumb]")
      await page.waitForSelector(`[data-project-crumb-option="${home.slug}"]`)
      assert.equal(await page.$("[data-project-crumb-console]"), null, "one project: no All projects row")
      await api.mutate("settingsSet", { ...settings, projectRail: true })
      await page.reload({ waitUntil: "networkidle2" })
      await page.waitForSelector(`[data-project-rail] a[href="/project/${home.slug}"]`, { visible: true })
      assert.equal(await page.$("[data-rail-console]"), null, "one project: no All projects square")
    } finally {
      await api.mutate("projectAdd", { path: launching.path })
    }

    assert.deepEqual(errors, [])
  } finally {
    if (added) await api.mutate("projectRemove", { id: added.id, deleteData: true }).catch(() => {})
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

// In either rail style (Settings.projectRailStyle, 2026-12-04): the squares' house, or the labeled "Projects" row.
test("the rail stays out of the grid, and its house lands on a plain /, in either style", { skip: !baseUrl, timeout: 240_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    for (const style of ["icons", "labeled"] as const) {
      await api.mutate("settingsSet", { ...settings, projectRail: true, projectRailStyle: style })
      const page = await browser.newPage()
      page.on("pageerror", (e) => errors.push(String(e)))
      await page.setViewport({ width: 1440, height: 900 })
      await page.goto(`${baseUrl}/console`, { waitUntil: "networkidle2" })
      await page.waitForSelector(`nav[data-rail-style="${style}"] [data-rail-home]`)
      assert.equal(await page.$eval("[data-rail-home]", (a) => a.getAttribute("aria-current")), null, `${style}: the house is not the Console`)
      // The Console's own square leads the band (ProjectRail.tsx RailAllProjects): launching + Home are two.
      await page.waitForSelector("[data-rail-console]")
      assert.deepEqual(
        await page.$eval("[data-rail-console]", (a) => [a.getAttribute("href"), a.getAttribute("aria-current")]),
        ["/console", "page"],
        `${style}: All projects is the rail's current square on the Console`,
      )
      assert.equal(await page.$("[data-rail-home] [aria-label$='in the queue']"), null, `${style}: the house wears no queue count`)
      await page.click("[data-rail-home]")
      await onGrid(page)
      assert.equal(await at(page), "/", `${style}: the rail's house lands on a plain /`)
      // The grid is the rail drawn larger, so the rail is hidden there, with no inset kept for it.
      const grid = await page.evaluate(() => {
        const rail = document.querySelector('nav[aria-label="Projects"]')
        return {
          railWidth: rail ? rail.getBoundingClientRect().width : 0,
          inset: getComputedStyle(document.querySelector("[data-home-grid-page]")!.parentElement!).paddingLeft,
        }
      })
      assert.equal(grid.railWidth, 0, `${style}: the rail is hidden on the grid`)
      assert.equal(grid.inset, "0px", `${style}: the grid keeps no inset for a hidden rail`)
      assert.deepEqual(errors, [])
      await page.close()
    }
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

// WITH THE RAIL ON, A BARE `/` OPENS THE BOARD THIS BROWSER LAST SHOWED (routes.tsx GridRoute,
// lib/phoneScope.ts), as a phone's does: the rail shows every project's queue beside the board, so the grid
// is not the first place to look. Nothing remembered, it is All projects for two projects. The grid stays a
// house away, and a reload of it stays it; the launcher's `?add=` is not forwarded; and with no rail on
// screen, the setting off or the window too narrow for it, a bare `/` is the grid again. The forward waits for
// the server's setting rather than this browser's mirror, and the grid is never drawn on the way.
test("with the rail on, a bare / opens the last board; the house, a reload of it, ?add=, a narrow window and the rail off keep the grid", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const projects = (await api.query("projectsList")) as Project[]
  const launching = projects.find((p) => p.slug !== "home")
  assert.ok(launching, "the stack registers its project")
  assert.ok(projects.filter((p) => !(p as { stale?: boolean }).stale).length >= 2, "two open projects, so All projects is offered")
  const browser = await launchHeadless()
  const errors: string[] = []
  const open = async () => {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    page.on("pageerror", (e) => errors.push(String(e)))
    // Whether the grid was ever in the document, from the first byte: a forward that draws it and then
    // jumps is the flash this rule must not have.
    await page.evaluateOnNewDocument(() => {
      const w = window as unknown as { __gridSeen: boolean }
      w.__gridSeen = false
      new MutationObserver(() => {
        if (document.querySelector("[data-home-grid-page]")) w.__gridSeen = true
      }).observe(document, { childList: true, subtree: true })
    })
    return page
  }
  const gridSeen = (page: Page) => page.evaluate(() => (window as unknown as { __gridSeen: boolean }).__gridSeen)
  try {
    await api.mutate("settingsSet", { ...settings, projectRail: true })
    const page = await open()

    // Nothing remembered in this browser: All projects, without the grid on the way.
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle2" })
    await page.waitForFunction(() => location.pathname === "/console", { timeout: 15_000 })
    assert.equal(await gridSeen(page), false, "the grid is not drawn on the way to All projects")

    // A board shown is the board a bare `/` opens next time.
    await page.goto(`${baseUrl}/project/${launching.slug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-rail-home]")
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle2" })
    await page.waitForFunction((slug) => location.pathname === `/project/${slug}`, { timeout: 15_000 }, launching.slug)
    assert.equal(await gridSeen(page), false, "the grid is not drawn on the way to the last board")

    // The rail's house still draws the grid, at a plain `/`, and a reload of it stays the grid.
    await page.waitForSelector("[data-rail-home]", { visible: true })
    await page.click("[data-rail-home]")
    await onGrid(page)
    await page.waitForFunction(() => location.search === "", { timeout: 5_000 })
    await page.reload({ waitUntil: "networkidle2" })
    await onGrid(page)
    assert.equal(await at(page), "/", "a reload of the grid the house opened stays the grid")

    // Projects → All projects → Back: the grid again, though visiting the Console made it the kept home. The
    // house's entry is marked as the Projects page, and neither forward applies to it.
    await page.setViewport({ width: 1280, height: 900 })
    await page.click("[data-home-console]")
    await page.waitForFunction(() => location.pathname === "/console", { timeout: 15_000 })
    await page.waitForFunction(() => localStorage.getItem("frizz:home-view") === "console", { timeout: 5_000 })
    await page.goBack({ waitUntil: "networkidle2" })
    await onGrid(page)
    await new Promise((r) => setTimeout(r, 500))
    assert.equal(await at(page), "/", "Back from All projects returns to the grid")
    await page.goForward({ waitUntil: "networkidle2" })
    await page.waitForFunction(() => location.pathname === "/console", { timeout: 15_000 })
    await page.goBack({ waitUntil: "networkidle2" })
    await onGrid(page)
    await page.setViewport({ width: 1440, height: 900 })

    // The launcher's offer to add a folder is the grid's to show, rail on or not.
    const offer = await open()
    await offer.goto(`${baseUrl}/?add=${encodeURIComponent(addDir ?? "/tmp/frizz-home-forward-offer")}`, { waitUntil: "networkidle2" })
    await offer.waitForSelector("[data-home-grid-page]", { timeout: 15_000 })
    assert.equal(await offer.evaluate(() => location.pathname), "/", "the offer is not forwarded to a board")
    await offer.close()

    // Too narrow for the rail (it stands from 800px, lib/breakpoints.ts): the setting is on, but no rail is on
    // screen, so a bare `/` is the grid, though a board is remembered.
    await page.goto(`${baseUrl}/project/${launching.slug}`, { waitUntil: "networkidle2" })
    await page.waitForFunction((slug) => localStorage.getItem("frizz:phone-scope") === slug, { timeout: 10_000 }, launching.slug)
    await page.evaluate(() => localStorage.setItem("frizz:home-view", "projects"))
    await page.setViewport({ width: 750, height: 900 })
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle2" })
    await onGrid(page)
    assert.equal(await at(page), "/", "at 750px, with no rail on screen, a bare / is the grid")
    await page.setViewport({ width: 1440, height: 900 })

    // The rail turned off from another client: this browser's mirror still says it is on (its style, not
    // `hidden`), and the server's answer, not the mirror, decides. A bare `/` is the grid, though a board is
    // remembered.
    // The page leaves before the change, as a returning browser was closed: an open one hears it and updates
    // the mirror, and the forward would never be tested against a stale one.
    await page.goto(`${baseUrl}/project/${launching.slug}`, { waitUntil: "networkidle2" })
    assert.notEqual(await page.evaluate(() => localStorage.getItem("frizz-project-rail")), "hidden", "the mirror says the rail is on")
    await page.goto("about:blank")
    await api.mutate("settingsSet", { ...settings, projectRail: false })
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle2" })
    await onGrid(page)
    assert.equal(await at(page), "/", "with the rail off a bare / is the grid, whatever the mirror said")

    // The same inside the page: a bare `/` forwarded with the rail on leaves its answer in the query cache,
    // and a later bare `/` after another client turned the rail off waits for a fresh answer rather than
    // forwarding on the cached one.
    await api.mutate("settingsSet", { ...settings, projectRail: true })
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle2" })
    await page.waitForFunction((slug) => location.pathname === `/project/${slug}`, { timeout: 15_000 }, launching.slug)
    await page.waitForSelector("[data-rail-home]")
    await api.mutate("settingsSet", { ...settings, projectRail: false })
    await page.evaluate(() => {
      history.pushState(null, "", "/")
      dispatchEvent(new PopStateEvent("popstate", { state: null }))
    })
    await onGrid(page)
    assert.equal(await at(page), "/", "a bare / reached inside the page follows the server's answer, not the cached one")
    assert.deepEqual(errors, [])
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

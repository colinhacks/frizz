import assert from "node:assert/strict"
import test from "node:test"

// WHERE A BARE `/` GOES, AND HOW A DESKTOP REACHES ALL PROJECTS, now that no grid of project tiles stands at
// `/` (2026-11-30; WelcomePage.tsx has why).
//
//   · A bare `/` forwards to the board this browser last showed (lib/homeScope.ts), as a phone's always did:
//     All projects once there are two open projects and nothing is remembered, the project last shown once
//     one is, the only project when there is one.
//   · All projects (the Console) is the root of a project board's status row, a link, so ⌘-click works,
//     drawn once there are two open projects. On the Console the row leads with the project dropdown, reading
//     "All projects", and no link to the page it is.
//   · The dropdown is the desktop's switcher: All projects, every project, Add a project, and what can be done
//     to the project in view (ProjectActions.tsx). Renaming that project moves the address to its new slug;
//     deleting it goes to `/`, which forwards elsewhere.
//   · The launcher's `/?add=<dir>` stays on `/` with the typed-path dialog over the welcome page, and "Not
//     now" forwards as a bare `/` would. The server's `/?unknown=<slug>` toasts and forwards.
//   · A Console over projects that have never run a thread is the centered first-task box, as a new project's
//     board is (maintainer 2026-11-10), with the chip inside it. The first task sent from it goes to the
//     project the chip names, and the Console becomes the sidebar and the pane, a reload included.
//
// Real server, one project with no threads, and the scripted stand-in for `claude` (it holds no login, so it
// raises no keychain dialog). The test adds a second project, sends one scripted task to it, renames and then
// deletes it, takes the launching project out of the registry for a moment, and puts the registry back:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<throwaway repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_HOME_NAV_E2E_URL=http://127.0.0.1:<port> FRIZZ_HOME_NAV_E2E_ADD_DIR=<another repo, not added> \
//     nub run test <this file>
const baseUrl = process.env.FRIZZ_HOME_NAV_E2E_URL
const addDir = process.env.FRIZZ_HOME_NAV_E2E_ADD_DIR

const KEY = "frizz:phone-scope"
const ALL_PROJECTS = '[data-status-row] a[aria-label="All projects"]'
const CRUMB = "[data-status-row] [data-project-crumb]"

type Page = import("puppeteer").Page
type Project = { id: string; slug: string; path: string; name: string }

const remembered = (page: Page) => page.evaluate((key) => localStorage.getItem(key), KEY)
const at = (page: Page) => page.evaluate(() => location.pathname + location.search)
const landsOn = (page: Page, path: string) => page.waitForFunction((p) => location.pathname === p, { timeout: 15_000 }, path)
/** Open the status row's project dropdown. */
const openCrumb = async (page: Page) => {
  await page.waitForSelector(CRUMB)
  await page.click(CRUMB)
  await page.waitForSelector("[data-project-crumb-menu]")
}

test("a bare / forwards to a board, and every board reaches All projects and every project", { skip: !baseUrl || !addDir, timeout: 240_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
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
    // TWO OPEN PROJECTS AT BOOT (launching + built-in Home), NOTHING REMEMBERED: `/` is All projects.
    const page = await open()
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle2" })
    await landsOn(page, "/console")
    assert.equal(await page.$("[data-welcome-page]"), null, "no page of projects stands at /")
    assert.equal(await remembered(page), "@console")

    // THE CONSOLE'S ROW leads with the dropdown, reading All projects, and links to no page it already is.
    await page.waitForSelector('[data-status-row] [aria-label="All projects: switch project"]')
    assert.equal(await page.$(ALL_PROJECTS), null)
    await openCrumb(page)
    const consoleMenu = await page.evaluate(() => ({
      allProjects: document.querySelector("[data-project-crumb-all-projects]")?.getAttribute("href"),
      allChecked: !document.querySelector("[data-project-crumb-all-projects] svg:last-child")!.classList.contains("invisible"),
      options: [...document.querySelectorAll("[data-project-crumb-option]")].map((a) => a.getAttribute("data-project-crumb-option")),
      add: document.querySelector("[data-project-crumb-add]") !== null,
      actions: document.querySelectorAll("[data-project-crumb-action]").length,
    }))
    assert.equal(consoleMenu.allProjects, "/console")
    assert.equal(consoleMenu.allChecked, true, "All projects is the checked row on the Console")
    assert.deepEqual([...consoleMenu.options].sort(), [home.slug, launching.slug].sort())
    assert.equal(consoleMenu.add, true, "Add a project is in the switcher")
    assert.equal(consoleMenu.actions, 0, "no project is in view on the Console, so none is acted on")

    // A PROJECT FROM THE DROPDOWN: its board, remembered, and its row leads with All projects.
    await page.click(`[data-project-crumb-option="${launching.slug}"]`)
    await landsOn(page, `/project/${launching.slug}`)
    await page.waitForSelector(ALL_PROJECTS)
    assert.equal(await page.$eval(ALL_PROJECTS, (a) => a.getAttribute("href")), "/console")
    assert.equal(await remembered(page), launching.slug)
    await openCrumb(page)
    const boardActions = await page.$$eval("[data-project-crumb-action]", (rows) => rows.map((r) => r.getAttribute("data-project-crumb-action")))
    assert.ok(["icon", "rename", "delete"].every((a) => boardActions.includes(a)), `the project in view is acted on (${boardActions})`)
    await page.keyboard.press("Escape")

    // A bare `/` in a new tab opens the project last shown.
    const other = await open()
    await other.goto(`${baseUrl}/`, { waitUntil: "networkidle2" })
    await landsOn(other, `/project/${launching.slug}`)
    await other.close()

    // ⌘-click on All projects opens the Console in a new tab and leaves this one where it is.
    const before = new Set(browser.targets())
    await page.keyboard.down("Meta")
    await page.click(ALL_PROJECTS)
    await page.keyboard.up("Meta")
    const target = await browser.waitForTarget((t) => t.type() === "page" && !before.has(t), { timeout: 10_000 })
    const opened = (await target.page())!
    opened.on("pageerror", (e) => errors.push(String(e)))
    await landsOn(opened, "/console")
    assert.equal(await at(page), `/project/${launching.slug}`, "a ⌘-click does not navigate the tab it was made in")
    // The new tab's Console is now the board this browser last showed, so it is where `/` goes next.
    assert.equal(await remembered(opened), "@console")
    await opened.close()

    // THE LAUNCHER'S OFFER stays on `/` with the dialog over the welcome page; "Not now" forwards.
    const offer = await open()
    await offer.goto(`${baseUrl}/?add=${encodeURIComponent(addDir!)}`, { waitUntil: "networkidle2" })
    await offer.waitForFunction(() => document.querySelector('[role="dialog"]')?.textContent?.includes("Add this folder as a project?"), { timeout: 15_000 })
    assert.equal(await at(offer), "/", "the offer is read and stripped, and not forwarded")
    assert.notEqual(await offer.$("[data-welcome-page]"), null)
    const offerRail = await offer.evaluate(() => document.querySelector('nav[aria-label="Projects"]')?.getBoundingClientRect().width ?? 0)
    assert.equal(offerRail, 0, "no rail beside the welcome page")
    await offer.evaluate(() => ([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === "Not now") as HTMLButtonElement).click())
    await landsOn(offer, "/console")
    await offer.close()

    // THE SERVER'S UNKNOWN PROJECT: a toast says so, and `/` forwards as usual.
    const unknown = await open()
    await unknown.goto(`${baseUrl}/?unknown=nope`, { waitUntil: "networkidle2" })
    await landsOn(unknown, "/console")
    await unknown.waitForFunction(() => document.body.textContent?.includes("No project named nope"), { timeout: 5_000 })
    await unknown.close()

    // ADD ANOTHER PROJECT. The Console lists the projects the server has opened, and a test stack opens one
    // on its first read.
    added = (await api.mutate("projectAdd", { path: addDir })) as Project
    await createRpcClient(`${baseUrl}/`, added.id).query("board")

    // THE FIRST TASK, sent from the Console's box to the project its chip names: it lands there and nowhere
    // else, and the Console becomes the sidebar and the pane, and stays so through a reload.
    await page.click(ALL_PROJECTS)
    await landsOn(page, "/console")
    await page.waitForSelector("[data-composer-box] [data-console-project-chip]")
    const firstTask = await page.evaluate(() => {
      const box = document.querySelector("[data-composer-box]")!.getBoundingClientRect()
      return {
        sidebar: document.querySelector("[data-console-sidebar]") !== null,
        heading: [...document.querySelectorAll("h2")].some((h) => h.textContent === "What should the agent do?"),
        centerOffset: (box.left + box.right) / 2 - innerWidth / 2,
        crumbLeads: document.querySelector("[data-status-row]")!.querySelector("[data-project-crumb]") !== null,
        chipInRow: document.querySelector("[data-status-row] [data-console-project-chip]") !== null,
      }
    })
    assert.equal(firstTask.sidebar, false, "no sidebar on a Console with no thread")
    assert.equal(firstTask.heading, true)
    assert.ok(Math.abs(firstTask.centerOffset) < 1, `the prompt box stands in the middle of the page (off by ${firstTask.centerOffset})`)
    assert.deepEqual([firstTask.crumbLeads, firstTask.chipInRow], [true, false])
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

    // RENAME THE PROJECT IN VIEW from its dropdown: the address follows it to the new slug.
    await page.goto(`${baseUrl}/project/${added.slug}`, { waitUntil: "networkidle2" })
    await openCrumb(page)
    await page.click('[data-project-crumb-action="rename"]')
    await page.waitForSelector('input[aria-label="Project name"]')
    // The field opens with the name selected (RenameProjectDialog), so typing replaces it.
    await page.keyboard.type("renamed by e2e")
    await page.keyboard.press("Enter")
    await landsOn(page, "/project/renamed-by-e2e")
    const renamed = ((await api.query("projectsList")) as Project[]).find((p) => p.id === added!.id)
    assert.equal(renamed?.slug, "renamed-by-e2e")
    await page.waitForFunction(() => document.querySelector("[data-project-crumb]")?.textContent?.includes("renamed by e2e"), { timeout: 10_000 })

    // DELETE IT from its dropdown: the page goes to `/`, which forwards to All projects, since the project it
    // remembered is gone and two open projects remain.
    await openCrumb(page)
    await page.click('[data-project-crumb-action="delete"]')
    await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.textContent?.includes("Frizz forgets this project"), { timeout: 5_000 })
    await page.evaluate(() => (document.querySelector('[role="dialog"] input[type="checkbox"]') as HTMLInputElement).click())
    await page.evaluate(() => ([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === "Delete project and threads") as HTMLButtonElement).click())
    await landsOn(page, "/console")
    assert.equal(((await api.query("projectsList")) as Project[]).some((p) => p.id === added!.id), false, "the server forgot it")
    added = undefined

    // ONE PROJECT LEFT (only the built-in Home project): `/` is its board, and no All projects is drawn, since
    // the Console would only be Home's board again. Deleting Home is refused.
    await api.mutate("projectRemove", { id: launching.id })
    await assert.rejects(() => api.mutate("projectRemove", { id: home.id }), /built-in/i)
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: "networkidle2" })
      await landsOn(page, `/project/${home.slug}`)
      await page.waitForSelector(CRUMB)
      assert.equal(await page.$(ALL_PROJECTS), null, "one project: no All projects")
      await openCrumb(page)
      assert.equal(await page.$("[data-project-crumb-all-projects]"), null)
      assert.equal(await page.$('[data-project-crumb-action="delete"]'), null, "Home cannot be deleted")
      await page.keyboard.press("Escape")
    } finally {
      await api.mutate("projectAdd", { path: launching.path })
    }

    assert.deepEqual(errors, [])
  } finally {
    if (added) await api.mutate("projectRemove", { id: added.id, deleteData: true }).catch(() => {})
    await browser.close()
  }
})

test("the rail's top button is All projects, and a right-click on a square is the project's menu", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const launching = ((await api.query("projectsList")) as Project[]).find((p) => p.slug !== "home")!
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    await api.mutate("settingsSet", { ...settings, projectRail: true })
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(`${baseUrl}/project/${launching.slug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-rail-all-projects]")
    assert.equal(await page.$eval("[data-rail-all-projects]", (a) => a.getAttribute("href")), "/console")
    assert.equal(await page.$eval("[data-rail-all-projects]", (a) => a.getAttribute("aria-current")), null, "not the page on a board")

    // A right-click on a square opens that project's menu where the pointer is, and Escape closes it.
    const square = await page.$(`nav[aria-label="Projects"] a[href="/project/${launching.slug}"]`)
    assert.ok(square)
    const box = (await square.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" })
    await page.waitForFunction(() => [...document.querySelectorAll('[role="menuitem"]')].some((i) => i.textContent?.includes("Rename…")), { timeout: 5_000 })
    const items = await page.$$eval('[role="menuitem"]', (rows) => rows.map((r) => r.textContent?.trim()))
    assert.ok(items.includes("Choose an icon…") && items.includes("Delete project…"), `the project's menu (${items})`)
    assert.deepEqual(items.slice(0, 2), ["Open in a new tab", "Copy link"], "the browser's two link rows lead it")
    assert.equal(await at(page), `/project/${launching.slug}`, "a right-click does not navigate")
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => document.querySelector('[role="menu"]') === null, { timeout: 5_000 })

    // Its link rows do what the browser's own menu would have: copy the project's address, open it in a tab.
    const address = `${baseUrl}/project/${launching.slug}`
    await browser.defaultBrowserContext().overridePermissions(baseUrl!, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"])
    const chooseRow = async (label: string) => {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" })
      await page.waitForFunction((l) => [...document.querySelectorAll('[role="menuitem"]')].some((i) => i.textContent?.trim() === l), { timeout: 5_000 }, label)
      await page.$$eval('[role="menuitem"]', (rows, l) => (rows.find((r) => r.textContent?.trim() === l) as HTMLElement).click(), label)
    }
    await chooseRow("Copy link")
    await page.waitForFunction(() => document.body.textContent?.includes("Link copied"), { timeout: 5_000 })
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), address, "the copied address")
    const opened = browser.waitForTarget((t) => t !== page.target() && t.url() === address, { timeout: 5_000 })
    await chooseRow("Open in a new tab")
    await (await (await opened).page())?.close()
    assert.equal(await at(page), `/project/${launching.slug}`, "the tab it opened from stays put")

    await page.click("[data-rail-all-projects]")
    await landsOn(page, "/console")
    await page.waitForFunction(() => document.querySelector("[data-rail-all-projects]")?.getAttribute("aria-current") === "page", { timeout: 5_000 })
    assert.deepEqual(errors, [])
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

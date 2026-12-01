import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import type { Page } from "puppeteer"

// Opt-in like the other *.e2e.test.ts here, and against a REAL Frizz: the add lands in the stack's registry
// and the page has to arrive on the new project's board. `scripts/adhoc-stack.mjs` builds one:
//   nub scripts/adhoc-stack.mjs --port=47713 --project=/abs/a --also-project=/abs/b > stack.log 2>&1 &
//   FRIZZ_PHONE_ADD_PROJECT_E2E_URL=http://127.0.0.1:47713 nub run test \
//     packages/web/src/components/phoneAddProject.e2e.test.ts
// It writes throwaway folders into the stack's home and registers them; point it at a disposable stack.
const baseUrl = process.env.FRIZZ_PHONE_ADD_PROJECT_E2E_URL

// "ADD A PROJECT" ON A PHONE. It was desktop-only until 2026-11-30 (39db08a6: adding meant a native picker on
// the computer running Frizz). Both phone lists draw the row, the Projects page on `/` and the board's
// Projects tab, and on a touch screen it opens the folder browser without asking for the picker
// (AddProjectDialog useAddProject): a phone is never the computer the panel would open on. A folder is
// reached by tapping, not by typing its path (maintainer 2026-11-30: "typing out a full path is not a good
// experience"). The browser opens IN the list, in the projects' place under the row, not as a dialog over
// the page (2026-12-01): the tab bar stays live, and the row closes it again.
//
// The picker's procedures are answered HERE, in the page: the stack is this machine's loopback, and a real
// answer would be a native panel on the screen of whoever runs the test.

/** Every picker request the page makes, answered as the server answers a page on another machine. */
async function answerPicker(page: Page, options: { hold?: boolean } = {}) {
  const asked: string[] = []
  const held: Array<{ respond: (body: unknown) => void }> = []
  await page.setRequestInterception(true)
  page.on("request", (request) => {
    const procedure = /\/rpc\/(projectPick(?:Warm)?)(?:\?|$)/u.exec(request.url())?.[1]
    if (!procedure) return void request.continue()
    asked.push(procedure)
    const respond = (result: unknown) => void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ result }) })
    if (procedure === "projectPick" && options.hold) return void held.push({ respond })
    respond(procedure === "projectPick" ? { kind: "unavailable", reason: "The folder picker opens on the computer running Frizz" } : { warming: false })
  })
  return { asked, held }
}

test("a phone adds projects by tapping through folders and suggestions, and lands on each board", {
  skip: !baseUrl,
  timeout: 240_000,
}, async () => {
  // The fixture goes in the stack's home, where "Browse folders" starts. A name of its own each run: a
  // folder named like one an earlier run registered gets a longer slug.
  const headers = { origin: baseUrl!, "content-type": "application/json" }
  const home = ((await (await fetch(`${baseUrl}/_frizz/rpc/projectFolders?input=${encodeURIComponent("{}")}`, { headers })).json()) as { result: { path: string } }).result.path
  const run = Math.random().toString(36).slice(2, 8)
  const root = `code-${run}`
  const [alpha, beta, gamma, plain, nested] = ["alpha", "beta", "gamma", "plain", "nested"].map((name) => `${name}-${run}`) as [string, string, string, string, string]
  const dir = (...parts: string[]) => join(home, root, ...parts)
  for (const repo of [alpha, beta, gamma]) {
    execFileSync("git", ["init", "-q", dir(repo)])
    writeFileSync(join(dir(repo), "README.md"), repo)
  }
  mkdirSync(dir(plain))
  mkdirSync(dir(nested, "deep"), { recursive: true })

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const { asked } = await answerPicker(page)
    const dialog = "[data-inline-folder-browser]"
    const field = `${dialog} input`
    const row = (name: string) => `${dialog} [data-folder-row="${name}"]`
    const shown = () => page.$$eval(`${dialog} [data-folder-row]`, (rows) => rows.map((row) => row.getAttribute("data-folder-row")))
    // The visible list's own add row: the board keeps its Projects tab mounted, so `/`'s and the tab's can
    // both be in the document while one of them is hidden.
    const addRow = "[data-mobile-add-project]:not(.hidden *)"
    const open = async () => {
      await page.tap(addRow)
      await page.waitForSelector(`${dialog} [data-folder-list]`, { timeout: 5_000 }).catch(() => assert.fail(`no browser opened at ${page.url()}`))
      // It rises into place, so it is measured once it has come to rest.
      await page.waitForFunction(() => document.querySelector('[data-mobile-list-pane="browser"]')!.getAnimations().length === 0)
    }
    const closed = async (why: string) => {
      await page.waitForFunction((selector) => document.querySelector(selector) === null, { timeout: 5_000 }, dialog).catch(() => assert.fail(why))
    }
    const tapRow = async (name: string) => {
      await page.waitForSelector(row(name), { timeout: 10_000 }).catch(async () => assert.fail(`no row ${name}, rows ${JSON.stringify(await shown())}`))
      await page.tap(row(name))
    }
    // With nothing to suggest the browser opens on the home folder, so there is no row into it to tap.
    const browseInto = async (...names: string[]) => {
      await page.waitForSelector(`${dialog} [data-folder-browse], ${dialog} [data-folder-back]`, { timeout: 10_000 })
      if (await page.$(`${dialog} [data-folder-browse]`)) await page.tap(`${dialog} [data-folder-browse]`)
      for (const name of names) await tapRow(name)
    }
    // A tap into a folder asks the server for it: its rows are read once its name heads the list.
    const inFolder = async (display: string) => {
      await page.waitForFunction((selector, display) => document.querySelector(selector)?.textContent === display && !document.querySelector("[data-folder-loading]"), { timeout: 10_000 }, `${dialog} [data-folder-back]`, display)
        .catch(async () => assert.fail(`never reached ${display}, at ${page.url()}: ${await page.evaluate((selector) => document.querySelector(selector)?.textContent ?? "no dialog", dialog)}`))
    }
    const landedOn = async (name: string) => {
      await page.waitForFunction((slug) => location.pathname === `/project/${slug}`, { timeout: 15_000 }, name)
        .catch(() => assert.fail(`did not land on ${name}, at ${page.url()}`))
      await page.waitForSelector("[data-mobile-board]", { timeout: 15_000 })
      await closed("the browser closed behind the navigation")
    }
    const projectsTab = async () => {
      await page.tap('[data-mobile-tab="projects"]')
      await page.waitForSelector("[data-mobile-board-list] [data-mobile-add-project]", { timeout: 10_000 })
    }

    // The Projects page on `/`: the row heads the list, above All projects.
    await page.goto(`${baseUrl}/?home=projects`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-projects-page] [data-mobile-add-project]", { timeout: 30_000 })
    const order = await page.$$eval("[data-mobile-add-project], [data-mobile-console-row], [data-mobile-project-row]", (rows) => rows.map((row) => row.hasAttribute("data-mobile-add-project") ? "add" : "row"))
    assert.equal(order[0], "add", "Add a project is the first row")
    await open()
    // The browser opens on suggestions when there are any, and on the home folder when there are none, as
    // on a fresh stack. Neither has an add row: a row is the answer to suggestions, and home is a built-in
    // project already, which the row there could only open (2026-12-01).
    await page.waitForSelector(`${dialog} [data-folder-browse], ${dialog} [data-folder-back]`, { timeout: 10_000 })
    const suggested = (await page.$(`${dialog} [data-folder-browse]`)) !== null
    const shape = await page.$eval(dialog, (box) => {
      const input = box.querySelector("input")!
      const add = document.querySelector<HTMLElement>("[data-mobile-add-project]")!
      return {
        font: parseFloat(getComputedStyle(input).fontSize),
        attributes: [input.getAttribute("autocapitalize"), input.getAttribute("autocorrect"), input.getAttribute("spellcheck"), input.getAttribute("enterkeyhint")],
        dialogs: document.querySelectorAll('[role="dialog"]').length,
        projects: document.querySelectorAll("[data-mobile-project-row]:not(.hidden *)").length,
        expanded: add.getAttribute("aria-expanded"),
        // The row it opened from heads it, and the field sits right under that row.
        under: Math.round(input.getBoundingClientRect().top - add.getBoundingClientRect().bottom),
        adds: box.querySelectorAll("[data-folder-add]").length,
        rowHeight: box.querySelector("[data-folder-browse], [data-folder-back]")!.getBoundingClientRect().height,
        focused: document.activeElement === input,
        text: document.body.textContent ?? "",
        // Only the folders scroll: the row sticks under the page's header, and the field, the way back and
        // the add row stick right under it.
        sticky: [getComputedStyle(add).position, getComputedStyle(box.querySelector("[data-folder-browser-head]")!).position],
        stacked: parseFloat(getComputedStyle(box.querySelector("[data-folder-browser-head]")!).top) - parseFloat(getComputedStyle(add).top) - add.getBoundingClientRect().height,
        foldersInHead: box.querySelectorAll("[data-folder-browser-head] [data-folder-row]").length,
      }
    })
    // No keyboard until the field is asked for: the rows are the quick way under a finger.
    assert.equal(shape.focused, false, "the field waits for a tap")
    assert.ok(shape.font >= 16, `iOS zooms into a field under 16px (${shape.font}px)`)
    assert.deepEqual(shape.attributes, ["off", "off", "false", "go"], "a path is not prose")
    assert.equal(shape.dialogs, 0, "nothing opens over the page")
    assert.equal(shape.projects, 0, "the browser takes the projects' place")
    assert.equal(shape.expanded, "true", "the row says it is open")
    assert.ok(shape.under >= 0 && shape.under <= 8, `the field sits under the row (${shape.under}px)`)
    assert.ok(!/\bCancel\b/.test(shape.text), "the row closes it; there is no Cancel")
    assert.equal(shape.adds, 0, "no add row on the suggestions or on home")
    assert.ok(shape.rowHeight >= 48, `rows are finger targets (${shape.rowHeight}px)`)
    assert.deepEqual(shape.sticky, ["sticky", "sticky"], "the add row and the browser's head stay put")
    assert.equal(shape.stacked, 0, "the head sticks right under the add row")
    assert.equal(shape.foldersInHead, 0, "the folders scroll under the head")

    await browseInto()
    await inFolder("~")
    assert.equal(await page.$$eval(`${dialog} [data-folder-add]`, (rows) => rows.length), 0, "home offers no add")

    // Browse folders → the fixture's folder → a repository: a tap on a folder goes in, a tap on a repo adds it.
    // Back to the suggestions, where there are any; with none, home is where the browser opened.
    if (suggested) await page.tap(`${dialog} [data-folder-back]`)
    await browseInto(root)
    await inFolder(`~/${root}`)
    assert.deepEqual(await shown(), [alpha, beta, gamma, nested, plain], "subfolders by name")
    const marks = await page.$$eval(`${dialog} [data-folder-row]`, (rows) => rows.map((row) => row.querySelector("svg.text-accent") !== null))
    assert.deepEqual(marks, [true, true, true, false, false], "a repository is added, a folder is gone into")
    await tapRow(alpha)
    await landedOn(alpha)

    // The board's Projects tab: the same row. The repos beside the one just added are suggested now, under
    // the folder they sit in, and a search narrows them.
    await projectsTab()
    await open()
    await page.waitForSelector(row(beta), { timeout: 10_000 })
    assert.equal(await page.$eval(row(beta), (button) => button.textContent), `${beta}~/${root}`, "a suggestion names where it is")
    await page.tap(field)
    // The run's suffix is random, so the search is a whole prefix no other fixture's name holds.
    await page.type(field, `GAMMA-`)
    await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 1, {}, `${dialog} [data-folder-row]`)
    assert.deepEqual(await shown(), [gamma], "the field narrows the suggestions")
    // The tab bar stays live with it open, and a tab away and back finds it as it was left.
    await page.tap('[data-mobile-tab="queue"]')
    await page.waitForFunction(() => document.querySelector('[data-mobile-tab="queue"]')?.getAttribute("aria-current") === "page", { timeout: 5_000 })
      .catch(() => assert.fail("the Queue tab did not answer with the browser open"))
    await page.tap('[data-mobile-tab="projects"]')
    await page.waitForSelector(`${dialog} input`, { visible: true, timeout: 5_000 })
    assert.equal(await page.$eval(field, (input) => (input as HTMLInputElement).value), "GAMMA-", "the search survives a tab away")
    assert.deepEqual(await shown(), [gamma], "and so does what it narrowed")
    await page.$eval(field, (input) => { (input as HTMLInputElement).select() })
    await page.keyboard.press("Backspace")
    await tapRow(beta)
    await landedOn(beta)

    // A plain folder is a project of its own: go in, and add it from the footer. Back undoes a step in.
    await projectsTab()
    await open()
    await browseInto(root, nested)
    await inFolder(`~/${root}/${nested}`)
    assert.deepEqual(await shown(), ["deep"])
    // A folder with nothing in it says so, rather than drawing nothing.
    await tapRow("deep")
    await inFolder(`~/${root}/${nested}/deep`)
    assert.equal(await page.$eval(`${dialog} [data-folder-empty]`, (line) => line.textContent), "No folders in here")
    await page.tap(`${dialog} [data-folder-back]`)
    await inFolder(`~/${root}/${nested}`)
    await page.tap(`${dialog} [data-folder-back]`)
    await inFolder(`~/${root}`)
    await tapRow(plain)
    await page.waitForFunction((selector, label) => document.querySelector(selector)?.textContent === label, { timeout: 10_000 }, `${dialog} [data-folder-add]`, `Add ${plain}`)
      .catch(() => assert.fail("no row adds the folder shown"))
    const addHeight = await page.$eval(`${dialog} [data-folder-add]`, (button) => button.getBoundingClientRect().height)
    assert.ok(addHeight >= 44, `the add row is a 44px target (${addHeight}px)`)
    await page.tap(`${dialog} [data-folder-add]`)
    await landedOn(plain)

    // A path typed in lists the folder it names, and a missing one says so. A project already added opens.
    await projectsTab()
    await open()
    await page.tap(field)
    await page.type(field, `~/${root}/nope/`)
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent?.includes("No folder at"), { timeout: 10_000 }, dialog)
      .catch(() => assert.fail("a missing folder showed no error"))
    await page.$eval(field, (input) => { (input as HTMLInputElement).select() })
    await page.type(field, `~/${root}/`)
    await page.waitForFunction((selector) => document.querySelector(selector)?.querySelector("svg.lucide-check") !== null, { timeout: 10_000 }, row(alpha))
      .catch(() => assert.fail("the project already added is not marked"))
    await page.tap(row(alpha))
    await landedOn(alpha)
    await projectsTab()
    assert.equal((await page.$$(`[data-mobile-board-list] [data-mobile-project-row="${alpha}"]`)).length, 1, "one row for a folder added twice")

    // Closed without adding, it opens again afresh: on the suggestions, with the field empty, not on the folder
    // and the search it was left at, which left no quick way back to the top (2026-12-02).
    await open()
    await browseInto(root)
    await inFolder(`~/${root}`)
    await page.tap(field)
    await page.type(field, "ALPHA-")
    await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 1, {}, `${dialog} [data-folder-row]`)
    await page.tap(addRow)
    await closed("the row did not close the browser")
    await open()
    await page.waitForSelector(`${dialog} [data-folder-browse]`, { timeout: 10_000 }).catch(() => assert.fail("it did not open on the suggestions"))
    assert.equal(await page.$eval(field, (input) => (input as HTMLInputElement).value), "", "the search is gone")
    assert.equal(await page.$(`${dialog} [data-folder-back]`), null, "no way back: nothing was gone into")
    await page.tap(addRow)
    await closed("the row did not close the browser")

    // The row it opened from closes it, and nothing was added: the projects come back under it.
    const before = (await page.$$("[data-mobile-board-list] [data-mobile-project-row]")).length
    await open()
    await page.tap(addRow)
    await closed("the row did not close the browser")
    await page.waitForFunction((count) => document.querySelectorAll("[data-mobile-board-list] [data-mobile-project-row]").length === count, { timeout: 5_000 }, before)
      .catch(() => assert.fail("the projects did not come back"))
    assert.equal(await page.$eval(addRow, (button) => button.getAttribute("aria-expanded")), "false")

    // The rise plays once per swap. The board hides the Projects tab with display:none, which restarts any
    // animation still on it when it shows again, so a later visit must find the list still: one pane, nothing
    // animating. A swap cut short by leaving the tab mid-way must not leave the old pane behind either.
    const settledOnReturn = async (what: string) => {
      await page.tap('[data-mobile-tab="queue"]')
      await new Promise((resolve) => setTimeout(resolve, 600))
      await page.tap('[data-mobile-tab="projects"]')
      const panes = await page.$$eval("[data-mobile-board-list] [data-mobile-list-pane]", (all) =>
        all.map((pane) => ({ name: pane.getAttribute("data-mobile-list-pane"), animating: pane.getAnimations().length })))
      assert.deepEqual(panes, [{ name: "projects", animating: 0 }], what)
    }
    await new Promise((resolve) => setTimeout(resolve, 600))
    await settledOnReturn("a later visit to the tab replays nothing")
    await open()
    await page.tap(addRow)
    await page.tap('[data-mobile-tab="queue"]')
    await settledOnReturn("a swap cut short by leaving the tab leaves no pane behind")

    assert.deepEqual(asked.filter((procedure) => procedure === "projectPick"), [], "a finger never asks for the native panel")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
    rmSync(join(home, root), { recursive: true, force: true })
  }
})

// A TABLET gets the grid, and the launcher's `?add=` asks about its one folder there. It asks once: after Not
// now, the Add tile browses as it does with no offer, where it used to ask about that folder again until a
// reload (colinhacks/frizz#101 review).
test("a tablet answers the launcher's folder once, and then the Add tile browses", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const headers = { origin: baseUrl!, "content-type": "application/json" }
  const home = ((await (await fetch(`${baseUrl}/_frizz/rpc/projectFolders?input=${encodeURIComponent("{}")}`, { headers })).json()) as { result: { path: string } }).result.path
  const offered = join(home, `offered-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(offered)
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 820, height: 1180, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const { asked } = await answerPicker(page)
    const dialog = '[role="dialog"]'
    await page.goto(`${baseUrl}/?add=${encodeURIComponent(offered)}`, { waitUntil: "networkidle2" })
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent?.includes("Add this folder as a project?"), { timeout: 30_000 }, dialog)
      .catch(() => assert.fail(`the launcher's folder was not offered, at ${page.url()}`))
    await page.tap(`${dialog} footer button::-p-text(Not now)`)
    await page.waitForFunction((selector) => document.querySelector(selector) === null, { timeout: 5_000 }, dialog)
    await page.tap("[data-home-add]")
    await page.waitForSelector(`${dialog} [data-folder-list]`, { timeout: 5_000 })
      .catch(async () => assert.fail(`the Add tile opened ${await page.evaluate((selector) => document.querySelector(selector)?.textContent ?? "nothing", dialog)}`))
    assert.deepEqual(asked.filter((procedure) => procedure === "projectPick"), [], "a finger never asks for the native panel")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
    rmSync(offered, { recursive: true, force: true })
  }
})

// A phone-sized WINDOW on the Frizz machine draws the same list, under a mouse. The panel would open in front
// of it, so it is asked for first, as the rail and the grid ask: the row says it is out and takes no second
// press, and a machine with no panel answers with the folder browser in the list, its field ready to type
// into, and Escape closes it.
test("a mouse in a phone-sized window asks for the folder panel first, and waits on it", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 })
    const { asked, held } = await answerPicker(page, { hold: true })
    await page.goto(`${baseUrl}/?home=projects`, { waitUntil: "networkidle2" })
    const row = "[data-mobile-projects-page] [data-mobile-add-project]"
    await page.waitForSelector(row, { timeout: 30_000 })
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), false, "a mouse")
    await page.click(row)
    await page.waitForFunction((selector) => {
      const button = document.querySelector<HTMLButtonElement>(selector)
      return button?.disabled && button.textContent?.includes("Choosing a folder…")
    }, { timeout: 5_000 }, row).catch(() => assert.fail("the row did not say the panel was out"))
    assert.equal(await page.$('[role="dialog"]'), null, "no dialog while the panel is out")
    assert.equal(held.length, 1, "one press, one panel")
    held[0]!.respond({ kind: "unavailable", reason: "The folder picker opens on the computer running Frizz" })
    await page.waitForFunction(() => document.activeElement === document.querySelector("[data-inline-folder-browser] input"), { timeout: 5_000 })
      .catch(() => assert.fail("no folder browser, with its field focused, once the panel was refused"))
    assert.equal(await page.$eval(row, (button) => (button as HTMLButtonElement).disabled), false, "the row is live again")
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => document.querySelector("[data-inline-folder-browser]") === null, { timeout: 5_000 })
      .catch(() => assert.fail("Escape did not close the browser"))
    assert.ok(asked.includes("projectPick"), "the press asked for the panel")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
  }
})

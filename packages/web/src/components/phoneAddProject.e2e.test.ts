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
// experience").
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
    const dialog = '[role="dialog"]'
    const field = `${dialog} input`
    const row = (name: string) => `${dialog} [data-folder-row="${name}"]`
    const shown = () => page.$$eval(`${dialog} [data-folder-row]`, (rows) => rows.map((row) => row.getAttribute("data-folder-row")))
    const open = async () => {
      await page.tap("[data-mobile-add-project]")
      await page.waitForSelector(`${dialog} [data-folder-list]`, { timeout: 5_000 }).catch(() => assert.fail(`no dialog opened at ${page.url()}`))
      // The dialog pops in on a transform, so it is measured once it has come to rest.
      await page.waitForFunction((selector) => document.querySelector(selector)!.getAnimations().length === 0, {}, dialog)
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
      await page.waitForFunction((selector, display) => document.querySelector(selector)?.textContent === display && !document.querySelector(".animate-spin"), { timeout: 10_000 }, `${dialog} [data-folder-back]`, display)
        .catch(async () => assert.fail(`never reached ${display}, at ${page.url()}: ${await page.evaluate((selector) => document.querySelector(selector)?.textContent ?? "no dialog", dialog)}`))
    }
    const landedOn = async (name: string) => {
      await page.waitForFunction((slug) => location.pathname === `/project/${slug}`, { timeout: 15_000 }, name)
        .catch(() => assert.fail(`did not land on ${name}, at ${page.url()}`))
      await page.waitForSelector("[data-mobile-board]", { timeout: 15_000 })
      assert.equal(await page.$(dialog), null, "the dialog closed behind the navigation")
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
    // on a fresh stack. The home folder's footer adds it; suggestions have no footer, a row is the answer.
    await page.waitForSelector(`${dialog} [data-folder-browse], ${dialog} [data-folder-back]`, { timeout: 10_000 })
    const suggested = (await page.$(`${dialog} [data-folder-browse]`)) !== null
    const shape = await page.$eval(dialog, (box) => {
      const input = box.querySelector("input")!
      const close = box.querySelector<HTMLElement>('button[aria-label="Close"]')!
      const r = close.getBoundingClientRect()
      const at = (dx: number, dy: number) => document.elementFromPoint(r.left + r.width / 2 + dx, r.top + r.height / 2 + dy)?.closest("button") === close
      return {
        font: parseFloat(getComputedStyle(input).fontSize),
        attributes: [input.getAttribute("autocapitalize"), input.getAttribute("autocorrect"), input.getAttribute("spellcheck"), input.getAttribute("enterkeyhint")],
        top: box.getBoundingClientRect().top,
        bottom: box.getBoundingClientRect().bottom,
        visible: window.visualViewport!.height,
        closeHits: [at(-18, 0), at(18, 0), at(0, -18), at(0, 18)],
        footer: box.querySelectorAll("footer button").length,
        rowHeight: box.querySelector("[data-folder-browse], [data-folder-back]")!.getBoundingClientRect().height,
        focused: document.activeElement === input,
      }
    })
    // No keyboard until the field is asked for: the rows are the quick way under a finger.
    assert.equal(shape.focused, false, "the field waits for a tap")
    assert.ok(shape.font >= 16, `iOS zooms into a field under 16px (${shape.font}px)`)
    assert.deepEqual(shape.attributes, ["off", "off", "false", "go"], "a path is not prose")
    // It hangs from the top and fills what the visual viewport leaves, which the keyboard takes from.
    assert.ok(shape.top < 40 && Math.abs(shape.bottom - (shape.visible - 12)) <= 1, `the dialog spans ${shape.top}-${shape.bottom}px of ${shape.visible}px`)
    assert.deepEqual(shape.closeHits, [true, true, true, true], "the × is a 44px target")
    assert.equal(shape.footer, suggested ? 0 : 1, "a footer only where a folder is shown")
    assert.ok(shape.rowHeight >= 48, `rows are finger targets (${shape.rowHeight}px)`)

    // Browse folders → the fixture's folder → a repository: a tap on a folder goes in, a tap on a repo adds it.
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
    await page.tap(`${dialog} [data-folder-back]`)
    await inFolder(`~/${root}`)
    await tapRow(plain)
    await page.waitForFunction((selector, label) => document.querySelector(selector)?.textContent === label, { timeout: 10_000 }, `${dialog} footer button`, `Add ${plain}`)
      .catch(() => assert.fail("the footer does not add the folder shown"))
    const footerHeight = await page.$eval(`${dialog} footer button`, (button) => button.getBoundingClientRect().height)
    assert.ok(footerHeight >= 44, `the footer's answer is a 44px target (${footerHeight}px)`)
    await page.tap(`${dialog} footer button`)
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

    // The × closes it, and nothing was added.
    await open()
    await page.tap(`${dialog} button[aria-label="Close"]`)
    await page.waitForFunction((selector) => document.querySelector(selector) === null, { timeout: 5_000 }, dialog)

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
// press, and a machine with no panel answers with the folder browser, its field ready to type into.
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
    await page.waitForFunction(() => document.activeElement === document.querySelector('[role="dialog"] input'), { timeout: 5_000 })
      .catch(() => assert.fail("no folder browser, with its field focused, once the panel was refused"))
    assert.equal(await page.$eval(row, (button) => (button as HTMLButtonElement).disabled), false, "the row is live again")
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => document.querySelector('[role="dialog"]') === null, { timeout: 5_000 })
    assert.ok(asked.includes("projectPick"), "the press asked for the panel")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
  }
})

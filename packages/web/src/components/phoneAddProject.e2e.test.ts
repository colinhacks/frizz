import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import type { Page } from "puppeteer"

// Opt-in like the other *.e2e.test.ts here, and against a REAL Frizz: the add lands in the stack's registry
// and the page has to arrive on the new project's board. `scripts/adhoc-stack.mjs` builds one:
//   nub scripts/adhoc-stack.mjs --port=47713 --project=/abs/a --also-project=/abs/b > stack.log 2>&1 &
//   FRIZZ_PHONE_ADD_PROJECT_E2E_URL=http://127.0.0.1:47713 nub run test \
//     packages/web/src/components/phoneAddProject.e2e.test.ts
// It registers throwaway folders in that stack; point it at a disposable one.
const baseUrl = process.env.FRIZZ_PHONE_ADD_PROJECT_E2E_URL

// "ADD A PROJECT" ON A PHONE. It was desktop-only until 2026-11-30 (39db08a6: adding meant a native picker on
// the computer running Frizz). Both phone lists draw the row, the Projects page on `/` and the board's
// Projects tab, and on a touch screen it opens the typed-path dialog without asking for the picker
// (AddProjectDialog useAddProject): a phone is never the computer the panel would open on.
//
// The picker's procedures are answered HERE, in the page: the stack is this machine's loopback, and a real
// answer would be a native panel on the screen of whoever runs the test.

const repo = (root: string, name: string, git = true) => {
  const dir = join(root, name)
  if (git) execFileSync("git", ["init", "-q", dir])
  else mkdirSync(dir)
  writeFileSync(join(dir, "README.md"), name)
  return dir
}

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

test("a phone adds a project from both lists by typing its folder, and lands on its board", {
  skip: !baseUrl,
  timeout: 180_000,
}, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "frizz-phone-add-"))
  // A name of its own each run: a folder named like one an earlier run registered gets a longer slug.
  const run = Math.random().toString(36).slice(2, 8)
  const [pageName, tabName, plainName] = ["page", "tab", "plain"].map((name) => `phone-add-${name}-${run}`)
  const fromPage = repo(scratch, pageName!)
  const fromTab = repo(scratch, tabName!)
  const plain = repo(scratch, plainName!, false)
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const { asked } = await answerPicker(page)
    const field = '[role="dialog"] input'
    const open = async () => {
      await page.tap("[data-mobile-add-project]")
      await page.waitForSelector(field, { timeout: 5_000 }).catch(() => assert.fail(`no dialog opened at ${page.url()}`))
      // The dialog pops in on a transform, so it is measured once it has come to rest.
      await page.waitForFunction(() => document.querySelector('[role="dialog"]')!.getAnimations().length === 0)
    }
    const type = async (dir: string) => {
      await page.$eval(field, (input) => { (input as HTMLInputElement).select() })
      await page.type(field, dir)
    }
    const landedOn = async (name: string) => {
      await page.waitForFunction((slug) => location.pathname === `/project/${slug}`, { timeout: 15_000 }, name)
        .catch(() => assert.fail(`did not land on ${name}, at ${page.url()}`))
      await page.waitForSelector("[data-mobile-board]", { timeout: 15_000 })
      assert.equal(await page.$('[role="dialog"]'), null, "the dialog closed behind the navigation")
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
    const shape = await page.$eval(field, (input) => {
      const dialog = input.closest('[role="dialog"]')!
      const close = dialog.querySelector<HTMLElement>('button[aria-label="Close"]')!
      const r = close.getBoundingClientRect()
      const at = (dx: number, dy: number) => document.elementFromPoint(r.left + r.width / 2 + dx, r.top + r.height / 2 + dy)?.closest("button") === close
      return {
        font: parseFloat(getComputedStyle(input).fontSize),
        attributes: [input.getAttribute("autocapitalize"), input.getAttribute("autocorrect"), input.getAttribute("spellcheck"), input.getAttribute("enterkeyhint")],
        dialogTop: dialog.getBoundingClientRect().top,
        dialogBottom: dialog.getBoundingClientRect().bottom,
        buttons: [...dialog.querySelectorAll("footer button")].map((b) => ({ label: b.textContent?.trim(), height: b.getBoundingClientRect().height })),
        closeHits: [at(-18, 0), at(18, 0), at(0, -18), at(0, 18)],
        text: dialog.textContent ?? "",
        focused: document.activeElement === input,
      }
    })
    assert.ok(shape.text.includes("Paste the folder you want a board for"), `a touch screen is told what to paste, with no picker to blame: ${shape.text}`)
    assert.equal(shape.focused, true, "the field has the focus, so the keyboard is up at once")
    assert.ok(shape.font >= 16, `iOS zooms into a field under 16px (${shape.font}px)`)
    assert.deepEqual(shape.attributes, ["off", "off", "false", "go"], "a path is not prose")
    // A 390x844 phone's keyboard and its bar take ~380px from the bottom: the whole dialog sits above them.
    assert.ok(shape.dialogTop < 40 && shape.dialogBottom <= 844 - 380, `the dialog spans ${shape.dialogTop}-${shape.dialogBottom}px, under the keyboard`)
    // ui/Dialog's ×, the way out, answers 18px from its centre under a finger; the footer holds only Add.
    assert.deepEqual(shape.closeHits, [true, true, true, true], "the × is a 44px target")
    assert.deepEqual(shape.buttons.map((b) => b.label), ["Add project"], "no Cancel beside the ×")
    assert.ok(shape.buttons.every((b) => b.height >= 44), `the footer's answers are 44px targets: ${JSON.stringify(shape.buttons)}`)
    await type(fromPage)
    await page.tap('[role="dialog"] button[type="submit"]')
    await landedOn(pageName!)

    // The board's Projects tab: the same row. A folder that is not there keeps the dialog open and says so,
    // and Enter submits.
    await projectsTab()
    await open()
    await type(join(scratch, "no-such-folder"))
    await page.keyboard.press("Enter")
    await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.textContent?.includes("No folder at"), { timeout: 10_000 })
      .catch(() => assert.fail("a missing folder showed no error"))
    await type(fromTab)
    await page.keyboard.press("Enter")
    await landedOn(tabName!)

    // A folder that is already a project opens its board, and the list still holds it once.
    await projectsTab()
    await open()
    await type(fromPage)
    await page.keyboard.press("Enter")
    await landedOn(pageName!)
    await projectsTab()
    assert.equal((await page.$$(`[data-mobile-board-list] [data-mobile-project-row="${pageName}"]`)).length, 1, "one row for a folder added twice")

    // A plain folder, not a repository, is a project of its own.
    await open()
    await type(plain)
    await page.keyboard.press("Enter")
    await landedOn(plainName!)

    // The × closes it, and nothing was added.
    await projectsTab()
    await open()
    await page.tap('[role="dialog"] button[aria-label="Close"]')
    await page.waitForFunction(() => document.querySelector('[role="dialog"]') === null, { timeout: 5_000 })

    assert.deepEqual(asked.filter((procedure) => procedure === "projectPick"), [], "a finger never asks for the native panel")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
    rmSync(scratch, { recursive: true, force: true })
  }
})

// A phone-sized WINDOW on the Frizz machine draws the same list, under a mouse. The panel would open in front
// of it, so it is asked for first, as the rail and the grid ask: the row says it is out and takes no second
// press, and a machine with no panel answers with the typed-path dialog and the reason.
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
    await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.textContent?.includes("The folder picker opens on the computer running Frizz. Paste the folder instead"), { timeout: 5_000 })
      .catch(() => assert.fail("no dialog, with the reason, once the panel was refused"))
    assert.equal(await page.$eval(row, (button) => (button as HTMLButtonElement).disabled), false, "the row is live again")
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => document.querySelector('[role="dialog"]') === null, { timeout: 5_000 })
    assert.ok(asked.includes("projectPick"), "the press asked for the panel")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
  }
})

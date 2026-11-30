import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

// Opt-in like the other *.e2e.test.ts here, and against a REAL Frizz: the add lands in the stack's registry
// and the page has to arrive on the new project's board. `scripts/adhoc-stack.mjs` builds one:
//   nub scripts/adhoc-stack.mjs --port=47713 --project=/abs/a --also-project=/abs/b > stack.log 2>&1 &
//   FRIZZ_PHONE_ADD_PROJECT_E2E_URL=http://127.0.0.1:47713 nub run test \
//     packages/web/src/components/phoneAddProject.e2e.test.ts
// It registers two throwaway repositories in that stack; point it at a disposable one.
const baseUrl = process.env.FRIZZ_PHONE_ADD_PROJECT_E2E_URL

// "ADD A PROJECT" ON A PHONE. It was desktop-only until 2026-11-30 (39db08a6: adding meant a native picker on
// the computer running Frizz). A phone is never that computer, and since 5a58f118 the server answers such a
// page `unavailable` with the reason, so the phone's row asks for the picker and opens the typed-path dialog,
// the rail's flow (MobileProjectRows MobileAddProjectRow). Both phone lists draw the row: the Projects page
// on `/` and the board's Projects tab.
//
// The picker's procedures are answered HERE, in the page, as the server answers a phone: the stack is this
// machine's loopback, and a real answer would be a native panel on the screen of whoever runs the test.
test("a phone adds a project from both lists by typing its folder, and lands on its board", {
  skip: !baseUrl,
  timeout: 120_000,
}, async () => {
  const reason = "The folder picker opens on the computer running Frizz"
  const scratch = mkdtempSync(join(tmpdir(), "frizz-phone-add-"))
  const repo = (name: string) => {
    const dir = join(scratch, name)
    execFileSync("git", ["init", "-q", dir])
    writeFileSync(join(dir, "README.md"), name)
    return dir
  }
  const fromPage = repo("phone-add-page")
  const fromTab = repo("phone-add-tab")
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    let hold = false
    const asked: string[] = []
    await page.setRequestInterception(true)
    page.on("request", (request) => {
      const procedure = /\/rpc\/(projectPick(?:Warm)?)(?:\?|$)/u.exec(request.url())?.[1]
      if (!procedure) return void request.continue()
      asked.push(procedure)
      if (procedure === "projectPick" && hold) return // a panel on a screen nobody is watching
      const result = procedure === "projectPick" ? { kind: "unavailable", reason } : { warming: false }
      void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ result }) })
    })
    const dialog = () => page.waitForSelector('[role="dialog"] input', { timeout: 5_000 })
    const addThrough = async (dir: string, submit: () => Promise<void>) => {
      await page.tap("[data-mobile-add-project]")
      await dialog().catch(() => assert.fail(`no dialog opened at ${page.url()}`))
      const field = await page.$eval('[role="dialog"] input', (input) => ({
        font: parseFloat(getComputedStyle(input).fontSize),
        autocapitalize: input.getAttribute("autocapitalize"),
        autocorrect: input.getAttribute("autocorrect"),
        spellcheck: input.getAttribute("spellcheck"),
        dialogBottom: input.closest('[role="dialog"]')!.getBoundingClientRect().bottom,
        cancel: [...input.closest('[role="dialog"]')!.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.getBoundingClientRect().height,
        text: input.closest('[role="dialog"]')!.textContent,
      }))
      assert.ok(field.text?.includes(`${reason}. Paste the folder instead`), "the dialog says why, and what to do")
      assert.ok(field.font >= 16, `iOS zooms into a field under 16px (${field.font}px)`)
      assert.deepEqual([field.autocapitalize, field.autocorrect, field.spellcheck], ["off", "off", "false"], "a path is not prose")
      // A 390x844 phone's keyboard and its bar take ~380px from the bottom: the whole dialog sits above them.
      assert.ok(field.dialogBottom <= 844 - 380, `the dialog ends at ${field.dialogBottom}px, under the keyboard`)
      assert.ok(field.cancel >= 44, `Cancel, the way out, is a ${field.cancel}px target`)
      await page.type('[role="dialog"] input', dir)
      await submit()
    }
    const landedOn = async (name: string) => {
      await page.waitForFunction((slug) => location.pathname === `/project/${slug}`, { timeout: 15_000 }, name)
        .catch(() => assert.fail(`did not land on ${name}, at ${page.url()}`))
      await page.waitForSelector("[data-mobile-board]", { timeout: 15_000 })
      assert.equal(await page.$('[role="dialog"]'), null, "the dialog closed behind the navigation")
    }

    // The Projects page on `/`: the row heads the list, above All projects.
    await page.goto(`${baseUrl}/?home=projects`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-projects-page] [data-mobile-add-project]", { timeout: 30_000 })
    const order = await page.$$eval("[data-mobile-add-project], [data-mobile-console-row], [data-mobile-project-row]", (rows) => rows.map((row) => row.hasAttribute("data-mobile-add-project") ? "add" : "row"))
    assert.equal(order[0], "add", "Add a project is the first row")
    await addThrough(fromPage, () => page.tap('[role="dialog"] button[type="submit"]'))
    await landedOn("phone-add-page")

    // The board's Projects tab: the same row, and Enter submits.
    await page.tap('[data-mobile-tab="projects"]')
    await page.waitForSelector('[data-mobile-board-list] [data-mobile-project-row="phone-add-page"]', { timeout: 10_000 })
    await addThrough(fromTab, () => page.keyboard.press("Enter"))
    await landedOn("phone-add-tab")
    await page.tap('[data-mobile-tab="projects"]')
    await page.waitForSelector('[data-mobile-project-row="phone-add-tab"]', { timeout: 10_000 })

    // A picker the server opened on a screen nobody is watching (an SSH port-forward is loopback at both
    // ends): the row says where it went and stays live, and a second tap asks for the folder.
    hold = true
    await page.goto(`${baseUrl}/?home=projects`, { waitUntil: "domcontentloaded" })
    await page.waitForSelector("[data-mobile-add-project]", { timeout: 30_000 })
    await page.tap("[data-mobile-add-project]")
    await page.waitForSelector("[data-mobile-add-project-hint]", { timeout: 5_000 })
    await page.tap("[data-mobile-add-project]")
    await dialog().catch(() => assert.fail("a second tap while the picker is out opened no dialog"))

    assert.ok(asked.includes("projectPick"), "each tap asked for the picker first")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
    rmSync(scratch, { recursive: true, force: true })
  }
})

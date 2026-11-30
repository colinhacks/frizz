import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { PICK_STALLED_MS } from "./MobileProjectRows.tsx"

// Opt-in like the other *.e2e.test.ts here, and against a REAL Frizz: the add lands in the stack's registry
// and the page has to arrive on the new project's board. `scripts/adhoc-stack.mjs` builds one:
//   nub scripts/adhoc-stack.mjs --port=47713 --project=/abs/a --also-project=/abs/b > stack.log 2>&1 &
//   FRIZZ_PHONE_ADD_PROJECT_E2E_URL=http://127.0.0.1:47713 nub run test \
//     packages/web/src/components/phoneAddProject.e2e.test.ts
// It registers two throwaway repositories in that stack; point it at a disposable one.
const baseUrl = process.env.FRIZZ_PHONE_ADD_PROJECT_E2E_URL

/** What the page waits for `unavailable`: a relay round trip from a phone, well under the threshold. */
const RELAY_ROUND_TRIP_MS = 300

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
  // Named per run: a stack keeps what an earlier run registered, and a second folder under a name it already
  // holds is given another slug, so a fixed name is only right on a stack's first run.
  const run = Date.now().toString(36)
  const pageName = `phone-add-page-${run}`
  const tabName = `phone-add-tab-${run}`
  const fromPage = repo(pageName)
  const fromTab = repo(tabName)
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
      // A relay's round trip, not an instant answer: the row must hold still for its length.
      const delay = procedure === "projectPick" ? RELAY_ROUND_TRIP_MS : 0
      setTimeout(() => void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ result }) }), delay)
    })
    // Records, from before the tap, whether the row ever said the picker went to the computer. A poll could
    // miss a swap that lasts one round trip; an observer sees every frame's DOM.
    const watchHint = () => page.evaluate(() => {
      const w = window as unknown as { __hintSeen?: boolean; __hintObserver?: MutationObserver }
      w.__hintObserver?.disconnect()
      w.__hintSeen = false
      const check = () => {
        const row = document.querySelector("[data-mobile-add-project]")
        if (row?.querySelector("[data-mobile-add-project-hint]") || row?.textContent?.includes("Choosing a folder")) w.__hintSeen = true
      }
      w.__hintObserver = new MutationObserver(check)
      w.__hintObserver.observe(document.body, { subtree: true, childList: true, characterData: true })
    })
    const hintSeen = () => page.evaluate(() => (window as unknown as { __hintSeen?: boolean }).__hintSeen === true)
    const dialog = () => page.waitForSelector('[role="dialog"] input', { timeout: 5_000 })
    const addThrough = async (dir: string, submit: () => Promise<void>) => {
      await watchHint()
      await page.tap("[data-mobile-add-project]")
      await dialog().catch(() => assert.fail(`no dialog opened at ${page.url()}`))
      // colinhacks/frizz#101 review: every tap from a real phone showed "Choosing a folder…" and "On the
      // computer running Frizz" for its round trip, though no panel opened anywhere.
      assert.equal(await hintSeen(), false, `an unavailable answer after ${RELAY_ROUND_TRIP_MS}ms still swapped the row to "Choosing a folder…"`)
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
    await landedOn(pageName)

    // The board's Projects tab: the same row, and Enter submits.
    await page.tap('[data-mobile-tab="projects"]')
    await page.waitForSelector(`[data-mobile-board-list] [data-mobile-project-row="${pageName}"]`, { timeout: 10_000 })
    await addThrough(fromTab, () => page.keyboard.press("Enter"))
    await landedOn(tabName)
    await page.tap('[data-mobile-tab="projects"]')
    await page.waitForSelector(`[data-mobile-project-row="${tabName}"]`, { timeout: 10_000 })

    // A picker the server opened on a screen nobody is watching (an SSH port-forward is loopback at both
    // ends): once it has been out past PICK_STALLED_MS the row says where it went, and a second tap asks
    // for the folder.
    hold = true
    await page.goto(`${baseUrl}/?home=projects`, { waitUntil: "domcontentloaded" })
    await page.waitForSelector("[data-mobile-add-project]", { timeout: 30_000 })
    const tapped = Date.now()
    await page.tap("[data-mobile-add-project]")
    await page.waitForSelector("[data-mobile-add-project-hint]", { timeout: 5_000 })
      .catch(() => assert.fail("a pick held open never said it went to the computer"))
    assert.ok(Date.now() - tapped >= PICK_STALLED_MS - 100, `the hint came after ${Date.now() - tapped}ms, before the pick had stalled`)
    await page.tap("[data-mobile-add-project]")
    await dialog().catch(() => assert.fail("a second tap while the picker is out opened no dialog"))

    assert.ok(asked.includes("projectPick"), "each tap asked for the picker first")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
    rmSync(scratch, { recursive: true, force: true })
  }
})

import assert from "node:assert/strict"
import test from "node:test"

// A PHONE RENAMES A PROJECT IN ITS SHEET (MobileProjectActionsSheet RenamePage). iOS raises the keyboard
// only for a focus made inside the tap, and the rename used to open the desktop's dialog after the sheet's
// history pop, so its field took the focus with no keyboard. So the one thing this pins is WHEN the field
// is focused: by the time the tap's click handler returns, with its text selected. Then the rename itself
// goes through, and the Projects page lists the new name.
//
// Real server, two projects:
//   git init app && git init other
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs app> --also-project=<abs other>
//   FRIZZ_PHONE_PROJECT_RENAME_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
const baseUrl = process.env.FRIZZ_PHONE_PROJECT_RENAME_E2E_URL

type Project = { id: string; slug: string; name: string }

test("a phone renames a project in its sheet, its field focused inside the tap", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  const projects = (await api.query("projectsList")) as Project[]
  const other = projects.find((p) => p.name === "other")
  assert.ok(other, `the stack lists other: ${JSON.stringify(projects)}`)
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
    const SHEET = "[data-mobile-project-sheet]"
    const PAGE = `${SHEET} [data-mobile-project-rename-page]`
    const FIELD = `${PAGE} input[aria-label="Project name"]`

    // From its own board: the title opens the Projects page, a long-press on the row its sheet, then Rename.
    await page.goto(`${baseUrl}/project/${other.slug}`, { waitUntil: "networkidle2" })
    await page.click('[data-mobile-tab="queue"]')
    await page.waitForFunction(() => document.querySelector("[data-mobile-board-title] .truncate")?.textContent === "other", { timeout: 10_000 })
    await page.click("[data-mobile-board-title]")
    const row = `[data-mobile-project-row="${other.slug}"]`
    await page.waitForSelector(row, { visible: true })
    const box = (await (await page.$(row))!.boundingBox())!
    await page.touchscreen.touchStart(box.x + box.width / 2, box.y + box.height / 2)
    await new Promise((r) => setTimeout(r, 700))
    await page.touchscreen.touchEnd()
    await page.waitForSelector(`${SHEET} [data-mobile-project-rename]`, { visible: true })

    // THE TAP: the field holds the focus, its text selected, the moment the click handler has returned.
    const inTap = await page.$eval(`${SHEET} [data-mobile-project-rename]`, (row) => {
      ;(row as HTMLElement).click()
      const active = document.activeElement
      return active instanceof HTMLInputElement
        ? { label: active.getAttribute("aria-label"), selected: active.selectionStart === 0 && active.selectionEnd === active.value.length, value: active.value }
        : { label: null, selected: false, value: null }
    })
    assert.deepEqual(inTap, { label: "Project name", selected: true, value: "other" })
    assert.equal(await page.$$eval('[role="dialog"]', (d) => d.length), 1, "no dialog rises over the sheet")

    // ‹ goes back to the actions, and the next visit starts from the project's own name again.
    await page.type(FIELD, "scratch")
    await page.click(`${PAGE} [data-sheet-back]`)
    await page.waitForSelector(`${SHEET} [data-mobile-project-rename]`, { visible: true })
    await page.$eval(`${SHEET} [data-mobile-project-rename]`, (row) => (row as HTMLElement).click())
    assert.equal(await page.$eval(FIELD, (f) => (f as HTMLInputElement).value), "other")

    // The act renames it: the sheet closes and the list names it anew.
    await page.keyboard.type("renamed")
    await page.click(`${SHEET} [data-mobile-project-rename-go]`)
    await page.waitForFunction((sel) => !document.querySelector(sel), { timeout: 10_000 }, SHEET)
    await page.waitForSelector('[data-mobile-project-row="renamed"]', { timeout: 10_000 })
    assert.equal(new URL(page.url()).pathname, "/")
    const after = ((await api.query("projectsList")) as Project[]).find((p) => p.id === other.id)
    assert.deepEqual({ name: after?.name, slug: after?.slug }, { name: "renamed", slug: "renamed" })

    // The board it was opened from is that project still: the check follows the new name, through a reload
    // of the page too, and its checked row goes Back to the board at its new address with nothing asked of
    // the old one, which the server no longer knows.
    await page.waitForSelector('[data-mobile-project-row="renamed"] [data-mobile-project-current]', { timeout: 5_000 })
    const retired: string[] = []
    page.on("response", (r) => { if (r.status() === 404 && r.url().includes(`/_frizz/${other.slug}/`)) retired.push(r.url()) })
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector('[data-mobile-project-row="renamed"] [data-mobile-project-current]', { timeout: 10_000 })
    await page.click('[data-mobile-project-row="renamed"]')
    await page.waitForFunction(() => location.pathname === "/project/renamed", { timeout: 10_000 })
    await page.waitForFunction(() => document.querySelector("[data-mobile-board-title] .truncate")?.textContent === "renamed", { timeout: 10_000 })
    assert.deepEqual(retired, [], `nothing asked the retired slug: ${retired.join(" ")}`)
    assert.ok(!(await page.$$eval("[data-toast]", (ts) => ts.map((t) => t.textContent ?? "").join(" "))).includes("No project named"), "no fallback to the Projects page")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

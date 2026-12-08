import assert from "node:assert/strict"
import test from "node:test"

// A PHONE REMOVES A PROJECT IN ITS SHEET (MobileProjectActionsSheet RemovePage). "Remove project"
// turns the project's sheet into its confirmation, at the bottom of the screen, rather than closing it for
// a dialog that hung from the top. Its ‹ returns to the actions; the switch adds deleting the threads,
// and says what that means; the act removes the project, and from its own board the page leaves for `/`.
//
// Real server, two projects:
//   git init app && git init other
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs app> --also-project=<abs other>
//   FRIZZ_PHONE_PROJECT_REMOVE_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
// Set FRIZZ_PHONE_PROJECT_REMOVE_SHOTS=<dir> to keep a screenshot of each state.
const baseUrl = process.env.FRIZZ_PHONE_PROJECT_REMOVE_E2E_URL
const shots = process.env.FRIZZ_PHONE_PROJECT_REMOVE_SHOTS

type Project = { id: string; slug: string; name: string }

test("a phone confirms a project's removal in its sheet", { skip: !baseUrl, timeout: 120_000 }, async () => {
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
    const shot = async (name: string) => {
      if (shots) await page.screenshot({ path: `${shots}/${name}.png` })
    }
    const SHEET = "[data-mobile-project-sheet]"
    const CONFIRM = `${SHEET} [data-mobile-project-remove-confirm]`
    // The act sits under the page, in the sheet's footer.
    const GO = `${SHEET} [data-mobile-project-remove-go]`
    const text = (sel: string) => page.$eval(sel, (el) => el.textContent?.trim() ?? "")
    // The sheet opens on its menu when it has more than Project settings, and on the settings otherwise
    // (MobileProjectActionsSheet): the project's own acts are on the settings page.
    const openSettings = async () => {
      await page.waitForSelector(`${SHEET} [data-mobile-project-settings], ${SHEET} [data-mobile-project-settings-page]`, { visible: true })
      if (await page.$(`${SHEET} [data-mobile-project-settings]`)) await page.click(`${SHEET} [data-mobile-project-settings]`)
      await page.waitForSelector(`${SHEET} [data-mobile-project-settings-page]`, { visible: true })
    }

    // FROM THE PROJECTS PAGE (the board header's ‹): a long-press on the row, then Remove project.
    await page.goto(`${baseUrl}/project/${other.slug}`, { waitUntil: "networkidle2" })
    await page.click("[data-mobile-projects]")
    const row = `[data-mobile-project-row="${other.slug}"]`
    await page.waitForSelector(row, { visible: true })
    const box = (await (await page.$(row))!.boundingBox())!
    await page.touchscreen.touchStart(box.x + box.width / 2, box.y + box.height / 2)
    await new Promise((r) => setTimeout(r, 700))
    await page.touchscreen.touchEnd()
    await openSettings()
    await page.waitForSelector(`${SHEET} [data-mobile-project-remove]`, { visible: true })
    await shot("1-actions")

    await page.click(`${SHEET} [data-mobile-project-remove]`)
    await page.waitForSelector(CONFIRM, { visible: true })
    assert.equal(await page.$(`${SHEET} [data-mobile-project-rename]`), null, "the actions give way to the confirmation")
    assert.equal(await page.$$eval('[role="dialog"]', (d) => d.length), 1, "no dialog rises over the sheet")
    // The hint and the act's label follow the switch. Compared with themselves, not with their words.
    const keptHint = await text(`${CONFIRM} [data-mobile-project-remove-hint]`)
    const keptLabel = await text(GO)
    // The confirmation's buttons are at the bottom of the screen, where the thumb is.
    const go = (await (await page.$(GO))!.boundingBox())!
    assert.ok(go.y > 844 / 2, `the act is in the lower half (y=${go.y})`)
    await shot("2-confirm")

    // A tap on the option's words flips its switch, and the hint and the act change with it.
    await page.click(`${CONFIRM} label span`)
    assert.equal(await page.$eval(`${CONFIRM} [data-switch="delete-threads"]`, (s) => s.getAttribute("aria-checked")), "true")
    assert.notEqual(await text(`${CONFIRM} [data-mobile-project-remove-hint]`), keptHint)
    assert.notEqual(await text(GO), keptLabel)
    if (shots) await new Promise((r) => setTimeout(r, 300)) // the switch's color transition
    await shot("3-confirm-delete-threads")

    // ‹ returns to the settings, and a fresh confirmation starts with the threads kept.
    await page.click(`${CONFIRM} [data-sheet-back]`)
    await page.waitForSelector(`${SHEET} [data-mobile-project-rename]`, { visible: true })
    await page.click(`${SHEET} [data-mobile-project-remove]`)
    await page.waitForSelector(CONFIRM, { visible: true })
    assert.equal(await page.$eval(`${CONFIRM} [data-switch="delete-threads"]`, (s) => s.getAttribute("aria-checked")), "false")
    await page.keyboard.press("Escape")
    await page.waitForFunction((sel) => !document.querySelector(sel), { timeout: 5_000 }, SHEET)
    assert.ok(((await api.query("projectsList")) as Project[]).some((p) => p.id === other.id), "nothing removed yet")

    // A REFUSAL IS CLEARED BY BACK. The server keeps its own state with the project it launched from, so
    // removing that one with its threads is refused; the next confirmation must not still show the refusal.
    const app = projects.find((p) => p.name === "app")
    assert.ok(app)
    await page.goto(`${baseUrl}/project/${app.slug}`, { waitUntil: "networkidle2" })
    await page.click('[data-mobile-tab="queue"]')
    await page.waitForFunction(() => document.querySelector("[data-mobile-board-title] > .truncate")?.textContent === "app", { timeout: 10_000 })
    await page.click("[data-mobile-board-title]")
    await openSettings()
    await page.waitForSelector(`${SHEET} [data-mobile-project-remove]`, { visible: true })
    await page.click(`${SHEET} [data-mobile-project-remove]`)
    await page.waitForSelector(CONFIRM, { visible: true })
    await page.click(`${CONFIRM} [data-switch="delete-threads"]`)
    await page.click(GO)
    await page.waitForSelector(`${CONFIRM} [data-mobile-project-remove-error]`, { visible: true, timeout: 5_000 })
    await page.click(`${CONFIRM} [data-sheet-back]`)
    await page.waitForSelector(`${SHEET} [data-mobile-project-rename]`, { visible: true })
    await page.click(`${SHEET} [data-mobile-project-remove]`)
    await page.waitForSelector(CONFIRM, { visible: true })
    assert.equal(await page.$(`${CONFIRM} [data-mobile-project-remove-error]`), null, "the next confirmation starts without the last refusal")
    await page.keyboard.press("Escape")
    await page.waitForFunction((sel) => !document.querySelector(sel), { timeout: 5_000 }, SHEET)

    // FROM ITS OWN BOARD: the title's sheet removes it, and the page leaves the board that is gone — even
    // when Back closed the sheet while the removal was still on its way. The removal is held for a moment
    // so the Back lands first.
    await page.setRequestInterception(true)
    page.on("request", (request) => {
      if (/\/rpc\/projectRemove\b/.test(request.url())) setTimeout(() => void request.continue(), 800)
      else void request.continue()
    })
    await page.goto(`${baseUrl}/project/${other.slug}`, { waitUntil: "networkidle2" })
    // The title opens the sheet once the registry has answered with the project it names.
    await page.waitForFunction(() => document.querySelector("[data-mobile-board-title] > .truncate")?.textContent === "other", { timeout: 10_000 })
    await page.click("[data-mobile-board-title]")
    await openSettings()
    await page.waitForSelector(`${SHEET} [data-mobile-project-remove]`, { visible: true })
    await page.click(`${SHEET} [data-mobile-project-remove]`)
    await page.waitForSelector(GO, { visible: true })
    await page.click(GO)
    await page.evaluate(() => history.back())
    await page.waitForFunction((sel) => !document.querySelector(sel), { timeout: 10_000 }, SHEET)
    await page.waitForFunction((slug) => !location.pathname.startsWith(`/project/${slug}`), { timeout: 10_000 }, other.slug)
    assert.equal(((await api.query("projectsList")) as Project[]).some((p) => p.id === other.id), false, "the server forgot it")
    await page.waitForSelector("[data-toast]", { visible: true, timeout: 5_000 })
    await shot("4-removed")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

import assert from "node:assert/strict"
import test from "node:test"

// Point at the BOARD URL of an isolated adhoc-stack, never the live instance. Only the supervisor is
// simulated, and every POST to it is REJECTED, so no state here can update or restart a real Frizz:
// the real App chooses its shell and renders the shared update control (useUpdateRestart).
// Start with `nub scripts/adhoc-stack.mjs --port=49637 --project=/path/to/disposable/demo`, then run
// `FRIZZ_MOBILE_UPDATE_E2E_URL=<board URL> nub run test packages/web/src/components/mobileUpdate.e2e.test.ts`.
//
// The phone shape is the maintainer's (2026-10-08, on #52): the board header keeps its gear, the gear
// wears a dot, and "Update Frizz" is a row on the phone Settings page. The dot was for a new release line
// only until 2026-11-30 (#116); it now lights for a patch too, as the row does, while desktop's stays release-line.
const url = process.env.FRIZZ_MOBILE_UPDATE_E2E_URL

test("the phone updates from Settings, and the board gear's dot lights for any named update", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    let status: Record<string, unknown> | null = null
    let requests = 0
    // What a check finds: null answers the check with a failure, as the other control POSTs are answered.
    let checkFinds: Record<string, unknown> | null = null
    await page.setRequestInterception(true)
    page.on("request", async (request) => {
      const path = new URL(request.url()).pathname
      if (path === "/_frizz/control/status") {
        if (!status) return request.respond({ status: 404, body: "" })
        return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ protocol: 1, state: "ready", ...status }) })
      }
      if (path === "/_frizz/control/check-update" && request.method() === "POST") {
        await new Promise((resolve) => setTimeout(resolve, 200))
        if (!checkFinds) return request.respond({ status: 502, contentType: "application/json", body: JSON.stringify({ protocol: 1, error: "Could not reach npm: offline" }) })
        status = { ...status, ...checkFinds }
        return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ protocol: 1, state: "ready", ...status }) })
      }
      if (path.startsWith("/_frizz/control/") && request.method() === "POST") {
        requests++
        await new Promise((resolve) => setTimeout(resolve, 500))
        return request.respond({ status: 500, contentType: "application/json", body: "{}" })
      }
      return request.continue()
    })
    const minor = { updateRestart: true, updateAvailable: true, version: "0.13.8", updateVersion: "0.14.0" }
    const load = async (width: number, next: Record<string, unknown> | null) => {
      status = next
      await page.setViewport({ width, height: 844 })
      await page.goto(url!, { waitUntil: "networkidle2" })
      await page.waitForSelector(width <= 700 ? "[data-mobile-board]" : "[data-status-row]")
    }
    const openSettings = async () => {
      await page.click("[data-mobile-settings]")
      await page.waitForSelector("[data-mobile-settings-page] [data-settings-sheet]")
      // The sheet rises from the bottom; measure it where it lands.
      await page.waitForFunction(() => {
        const sheet = document.querySelector<HTMLElement>("[data-settings-sheet]")!
        return sheet.style.transform === "translateY(0%)" && sheet.getAnimations().length === 0
      })
    }
    const gearDot = async () => Boolean(await page.$("[data-mobile-settings] [data-mobile-update-notification]"))
    const ROW = '[data-setting="update"]'
    // Every state of the row is one height: an update going from offered to running to failed must not
    // move the sheet by a pixel. Each state's height is collected here and compared at the end.
    const heights: Record<string, number> = {}
    const measure = async (state: string) => { heights[state] = await page.$eval(ROW, (el) => el.getBoundingClientRect().height) }
    // The name is always Frizz and the running version; the line under it is the state.
    const rowText = () => page.$eval(ROW, (el) => ({ version: el.querySelector("[data-mobile-update-version]")?.textContent ?? null, line: el.querySelector("[data-mobile-update-reading]")!.textContent, action: el.querySelector("[data-mobile-update-action]")?.textContent ?? null, dot: Boolean(el.querySelector("[data-mobile-update-row-notification]")) }))

    // A new release line: the gear is dotted and says so; Settings offers the step.
    for (const width of [320, 390, 700]) {
      await load(width, minor)
      await page.waitForSelector("[data-mobile-settings] [data-mobile-update-notification]")
      assert.equal(await page.$eval("[data-mobile-settings]", (el) => el.getAttribute("aria-label")), "Settings, update available")
      assert.equal(await page.$("[data-mobile-more]"), null, "no ⋯ sheet on the board")
      await openSettings()
      await page.waitForSelector(ROW)
      assert.deepEqual(await rowText(), { version: "0.13.8", line: "0.14.0 is available", action: "Update", dot: true })
      const rect = await page.$eval(ROW, (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, height: r.height } })
      assert.ok(rect.left >= 0 && rect.right <= width && rect.height >= 44, JSON.stringify(rect))
    }

    // A patch: the gear is dotted too (unlike desktop's button), and Settings offers it.
    await load(390, { ...minor, updateVersion: "0.13.9" })
    await page.waitForSelector("[data-mobile-settings] [data-mobile-update-notification]")
    assert.equal(await page.$eval("[data-mobile-settings]", (el) => el.getAttribute("aria-label")), "Settings, update available")
    await openSettings()
    await page.waitForSelector(ROW)
    assert.deepEqual(await rowText(), { version: "0.13.8", line: "0.13.9 is available", action: "Update", dot: true })
    await measure("offered")

    // frizz-dev names no version: no dot anywhere, but the row keeps its Update button.
    await load(390, { updateRestart: true, dev: true })
    assert.equal(await gearDot(), false)
    await openSettings()
    await page.waitForSelector(ROW)
    assert.deepEqual(await rowText(), { version: null, line: "A newer build is ready", action: "Update", dot: false })
    await measure("dev")

    // Up to date, from a launcher that cannot look on request: the running version, and no button.
    await load(390, { updateRestart: true, updateAvailable: false, version: "0.14.0" })
    assert.equal(await gearDot(), false)
    await openSettings()
    await page.waitForSelector(ROW)
    assert.deepEqual(await rowText(), { version: "0.14.0", line: "Up to date", action: null, dot: false })
    await measure("current")

    // CHECK FOR UPDATES. A check that cannot reach npm says so on the line; one that finds a newer version
    // turns the row into the offer, with no reload.
    await load(390, { updateRestart: true, updateAvailable: false, version: "0.14.0", checkUpdate: true })
    await openSettings()
    await page.waitForSelector(ROW)
    assert.deepEqual(await rowText(), { version: "0.14.0", line: "Up to date", action: "Check", dot: false })
    checkFinds = null
    await page.click("[data-mobile-update-action]")
    await page.waitForFunction(() => document.querySelector("[data-mobile-update-reading]")?.textContent === "Checking for updates…")
    await measure("checking")
    await page.waitForSelector("[data-mobile-update-check-error]")
    assert.equal((await rowText()).line, "Could not reach npm: offline")
    checkFinds = { updateAvailable: true, updateVersion: "0.14.1", updateCheckedAt: Date.now() }
    await page.click("[data-mobile-update-action]")
    await page.waitForFunction(() => document.querySelector("[data-mobile-update-reading]")?.textContent === "0.14.1 is available")
    assert.deepEqual(await rowText(), { version: "0.14.0", line: "0.14.1 is available", action: "Update", dot: true })
    await measure("found")

    // No supervisor: the gear opens Settings with no update row at all.
    await load(390, null)
    assert.equal(await gearDot(), false)
    await openSettings()
    assert.equal(await page.$(ROW), null)

    // A rejected update: the blocking overlay rises, drops, and the failure stays inline, dismissible.
    await load(390, minor)
    await openSettings()
    await page.waitForSelector(ROW)
    await page.click("[data-mobile-update-action]")
    await page.waitForSelector('[role="alertdialog"]')
    await measure("updating")
    assert.ok(await page.$("[inert]"), "updating blocks background interaction")
    await page.waitForSelector('[data-mobile-update] [role="alert"]')
    assert.equal(requests, 1)
    assert.equal(await page.$('[role="alertdialog"]'), null)
    await page.click('[data-mobile-update] button[aria-label="Dismiss"]')
    assert.equal(await page.$('[data-mobile-update] [role="alert"]'), null)
    assert.equal((await rowText()).action, "Update", "the row offers the update again after a rejection")
    await measure("after a rejection")
    assert.equal(new Set(Object.values(heights)).size, 1, `one row height in every state: ${JSON.stringify(heights)}`)

    // The Projects page hosts Settings without App's update monitor, so it offers no Update: the row says
    // what is available and still checks. A phone's bare `/` opens its last board (lib/phoneScope.ts); the
    // page's own address shows the page.
    status = { ...minor, checkUpdate: true }
    await page.goto(new URL("/?home=projects", url!).href, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-projects-page]")
    await openSettings()
    await page.waitForSelector(ROW)
    assert.deepEqual(await rowText(), { version: "0.13.8", line: "0.14.0 is available", action: null, dot: true })

    // Desktop is unchanged: one icon button, dotted for a release line only. It stands at the rail's foot
    // (the rail is on by default since 2026-11-30) or in the status row without one; railSettings.e2e pins
    // which, so this reads it wherever it is.
    await load(1440, minor)
    await page.waitForSelector('[data-restart-frizz] button[aria-label="Update Frizz"]')
    assert.ok(await page.$('[data-restart-frizz] button[aria-label="Update Frizz"] .bg-accent'))
    assert.equal(await page.$(ROW), null)
    await load(1440, { ...minor, updateVersion: "0.13.9" })
    await page.waitForFunction(() => document.querySelector("#update-restart-popover") === null)
    await page.waitForSelector('[data-restart-frizz] button[aria-label="Update Frizz"]')
    assert.equal(await page.$('[data-restart-frizz] button[aria-label="Update Frizz"] .bg-accent'), null)

    // Up to date on the desktop, the greyed button checks on a click, and turns into the offer it finds.
    await load(1440, { updateRestart: true, updateAvailable: false, version: "0.14.0", checkUpdate: true })
    await page.waitForSelector('[data-status-row] button[aria-label="Check for updates"]:not([aria-disabled])')
    checkFinds = { updateAvailable: true, updateVersion: "0.15.0" }
    await page.click('[data-status-row] button[aria-label="Check for updates"]')
    await page.waitForSelector('[data-status-row] button[aria-label="Update Frizz"] .bg-accent')

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

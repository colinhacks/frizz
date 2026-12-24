import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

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
// The phone board's header gear, which stays mounted under the Settings sheet.
const BOARD_GEAR = "[data-mobile-board] [data-mobile-settings]"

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
      // Leave the last page first. Widened and sent to the board straight from the phone's Projects page,
      // the navigation below was aborted (net::ERR_ABORTED) by a navigation of that page's own.
      await page.goto("about:blank")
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
    // The board's gear under the sheet stops turning with the rejection and offers the update again.
    assert.equal(await page.$(`${BOARD_GEAR} [data-mobile-update-ring]`), null)
    assert.ok(await page.$(`${BOARD_GEAR} [data-mobile-update-notification]`))
    assert.equal(await page.$('[role="alertdialog"]'), null)
    await page.click('[data-mobile-update] button[aria-label="Dismiss"]')
    assert.equal(await page.$('[data-mobile-update] [role="alert"]'), null)
    assert.equal((await rowText()).action, "Update", "the row offers the update again after a rejection")
    await measure("after a rejection")
    assert.equal(new Set(Object.values(heights)).size, 1, `one row height in every state: ${JSON.stringify(heights)}`)

    // Settings opened on the Projects page offers the same update (it offered none until 2026-12-23). A phone's
    // bare `/` opens its last board (lib/phoneScope.ts); the page's own address shows the page.
    status = { ...minor, checkUpdate: true }
    await page.goto(new URL("/?home=projects", url!).href, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-projects-page]")
    await openSettings()
    await page.waitForSelector(ROW)
    assert.deepEqual(await rowText(), { version: "0.13.8", line: "0.14.0 is available", action: "Update", dot: true })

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
    await page.waitForSelector('[data-restart-frizz] button[aria-label="Check for updates"]:not([aria-disabled])')
    checkFinds = { updateAvailable: true, updateVersion: "0.15.0" }
    await page.click('[data-restart-frizz] button[aria-label="Check for updates"]')
    await page.waitForSelector('[data-restart-frizz] button[aria-label="Update Frizz"] .bg-accent')

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// frizz-dev's update on a phone, tap to reload (2026-12-01, #128). Every state the row passes through is
// recorded, and after the tap it reads as under way until the page reloads: never back on offer in the
// gap between the accepted POST and the first prepare poll, and never up to date on the old page once the
// new build answers. A second phone tab that tapped nothing does the same once the launcher or the new
// build tells it. Each reload is held back a second and a half to give that state time to show.
//
// The row's STATE is read from its data-mobile-update-state, not its words, so the copy can change freely:
// "offer" (a tap starts something), "updating" (busy), "preparing" (the launcher's download view) and
// "current" (up to date).
//
// The supervisor here is simulated on one timeline both tabs share. Once the POST is accepted it stamps
// every "ready" `preparing` until the update ends, as restart-supervisor.ts does.
type Timeline = (since: number) => Record<string, unknown>
const dev = { updateRestart: true, dev: true, prepareProgress: true }
const before = { ...dev, updateAvailable: true, artifactDigest: "old", version: "aaaaaaa", updateVersion: "bbbbbbb" }
const after = { ...dev, updateAvailable: false, artifactDigest: "new", version: "bbbbbbb" }
const prepare = (elapsedMs: number) => ({
  kind: "prepare",
  title: "Building the update",
  elapsedMs,
  openNow: false,
  steps: [{ key: "typecheck", label: "Type-checking", state: "live", elapsedMs }],
})

async function updatingPhones(count: number, timeline: Timeline, { offered = before, projects = false }: { offered?: Record<string, unknown>; projects?: boolean } = {}) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  const errors: string[] = []
  const clock = { acceptedAt: null as number | null }
  // A test that sets `hold` keeps the update POST in the air until it resolves.
  const post = { hold: null as Promise<void> | null }
  const pages: Page[] = []
  /** The state of the last status each page was answered with. */
  const served = new Map<Page, unknown>()
  for (let n = 0; n < count; n++) {
    const page = await browser.newPage()
    page.on("pageerror", (error) => errors.push(String(error)))
    let loaded = false
    await page.setRequestInterception(true)
    page.on("request", async (request) => {
      const path = new URL(request.url()).pathname
      if (path === "/_frizz/control/status") {
        const status: Record<string, unknown> = clock.acceptedAt === null ? offered : timeline(Date.now() - clock.acceptedAt)
        served.set(page, status.state ?? "ready")
        return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ protocol: 1, state: "ready", ...status }) })
      }
      if (path === "/_frizz/control/update-restart" && request.method() === "POST") {
        await new Promise((resolve) => setTimeout(resolve, 300))
        await post.hold
        clock.acceptedAt = Date.now()
        return request.respond({ status: 202, contentType: "application/json", body: JSON.stringify({ protocol: 1, state: "restarting" }) })
      }
      if (loaded && request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        await new Promise((resolve) => setTimeout(resolve, 1_500))
      }
      return request.continue()
    })
    // Each document records the row's every state, and the board gear's under the sheet ("ring", "dot" or
    // "plain"), into this tab's sessionStorage, which the reload keeps.
    await page.evaluateOnNewDocument(() => {
      const doc = String(performance.timeOrigin)
      const last: Record<string, string | null> = {}
      const push = (key: string, label: string | null) => {
        if (key in last && last[key] === label) return
        last[key] = label
        const log = JSON.parse(sessionStorage.getItem(key) ?? "[]") as [string, string | null][]
        log.push([doc, label])
        sessionStorage.setItem(key, JSON.stringify(log))
      }
      const record = () => {
        push("__updateRowLabels", document.querySelector("[data-mobile-update-state]")?.getAttribute("data-mobile-update-state") ?? null)
        const gear = document.querySelector("[data-mobile-board] [data-mobile-settings]")
        push("__gearStates", !gear ? null : gear.querySelector("[data-mobile-update-ring]") ? "ring" : gear.querySelector("[data-mobile-update-notification]") ? "dot" : "plain")
      }
      new MutationObserver(record).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
    })
    await page.setViewport({ width: 390, height: 844 })
    await page.goto(url!, { waitUntil: "networkidle2" })
    // The board's ‹, whose entry is the one a reload keeps on the Projects page.
    if (projects) await page.click("[data-mobile-board] [data-mobile-projects]")
    await openPhoneSettings(page, projects ? PROJECTS_PAGE : undefined)
    await page.waitForSelector("[data-mobile-update-state=offer] [data-mobile-update-action]")
    loaded = true
    pages.push(page)
  }
  const labels = async (page: Page, key = "__updateRowLabels") => {
    const log = JSON.parse(await page.evaluate((k) => sessionStorage.getItem(k) ?? "[]", key)) as [string, string | null][]
    const first = log.find(([, label]) => label !== null)![0]
    return {
      /** Every state the first document showed, in order. */
      old: log.filter(([doc, label]) => doc === first && label !== null).map(([, label]) => label),
      /** The last state, and whether a later document showed it. */
      last: log.at(-1)![1],
      reloaded: log.at(-1)![0] !== first,
    }
  }
  /** Every state the first document's board gear showed from its first dot (it is plain until the first status answers). */
  const gears = async (page: Page) => {
    const seen = (await labels(page, "__gearStates")).old
    return seen.slice(seen.indexOf("dot"))
  }
  return { browser, pages, errors, labels, gears, post, served }
}

const PROJECTS_PAGE = "[data-mobile-projects-page]"

async function openPhoneSettings(page: Page, on = "[data-mobile-board]") {
  await page.waitForSelector(on)
  await page.click("[data-mobile-settings]")
  // The sheet rises from the bottom; tap the row where it lands.
  await page.waitForSelector("[data-mobile-settings-page] [data-settings-sheet]")
  await page.waitForFunction(() => {
    const sheet = document.querySelector<HTMLElement>("[data-settings-sheet]")!
    return sheet.style.transform === "translateY(0%)" && sheet.getAnimations().length === 0
  })
}

test("a phone's update reads as under way from the tap until the reload, in every tab", { skip: !url, timeout: 120_000 }, async () => {
  const timeline: Timeline = (since) => since < 1_500 ? { ...before, preparing: true }
    : since < 3_500 ? { ...before, preparing: true, progress: prepare(since - 1_500) }
    : after
  const { browser, pages: [tapper, watcher], errors, labels, gears, post } = await updatingPhones(2, timeline)
  try {
    let accept!: () => void
    post.hold = new Promise((resolve) => { accept = resolve })
    await tapper.click("[data-mobile-update-action]")
    // The tapping tab's gear turns while the POST is still in the air, before any answer can carry a
    // download. Nothing reloads until the POST is accepted.
    await tapper.waitForSelector(`${BOARD_GEAR} [data-mobile-update-ring="indeterminate"]`, { timeout: 10_000 })
    const reloads = [tapper.waitForNavigation({ timeout: 30_000 }), watcher.waitForNavigation({ timeout: 30_000 })]
    accept()
    await Promise.all(reloads)
    for (const page of [tapper, watcher]) {
      await openPhoneSettings(page)
      await page.waitForSelector("[data-mobile-update-state=current]")
    }

    const tapped = await labels(tapper)
    const tap = tapped.old.indexOf("offer")
    assert.ok(tap >= 0, JSON.stringify(tapped.old))
    assert.deepEqual(tapped.old.slice(tap + 1), ["updating", "preparing", "updating"], JSON.stringify(tapped.old))
    assert.equal(tapped.last, "current")
    assert.ok(tapped.reloaded, "the up-to-date row is the reloaded page's")

    // The board's gear under the sheet turns from the tap until the reload, never back to the dot or
    // plain in between: a sheet closed at any point shows the update under way. The other tab's turns
    // from the first answer it hears after the tap, every one of which is stamped or the new build's.
    for (const page of [tapper, watcher]) {
      const seen = await gears(page)
      assert.deepEqual(seen, ["dot", "ring"], JSON.stringify(seen))
    }

    // The tab that tapped nothing polls at its resting pace, so which of the launcher's answers it hears
    // varies; whatever it hears, it says the update is under way while it reloads onto the new build,
    // never that the old page is up to date.
    const watched = await labels(watcher)
    assert.equal(watched.old[0], "offer", JSON.stringify(watched.old))
    assert.equal(watched.old.at(-1), "updating", JSON.stringify(watched.old))
    assert.ok(!watched.old.includes("current"), JSON.stringify(watched.old))
    assert.equal(watched.last, "current")
    assert.ok(watched.reloaded, "the up-to-date row is the reloaded page's")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// The launcher dies mid-build and is started again on the build it had: its "ready" carries no
// `preparing` stamp, and the row must offer the update again rather than read "Updating…" until a
// manual reload (review of #128).
test("an update the launcher abandons offers the update again", { skip: !url, timeout: 120_000 }, async () => {
  const timeline: Timeline = (since) => since < 1_500 ? { ...before, preparing: true }
    : since < 3_000 ? { ...before, preparing: true, progress: prepare(since - 1_500) }
    : before
  const { browser, pages: [page], errors, labels, gears } = await updatingPhones(1, timeline)
  try {
    await page.click("[data-mobile-update-action]")
    // The attempt ends on the first unstamped answer: the row offers the update again at once, and the
    // armed reload, consumed, loads the build the tab was already on, which offers it too.
    await page.waitForNavigation({ timeout: 30_000 })
    await openPhoneSettings(page)
    await page.waitForSelector("[data-mobile-update-state=offer] [data-mobile-update-action]")
    const seen = await labels(page)
    const tap = seen.old.indexOf("offer")
    assert.deepEqual(seen.old.slice(tap + 1), ["updating", "preparing", "updating", "offer"], JSON.stringify(seen.old))
    assert.equal(seen.last, "offer")
    // The gear stops turning with it.
    const gear = await gears(page)
    assert.deepEqual(gear, ["dot", "ring", "dot"], JSON.stringify(gear))
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// The launcher reports the update failed: the gear stops turning in the tab that tapped and in every
// other tab, with no reload, and the tab that tapped shows the reason. The download runs long enough for
// the other tab's resting poll to hear it first: it does not fail until that tab's gear has turned, so a
// slow poll cannot skip the ring and fail the test with a working gear.
test("an update the launcher reports failed stops the gear in every tab", { skip: !url, timeout: 120_000 }, async () => {
  let failed = false
  const timeline: Timeline = (since) => failed ? { ...before, state: "failed", message: "Type-checking failed" }
    : since < 1_500 ? { ...before, preparing: true }
    : { ...before, preparing: true, progress: prepare(since - 1_500) }
  const { browser, pages: [tapper, watcher], errors, gears, served } = await updatingPhones(2, timeline)
  try {
    await tapper.click("[data-mobile-update-action]")
    await watcher.waitForSelector(`${BOARD_GEAR} [data-mobile-update-ring]`, { timeout: 30_000 })
    failed = true
    await tapper.waitForSelector('[data-mobile-update] [role="alert"]', { timeout: 30_000 })
    // The other tab polls at its resting pace: wait until it has been told.
    const deadline = Date.now() + 30_000
    while (served.get(watcher) !== "failed") {
      assert.ok(Date.now() < deadline, "the other tab never heard the failure")
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    for (const page of [tapper, watcher]) {
      await page.waitForFunction((gear) => !document.querySelector(`${gear} [data-mobile-update-ring]`), { timeout: 5_000 }, BOARD_GEAR)
    }
    for (const page of [tapper, watcher]) {
      const seen = await gears(page)
      assert.deepEqual(seen, ["dot", "ring", "dot"], JSON.stringify(seen))
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// The Projects page's own Settings (2026-12-23): it offered no Update, because nothing on that page could finish one.
// A published Frizz this time, whose update leaves a toast that opens the changelog.
const release = { updateRestart: true, prepareProgress: true }
const offered = { ...release, updateAvailable: true, version: "0.15.120", updateVersion: "0.15.123" }
const installed = { ...release, updateAvailable: false, version: "0.15.123" }
const installing: Timeline = (since) => since < 6_000 ? { ...offered, preparing: true, progress: prepare(since) }
  : since < 8_500 ? { ...offered, state: "restarting" }
  : installed

test("an update started on the Projects page finishes there, and its toast opens the changelog", { skip: !url, timeout: 120_000 }, async () => {
  const { browser, pages: [page], errors } = await updatingPhones(1, installing, { offered, projects: true })
  try {
    await page.click("[data-mobile-update-action]")
    await page.waitForNavigation({ timeout: 30_000 })
    // The same page, not the board a phone's bare `/` opens.
    await page.waitForSelector(PROJECTS_PAGE)
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent === "What’s new"), { timeout: 10_000 })
    await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "What’s new")!.click())
    await page.waitForSelector(".frizz-sheet-panel", { visible: true })
    await closeWithEscape(page, ".frizz-sheet-panel")
    await openPhoneSettings(page, PROJECTS_PAGE)
    await page.waitForSelector("[data-mobile-update-state=current]")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("an update started on the Projects page finishes on the board opened while it downloads", { skip: !url, timeout: 120_000 }, async () => {
  const { browser, pages: [page], errors } = await updatingPhones(1, installing, { offered, projects: true })
  try {
    const board = new URL(url!).pathname
    await page.click("[data-mobile-update-action]")
    await page.waitForSelector("[data-mobile-update-state=preparing]")
    // The move below is a navigation too, so the reload is told by the document it replaces.
    await page.evaluate(() => { (globalThis as { frizzSameDocument?: boolean }).frizzSameDocument = true })
    await closeWithEscape(page, "[data-mobile-settings-page]")
    await page.evaluate((path) => { document.querySelector<HTMLAnchorElement>(`[data-mobile-projects-page] a[href="${path}"]`)!.click() }, board)
    await page.waitForSelector("[data-mobile-board]")
    assert.ok(await page.evaluate(() => (globalThis as { frizzSameDocument?: boolean }).frizzSameDocument), "on the board before the update finished")
    await page.waitForFunction(() => !(globalThis as { frizzSameDocument?: boolean }).frizzSameDocument && document.querySelector("[data-mobile-board]"), { timeout: 30_000 })
    assert.equal(new URL(page.url()).pathname, board, "reloaded where the reader is, not where they tapped Update")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

/** Escape, and the layer on top gone with the history step it held. */
async function closeWithEscape(page: Page, layer: string) {
  await page.keyboard.press("Escape")
  await page.waitForFunction((selector) => !document.querySelector(selector), {}, layer)
  await new Promise((resolve) => setTimeout(resolve, 200))
}

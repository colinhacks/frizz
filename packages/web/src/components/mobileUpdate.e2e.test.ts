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

test("the phone updates from Settings, and the board gear's dot lights for any named update", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    let status: Record<string, unknown> | null = null
    let requests = 0
    await page.setRequestInterception(true)
    page.on("request", async (request) => {
      const path = new URL(request.url()).pathname
      if (path === "/_frizz/control/status") {
        if (!status) return request.respond({ status: 404, body: "" })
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
      await page.waitForSelector("[data-mobile-settings-page]")
      // The page slides in from the right; measure it where it lands.
      await page.waitForFunction(() => Math.abs(document.querySelector("[data-mobile-settings-page]")!.getBoundingClientRect().left) < 0.5)
    }
    const gearDot = async () => Boolean(await page.$("[data-mobile-settings] [data-mobile-update-notification]"))
    const rowText = () => page.$eval("[data-mobile-update-row]", (el) => ({ text: el.textContent, disabled: (el as HTMLButtonElement).disabled, dot: Boolean(el.querySelector("[data-mobile-update-row-notification]")) }))

    // A new release line: the gear is dotted and says so; Settings offers the step.
    for (const width of [320, 390, 700]) {
      await load(width, minor)
      await page.waitForSelector("[data-mobile-settings] [data-mobile-update-notification]")
      assert.equal(await page.$eval("[data-mobile-settings]", (el) => el.getAttribute("aria-label")), "Settings, update available")
      assert.equal(await page.$("[data-mobile-more]"), null, "no ⋯ sheet on the board")
      await openSettings()
      await page.waitForSelector("[data-mobile-update-row]")
      assert.deepEqual(await rowText(), { text: "Update Frizz0.13.8 → 0.14.0", disabled: false, dot: true })
      const rect = await page.$eval("[data-mobile-update-row]", (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, height: r.height } })
      assert.ok(rect.left >= 0 && rect.right <= width && rect.height >= 44, JSON.stringify(rect))
    }

    // A patch: the gear is dotted too (unlike desktop's button), and Settings offers it.
    await load(390, { ...minor, updateVersion: "0.13.9" })
    await page.waitForSelector("[data-mobile-settings] [data-mobile-update-notification]")
    assert.equal(await page.$eval("[data-mobile-settings]", (el) => el.getAttribute("aria-label")), "Settings, update available")
    await openSettings()
    await page.waitForSelector("[data-mobile-update-row]")
    assert.deepEqual(await rowText(), { text: "Update Frizz0.13.8 → 0.13.9", disabled: false, dot: true })

    // frizz-dev names no version: no dot anywhere, but the row stays live.
    await load(390, { updateRestart: true, dev: true })
    assert.equal(await gearDot(), false)
    await openSettings()
    await page.waitForSelector("[data-mobile-update-row]")
    assert.deepEqual(await rowText(), { text: "Update Frizz", disabled: false, dot: false })

    // Up to date: a muted, inert row.
    await load(390, { updateRestart: true, updateAvailable: false, version: "0.14.0" })
    assert.equal(await gearDot(), false)
    await openSettings()
    await page.waitForSelector("[data-mobile-update-row]")
    assert.deepEqual(await rowText(), { text: "Frizz is up to date", disabled: true, dot: false })

    // No supervisor: the gear opens Settings with no update row at all.
    await load(390, null)
    assert.equal(await gearDot(), false)
    await openSettings()
    assert.equal(await page.$("[data-mobile-update-row]"), null)

    // A rejected update: the blocking overlay rises, drops, and the failure stays inline, dismissible.
    await load(390, minor)
    await openSettings()
    await page.waitForSelector("[data-mobile-update-row]")
    await page.click("[data-mobile-update-row]")
    await page.waitForSelector('[role="alertdialog"]')
    assert.ok(await page.$("[inert]"), "updating blocks background interaction")
    await page.waitForSelector('[data-mobile-update] [role="alert"]')
    assert.equal(requests, 1)
    assert.equal(await page.$('[role="alertdialog"]'), null)
    await page.click('[data-mobile-update] button[aria-label="Dismiss"]')
    assert.equal(await page.$('[data-mobile-update] [role="alert"]'), null)
    assert.equal((await rowText()).disabled, false, "the row is live again after a rejection")

    // The Projects page hosts Settings without App's update monitor, so it offers no update. A phone's
    // bare `/` opens its last board (lib/phoneScope.ts); the page's own address shows the page.
    await page.goto(new URL("/?home=projects", url!).href, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-projects-page]")
    await openSettings()
    assert.equal(await page.$("[data-mobile-update-row]"), null)
    assert.equal(await gearDot(), false)

    // Desktop is unchanged: one icon button, dotted for a release line only. It stands at the rail's foot
    // (the rail is on by default since 2026-11-30) or in the status row without one; railSettings.e2e pins
    // which, so this reads it wherever it is.
    await load(1440, minor)
    await page.waitForSelector('[data-restart-frizz] button[aria-label="Update Frizz"]')
    assert.ok(await page.$('[data-restart-frizz] button[aria-label="Update Frizz"] .bg-accent'))
    assert.equal(await page.$("[data-mobile-update-row]"), null)
    await load(1440, { ...minor, updateVersion: "0.13.9" })
    await page.waitForFunction(() => document.querySelector("#update-restart-popover") === null)
    await page.waitForSelector('[data-restart-frizz] button[aria-label="Update Frizz"]')
    assert.equal(await page.$('[data-restart-frizz] button[aria-label="Update Frizz"] .bg-accent'), null)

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
// The row's STATE is read from its attributes, not its words, so the copy can change freely: "offer"
// (live), "updating" (busy), "preparing" (the launcher's download view) and "current" (inert, not busy).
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

async function updatingPhones(count: number, timeline: Timeline) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  const errors: string[] = []
  const clock = { acceptedAt: null as number | null }
  const pages: Page[] = []
  for (let n = 0; n < count; n++) {
    const page = await browser.newPage()
    page.on("pageerror", (error) => errors.push(String(error)))
    let loaded = false
    await page.setRequestInterception(true)
    page.on("request", async (request) => {
      const path = new URL(request.url()).pathname
      if (path === "/_frizz/control/status") {
        const status = clock.acceptedAt === null ? before : timeline(Date.now() - clock.acceptedAt)
        return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ protocol: 1, state: "ready", ...status }) })
      }
      if (path === "/_frizz/control/update-restart" && request.method() === "POST") {
        await new Promise((resolve) => setTimeout(resolve, 300))
        clock.acceptedAt = Date.now()
        return request.respond({ status: 202, contentType: "application/json", body: JSON.stringify({ protocol: 1, state: "restarting" }) })
      }
      if (loaded && request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        await new Promise((resolve) => setTimeout(resolve, 1_500))
      }
      return request.continue()
    })
    // Each document records the row's every state into this tab's sessionStorage, which the reload keeps.
    await page.evaluateOnNewDocument(() => {
      const doc = String(performance.timeOrigin)
      let last: string | null = null
      const record = () => {
        const row = document.querySelector<HTMLButtonElement>("[data-mobile-update-row]")
        const label = !row ? null
          : !row.disabled ? "offer"
          : row.hasAttribute("data-preparing") ? "preparing"
          : row.getAttribute("aria-busy") === "true" ? "updating"
          : "current"
        if (label === last) return
        last = label
        const log = JSON.parse(sessionStorage.getItem("__updateRowLabels") ?? "[]") as [string, string | null][]
        log.push([doc, label])
        sessionStorage.setItem("__updateRowLabels", JSON.stringify(log))
      }
      new MutationObserver(record).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
    })
    await page.setViewport({ width: 390, height: 844 })
    await page.goto(url!, { waitUntil: "networkidle2" })
    await openPhoneSettings(page)
    await page.waitForSelector("[data-mobile-update-row]:not([disabled])")
    loaded = true
    pages.push(page)
  }
  const labels = async (page: Page) => {
    const log = JSON.parse(await page.evaluate(() => sessionStorage.getItem("__updateRowLabels") ?? "[]")) as [string, string | null][]
    const first = log[0][0]
    return {
      /** Every state the first document showed, in order. */
      old: log.filter(([doc, label]) => doc === first && label !== null).map(([, label]) => label),
      /** The last state, and whether a later document showed it. */
      last: log.at(-1)![1],
      reloaded: log.at(-1)![0] !== first,
    }
  }
  return { browser, pages, errors, labels }
}

async function openPhoneSettings(page: Page) {
  await page.waitForSelector("[data-mobile-board]")
  await page.click("[data-mobile-settings]")
  // The page slides in from the right; tap the row where it lands.
  await page.waitForFunction(() => Math.abs(document.querySelector("[data-mobile-settings-page]")?.getBoundingClientRect().left ?? 1) < 0.5)
}

test("a phone's update reads as under way from the tap until the reload, in every tab", { skip: !url, timeout: 120_000 }, async () => {
  const timeline: Timeline = (since) => since < 1_500 ? { ...before, preparing: true }
    : since < 3_500 ? { ...before, preparing: true, progress: prepare(since - 1_500) }
    : after
  const { browser, pages: [tapper, watcher], errors, labels } = await updatingPhones(2, timeline)
  try {
    const reloads = [tapper.waitForNavigation({ timeout: 30_000 }), watcher.waitForNavigation({ timeout: 30_000 })]
    await tapper.click("[data-mobile-update-row]")
    await Promise.all(reloads)
    for (const page of [tapper, watcher]) {
      await openPhoneSettings(page)
      await page.waitForSelector("[data-mobile-update-row][disabled]:not([aria-busy])")
    }

    const tapped = await labels(tapper)
    const tap = tapped.old.indexOf("offer")
    assert.ok(tap >= 0, JSON.stringify(tapped.old))
    assert.deepEqual(tapped.old.slice(tap + 1), ["updating", "preparing", "updating"], JSON.stringify(tapped.old))
    assert.equal(tapped.last, "current")
    assert.ok(tapped.reloaded, "the up-to-date row is the reloaded page's")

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
  const { browser, pages: [page], errors, labels } = await updatingPhones(1, timeline)
  try {
    await page.click("[data-mobile-update-row]")
    // The attempt ends on the first unstamped answer: the row offers the update again at once, and the
    // armed reload, consumed, loads the build the tab was already on, which offers it too.
    await page.waitForNavigation({ timeout: 30_000 })
    await openPhoneSettings(page)
    await page.waitForSelector("[data-mobile-update-row]:not([disabled])")
    const seen = await labels(page)
    const tap = seen.old.indexOf("offer")
    assert.deepEqual(seen.old.slice(tap + 1), ["updating", "preparing", "updating", "offer"], JSON.stringify(seen.old))
    assert.equal(seen.last, "offer")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

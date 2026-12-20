import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

// The phone's Settings sheet, its Changelog page and a release's page each step back on Back, one level at a
// time, as a thread does (lib/backDismiss BackStep). A swipe in from the left edge IS Back (lib/edgeSwipe), and
// headless Chrome has no swipe of its own, so this drives `history.back()`, the path the swipe takes. Before
// 2026-12-03 none of them took a history entry, so Back left them up and went to the page beneath.
//
// It also pins the two touch rules beside them: the update row is one target, as the Changelog row is, and
// under a finger no control's text can be selected by a long press (styles.css, `data-press-row`).
//
// Point it at the BOARD URL of an isolated adhoc-stack (`nub scripts/adhoc-stack.mjs --port=… --project=…`).
// The supervisor and the changelog are simulated; every other control POST is refused.
//   FRIZZ_PHONE_SETTINGS_E2E_URL=<board URL> nub run test packages/web/src/components/phoneSettingsBack.e2e.test.ts
const url = process.env.FRIZZ_PHONE_SETTINGS_E2E_URL

const RELEASES = {
  entries: [
    { package: "server", version: "0.15.70", publishedAt: "2026-12-02T10:00:00Z", url: "https://example.invalid/70", body: "## Fixed\n\n- One thing", summary: "One thing" },
    { package: "server", version: "0.15.69", publishedAt: "2026-12-01T10:00:00Z", url: "https://example.invalid/69", body: "## Fixed\n\n- Another", summary: "Another" },
  ],
  fetchedAt: Date.now(),
}

test("Back steps out of the phone Settings sheet one page at a time, and its tap targets select no text", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page: Page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    let checks = 0
    await page.setRequestInterception(true)
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname
      const json = (body: unknown) => request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
      if (path === "/_frizz/control/status") return json({ protocol: 1, state: "ready", updateRestart: true, updateAvailable: false, version: "0.15.70", checkUpdate: true })
      if (path === "/_frizz/control/check-update" && request.method() === "POST") {
        checks++
        return json({ protocol: 1, state: "ready", updateRestart: true, updateAvailable: false, version: "0.15.70", checkUpdate: true })
      }
      if (path.startsWith("/_frizz/control/") && request.method() === "POST") return request.respond({ status: 500, contentType: "application/json", body: "{}" })
      if (path.endsWith("/rpc/changelog")) return json({ result: RELEASES })
      return request.continue()
    })
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(url!, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-board]")
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, "the page reads as a touch screen")
    const boardUrl = page.url()

    const settle = () => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 450)))
    const tapOn = async (selector: string) => {
      const box = await (await page.waitForSelector(selector))!.boundingBox()
      assert.ok(box, selector)
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    }
    const sheetOpen = () => page.$("[data-mobile-settings-page] [data-settings-sheet]").then(Boolean)
    const changelogShown = () => page.$("[data-settings-changelog]:not([inert])").then(Boolean)
    const releaseShown = () => page.$("[data-settings-changelog] [data-release]").then(Boolean)
    const where = async () => ({ settings: await sheetOpen(), changelog: await changelogShown(), release: await releaseShown(), url: page.url() })
    const openSettings = async () => {
      await tapOn("[data-mobile-settings]")
      await page.waitForFunction(() => {
        const sheet = document.querySelector<HTMLElement>("[data-settings-sheet]")
        return sheet?.style.transform === "translateY(0%)" && sheet.getAnimations().length === 0
      })
    }
    const openRelease = async () => {
      await tapOn('[data-setting="changelog"] [data-setting-press]')
      await page.waitForSelector("[data-settings-changelog]:not([inert]) [data-changelog-row]")
      await settle()
      await tapOn('[data-changelog-row="server@0.15.69"]')
      await page.waitForSelector('[data-settings-changelog] [data-release="server@0.15.69"]')
    }
    // The sheet's top corner on `side`, from its edge to the header's foot, every point the one button's.
    const cornerMisses = (selector: string, side: "left" | "right") => page.$eval(selector, (button, side) => {
      const sheet = button.closest("[data-settings-sheet]")!.getBoundingClientRect(), header = button.closest("header")!.getBoundingClientRect(), box = button.getBoundingClientRect()
      const [from, to] = side === "left" ? [sheet.left, box.right] : [box.left, sheet.right]
      const out: string[] = []
      // The sheet's rounded corner is 14px, so its first rows are clipped there.
      for (let y = sheet.top + 15; y < header.bottom - 1; y++) for (let x = from + 1; x < to - 1; x++) if (!button.contains(document.elementFromPoint(x, y))) out.push(`${x},${y}`)
      return out
    }, side)
    const back = async () => {
      await page.evaluate(() => history.back())
      await settle()
    }

    // Settings over the board takes a step: Back closes it and leaves the board where it was.
    await openSettings()
    await back()
    assert.deepEqual(await where(), { settings: false, changelog: false, release: false, url: boardUrl })

    // Settings → Changelog → a release, then Back three times: one level each, and the board is still there.
    await openSettings()
    await openRelease()
    await back()
    assert.deepEqual(await where(), { settings: true, changelog: true, release: false, url: boardUrl }, "Back from a release returns to the list")
    await back()
    assert.deepEqual(await where(), { settings: true, changelog: false, release: false, url: boardUrl }, "Back from the changelog returns to Settings")
    await back()
    assert.deepEqual(await where(), { settings: false, changelog: false, release: false, url: boardUrl }, "Back from Settings returns to the board")

    // A release's page is pushed over the list, and goes back the same way: on top in both, so the two pages'
    // text is never drawn through each other.
    const crossing = () => page.evaluate(() => {
      const ghost = document.querySelector("[data-page-leaving]")
      const live = document.querySelector("[data-settings-changelog] [data-changelog]:not([data-page-leaving])")!
      return ghost ? { over: ghost.previousElementSibling === live, animations: live.getAnimations().length } : null
    })
    const during = async (act: () => Promise<unknown>) => {
      await act()
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 60)))
    }
    const goBack = () => page.evaluate(() => history.back())
    await openSettings()
    await tapOn('[data-setting="changelog"] [data-setting-press]')
    await page.waitForSelector("[data-settings-changelog]:not([inert]) [data-changelog-row]")
    await settle()
    await during(() => page.$eval('[data-changelog-row="server@0.15.69"]', (row) => (row as HTMLElement).click()))
    assert.deepEqual(await crossing(), { over: false, animations: 1 }, "the release slides in over the list")
    await settle()
    assert.equal(await crossing(), null)
    await during(goBack)
    assert.deepEqual(await crossing(), { over: true, animations: 1 }, "and off it again")
    await settle()

    // Turned back while the release is still arriving, the list carries on from where its copy had got to: one
    // list on screen, never two.
    const listLeft = () => page.evaluate(() => [...document.querySelectorAll("[data-settings-changelog] [data-changelog-list]")].map((list) => list.getBoundingClientRect().left))
    await page.evaluate(() => new Promise<void>((resolve) => {
      document.querySelector<HTMLElement>('[data-changelog-row="server@0.15.69"]')!.click()
      setTimeout(() => {
        addEventListener("popstate", () => setTimeout(resolve, 30), { once: true })
        history.back()
      }, 70)
    }))
    const lists = await listLeft()
    assert.equal(lists.length, 1, `one list while it comes back (${lists})`)
    await settle()
    assert.equal(await page.$("[data-page-leaving]"), null)

    // A Back the browser drew itself (Safari's edge swipe, lib/swipedBack) plays none of that again: a release
    // to the list, the list to Settings, and Settings to the board are each in place at once.
    await tapOn('[data-changelog-row="server@0.15.69"]')
    await page.waitForSelector('[data-settings-changelog] [data-release="server@0.15.69"]')
    await settle()
    await page.evaluate(() => {
      const real = Object.getOwnPropertyDescriptor(PopStateEvent.prototype, "hasUAVisualTransition")!
      Object.assign(window, { endSwipes: () => Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", real) })
      Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", { configurable: true, get: () => true })
    })
    const moving = () => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity)).length)
    for (const [from, to] of [["a release", { settings: true, changelog: true, release: false }], ["the changelog", { settings: true, changelog: false, release: false }]] as const) {
      await during(goBack)
      assert.equal(await moving(), 0, `nothing moves after a swipe back from ${from}`)
      assert.equal(await page.$("[data-page-leaving]"), null)
      assert.deepEqual(await where(), { ...to, url: boardUrl })
    }
    await during(goBack)
    assert.equal(await page.$eval("[data-settings-sheet]", (el) => el.getBoundingClientRect().top >= innerHeight).catch(() => true), true, "Settings is off the screen at once")
    await settle()
    await page.evaluate(() => { (window as unknown as { endSwipes: () => void }).endSwipes() })
    assert.deepEqual(await where(), { settings: false, changelog: false, release: false, url: boardUrl })

    // The ‹ buttons take their own entries off: after ‹ ‹ and Done, nothing is left to step through.
    await openSettings()
    assert.deepEqual(await cornerMisses("[data-settings-done]", "right"), [], "the sheet's right corner is Done's")
    await openRelease()
    assert.deepEqual(await cornerMisses("[data-settings-back]", "left"), [], "and its left corner is Back's")
    await tapOn("[data-settings-back]")
    await settle()
    await tapOn("[data-settings-back]")
    await settle()
    assert.deepEqual(await where(), { settings: true, changelog: false, release: false, url: boardUrl })
    await tapOn("[data-settings-done]")
    await settle()
    assert.equal(await page.evaluate(() => (history.state as { frizzLayer?: number } | null)?.frizzLayer), undefined, "no step left behind")

    // Done straight from a release page: the steps above Settings go with it, stepped over, not left on top.
    await openSettings()
    await openRelease()
    await tapOn("[data-settings-done]")
    await settle()
    await settle()
    assert.deepEqual(await where(), { settings: false, changelog: false, release: false, url: boardUrl })
    assert.equal(await page.evaluate(() => (history.state as { frizzLayer?: number } | null)?.frizzLayer), undefined, "no step left behind")

    // The update row is one target: a tap on its words checks, as its button does.
    await openSettings()
    await tapOn('[data-setting="update"] [data-mobile-update-reading]')
    await page.waitForFunction(() => document.querySelector("[data-mobile-update-reading]")?.textContent === "Checking for updates…")
    assert.equal(checks, 1)

    // Under a finger, a press row and a control select nothing; plain text beside them still can.
    const userSelect = (selector: string) => page.$eval(selector, (el) => getComputedStyle(el).userSelect)
    assert.equal(await userSelect('[data-setting="changelog"]'), "none")
    assert.equal(await userSelect('[data-setting="update"]'), "none")
    assert.equal(await userSelect("[data-changelog-open]"), "none")
    assert.equal(await userSelect("[data-settings-done]"), "none")
    assert.equal(await userSelect('[data-settings-group="Usage"] h2'), "auto", "a heading that is no target keeps its text")
    await tapOn("[data-settings-done]")
    await settle()

    // The model picker over the new-thread page is a layer too: Back closes it and leaves the page up.
    await tapOn("[data-mobile-new-thread]")
    await page.waitForSelector("[data-phone-profile-chip]")
    await settle()
    const composeUrl = page.url()
    await tapOn("[data-phone-profile-chip]")
    await page.waitForSelector("[data-mobile-model-row]")
    await settle()
    await back()
    assert.equal(await page.$("[data-mobile-model-row]"), null, "Back closed the model picker")
    assert.ok(await page.$("[data-phone-profile-chip]"), "and left the new-thread page up")
    assert.equal(page.url(), composeUrl)
    // And the new-thread page is a layer over the board: Back closes it and leaves the board.
    await back()
    assert.equal(await page.$("[data-phone-profile-chip]"), null, "Back closed the new-thread page")
    assert.ok(await page.$("[data-mobile-board]"), "and left the board up")
    assert.equal(page.url(), boardUrl)

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

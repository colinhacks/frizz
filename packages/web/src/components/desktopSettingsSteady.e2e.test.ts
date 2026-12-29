import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

// The computer's readings are the last rows of the desktop's Settings, because the battery's comes with its first
// reading, and it stands from then on (MachineRows BatteryRow). So no setting, and not the changelog beside them, may
// move while a reading arrives, goes missing or comes back, wherever the drawer is scrolled.
//
// Point it at the BOARD URL of an isolated adhoc-stack (`nub scripts/adhoc-stack.mjs --port=… --project=…`).
// The readings are simulated.
//   FRIZZ_DESKTOP_SETTINGS_E2E_URL=<board URL> nub run test packages/web/src/components/desktopSettingsSteady.e2e.test.ts
const url = process.env.FRIZZ_DESKTOP_SETTINGS_E2E_URL

const READING = { disk: { totalBytes: 500e9, freeBytes: 200e9, readAt: 0 }, uptimeSec: 90_000, cpuBusy: 0.3, cpus: 8, memory: { freeShare: 0.5, totalBytes: 16 * 2 ** 30 } }
const BATTERY = { share: 0.8, state: "charging" }

test("no reading of the computer moves the desktop's settings", { skip: !url, timeout: 90_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page: Page = await browser.newPage()
    let release: (body: unknown) => void = () => {}
    let asked: () => void = () => {}
    let waiting = new Promise<void>((resolve) => (asked = resolve))
    await page.setRequestInterception(true)
    page.on("request", (request) => {
      if (!new URL(request.url()).pathname.endsWith("/rpc/machineStatus")) return request.continue()
      release = (result) => request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ result }) }).catch(() => {})
      asked()
    })
    await page.setViewport({ width: 1280, height: 900 })

    // Each reading is held until the test sends it, and the next ask says the page has drawn it.
    const send = async (reading: unknown) => {
      await waiting
      waiting = new Promise((resolve) => (asked = resolve))
      release(reading)
      await waiting
    }
    const look = () => page.evaluate(() => ({
      theme: document.querySelector("[data-setting='theme']")!.getBoundingClientRect().top,
      changelog: document.querySelector("[data-setting='changelog']")!.getBoundingClientRect().top,
      battery: document.querySelector("[data-battery-meter]") !== null,
    }))
    const openSettings = async () => {
      await page.goto(url!, { waitUntil: "domcontentloaded" })
      waiting = new Promise((resolve) => (asked = resolve))
      const button = await page.waitForSelector("button[aria-label*='ettings']")
      await button!.evaluate((el) => (el as HTMLElement).click())
      await page.waitForSelector("[data-settings-panel] [data-setting='theme']")
      await waiting
      return look()
    }
    const steady = async (at: Awaited<ReturnType<typeof look>>, reading: unknown, battery: boolean, when: string) => {
      await send(reading)
      assert.deepEqual(await look(), { ...at, battery }, when)
    }

    const laptop = await openSettings()
    assert.equal(laptop.battery, false)
    await steady(laptop, { ...READING, battery: BATTERY }, true, "the first reading")
    // At the drawer's foot, where a shorter list would move everything on screen.
    await page.evaluate(() => document.querySelector("[data-settings-panel] [data-scroll-view]")!.scrollTo({ top: 1e6 }))
    const foot = await look()
    assert.ok(foot.changelog < laptop.changelog, "the drawer scrolled")
    await steady(foot, READING, false, "a reading that missed the battery")
    await steady(foot, { ...READING, battery: BATTERY }, true, "the battery read again")
  } finally {
    await browser.close()
  }
})

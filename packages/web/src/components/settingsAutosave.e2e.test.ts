import assert from "node:assert/strict"
import test from "node:test"

// Runtime coverage for the Settings drawer's AUTOSAVE. There is no Save button any more, so the only
// thing that can prove a change persisted is watching the settingsSet requests leave the page. Skipped
// unless a Vite URL serving the fixtures is provided (same pattern as the other *.e2e.test.ts here):
// start `vite` in packages/web and set FRIZZ_SETTINGS_AUTOSAVE_E2E_URL to its origin.
//
// settings-formatting-fixture records every write on window.__settingsWrites and echoes the payload
// back, so these assertions read the real wire traffic of a real drawer, not a stub of it.
const baseUrl = process.env.FRIZZ_SETTINGS_AUTOSAVE_E2E_URL

type Write = { at: number; body: Record<string, unknown>; ok: boolean }

// "Project sidebar" is a select over two machine settings since 2026-12-04 (SettingsDrawer.tsx): Labeled and
// Icons keep the rail on in that style, and Off turns it off. The fixture starts it Off.
const RAIL_SELECT = '[data-setting="project-rail"] button[aria-label="Project sidebar"]'

/** Open the row's menu and pick one of its options, with the real pointer: Radix opens it on pointerdown. */
async function pickRail(page: import("puppeteer").Page, label: "Labeled" | "Icons" | "Off") {
  await page.click(RAIL_SELECT)
  await page.waitForFunction((want) => [...document.querySelectorAll('[role="menuitemradio"]')].some((el) => el.textContent?.trim() === want), { timeout: 5000 }, label)
  await page.evaluate((want) => {
    [...document.querySelectorAll('[role="menuitemradio"]')].find((el) => el.textContent?.trim() === want)!.setAttribute("data-pick", "")
  }, label)
  await page.click('[role="menuitemradio"][data-pick]')
}

async function launch(query = "") {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  await page.setViewport({ width: 900, height: 1000, deviceScaleFactor: 1 })
  const errors: string[] = []
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
  page.on("pageerror", (e) => errors.push(String(e)))
  try {
    await page.goto(`${baseUrl}/settings-formatting-fixture.html${query}`, { waitUntil: "networkidle0" })
    // The rows that write server settings wait, disabled, for the draft; this one is live once it lands.
    await page.waitForSelector(`${RAIL_SELECT}:not([disabled])`)
  } catch (error) {
    await browser.close()
    throw error
  }
  return { browser, page, errors }
}

const readWrites = (page: import("puppeteer").Page) =>
  page.evaluate(() => (window as unknown as { __settingsWrites: Write[] }).__settingsWrites.map((w) => ({ ...w })))

test("the drawer offers no Save or Cancel — a pick writes on the click", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { browser, page, errors } = await launch()
  try {
    const buttons = await page.evaluate(() =>
      [...document.querySelectorAll("button")].map((b) => (b.textContent ?? "").trim()),
    )
    assert.ok(!buttons.some((label) => /^(Save|Saving…|Cancel)$/.test(label)), `no Save/Cancel button: ${buttons.join("|")}`)

    // Project sidebar: Icons. One discrete intent, so it must be on the wire without a debounce to wait out,
    // and it carries both settings the choice is made of: the rail on, in the squares' style.
    await pickRail(page, "Icons")
    await page.waitForFunction(() => (window as unknown as { __settingsWrites: Write[] }).__settingsWrites.length === 1, { timeout: 2000 })

    const writes = await readWrites(page)
    assert.equal(writes.length, 1, "exactly one write for one click")
    assert.equal(writes[0]!.body.projectRail, true)
    assert.equal(writes[0]!.body.projectRailStyle, "icons")
    // The whole object goes over, not a patch — anything dropped here is a setting silently reset.
    assert.equal(writes[0]!.body.permissionMode, "auto")
    assert.equal(writes[0]!.body.notifications, true)

    // The header reports the save rather than leaving the operator guessing.
    await page.waitForFunction(() => /Saving…|Saved/.test(document.querySelector("header")?.textContent ?? ""), { timeout: 2000 })

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// Removing the Save button removed the operator's own retry. A mutation refused mid-update is
// certified side-effect-free (`retryable` in the envelope), so the drawer has to replay it — otherwise
// restarting Frizz while Settings is open silently discards whatever was changed in that window.
test("a replayable refusal is replayed until it lands, and says so meanwhile", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { browser, page, errors } = await launch("?retryableFailures=1")
  try {
    await pickRail(page, "Icons")
    await page.waitForFunction(() => (window as unknown as { __settingsWrites: Write[] }).__settingsWrites.length === 1, { timeout: 2000 })
    // While the retry is pending the header owns up to it rather than implying the change was stored.
    assert.match(await page.evaluate(() => document.querySelector("header")!.textContent ?? ""), /Couldn't save/)

    await page.waitForFunction(() => (window as unknown as { __settingsWrites: Write[] }).__settingsWrites.length === 2, { timeout: 6000 })
    const writes = await readWrites(page)
    assert.equal(writes[0]!.ok, false, "the first attempt was refused")
    assert.equal(writes[1]!.ok, true, "the replay landed")
    assert.equal(writes[1]!.body.projectRail, true, "the replay carries the same value, not a reverted one")
    assert.equal(writes[1]!.body.projectRailStyle, "icons", "and the same style")
    await page.waitForFunction(() => /Saved/.test(document.querySelector("header")?.textContent ?? ""), { timeout: 2000 })
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// "Wrap code" is the drawer's other kind of row: a BROWSER preference (lib/prefs.ts), not a server
// setting. Its click has to land on the page at once — lib/codeWrap.ts mirrors it onto <html>, where
// the stylesheet reads it — be there again after a reload, before anything renders, and never go over
// the wire. lib/codeBlocks.e2e.test.ts pins what that attribute then does to a code block.
test("wrap code flips the page's attribute on the click, survives a reload, and writes nothing to the server", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { browser, page, errors } = await launch()
  try {
    const read = () => page.evaluate(() => {
      const on = document.querySelector('[data-setting="wrap-code"] [role="switch"]')!.getAttribute("aria-checked") === "true"
      return {
        attribute: document.documentElement.dataset.codeWrap,
        pressed: [on ? "On" : "Off"],
        stored: (JSON.parse(localStorage.getItem("frizz.prefs.v1") ?? "{}") as { wrapCode?: boolean }).wrapCode ?? null,
      }
    })
    // The row is a switch now: pressing "On" or "Off" is a click only when it is not already there.
    const press = (label: string) => page.evaluate((want: string) => {
      const sw = document.querySelector<HTMLElement>('[data-setting="wrap-code"] [role="switch"]')!
      if ((sw.getAttribute("aria-checked") === "true") !== (want === "On")) sw.click()
    }, label)

    // On by default, and the page says so before anyone has touched the row.
    assert.deepEqual(await read(), { attribute: "on", pressed: ["On"], stored: null })

    await press("Off")
    await page.waitForFunction(() => document.documentElement.dataset.codeWrap === "off", { timeout: 2000 })
    assert.deepEqual(await read(), { attribute: "off", pressed: ["Off"], stored: false })

    // A fresh load of the same browser starts off: the attribute is set from localStorage, not from a click.
    await page.reload({ waitUntil: "networkidle0" })
    await page.waitForSelector('[data-setting="wrap-code"] [role="switch"]')
    assert.deepEqual(await read(), { attribute: "off", pressed: ["Off"], stored: false })

    await press("On")
    await page.waitForFunction(() => document.documentElement.dataset.codeWrap === "on", { timeout: 2000 })
    assert.deepEqual(await read(), { attribute: "on", pressed: ["On"], stored: true })

    // Three clicks and a reload, and the server heard none of it.
    assert.deepEqual(await readWrites(page), [])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// The drawer has no free-text field any more: the triage prompt — the one DEBOUNCED input — moved to
// the GitHub picker's own settings popover on 2026-09-19, and its one-write-per-burst, flush-on-close
// and reset-to-unset behaviours are pinned there (githubPromptPopover.e2e.test.ts). What is left here
// is what the drawer still does: discrete controls that write on the click, and the replay above.
test("the drawer carries no prompt editor and no tab strip", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { browser, page, errors } = await launch()
  try {
    assert.equal(await page.evaluate(() => document.querySelectorAll("textarea").length), 0)
    assert.equal(await page.evaluate(() => document.querySelectorAll('[role="tab"]').length), 0)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

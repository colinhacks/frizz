import assert from "node:assert/strict"
import test from "node:test"

// Point at the BOARD URL of an isolated adhoc-stack, never the live instance. The usage readings are
// answered here, late on purpose, so what is measured is the card before and after they land.
// Start with `nub scripts/adhoc-stack.mjs --port=49641 --project=/path/to/disposable/demo`, then run
// `FRIZZ_USAGE_CARD_E2E_URL=<board URL> nub run test packages/web/src/components/usageCard.e2e.test.ts`.
//
// The phone's Settings Usage group must not move by a pixel as its readings arrive: on main it pushed every
// setting below it down 103px when the reading came 1.5s late (2026-12-01, colinhacks/frizz#142). A device with nothing kept draws a placeholder of
// the reading's shape; a device with a kept reading draws that. Either way the fresh reading replaces it
// in place.
const url = process.env.FRIZZ_USAGE_CARD_E2E_URL

const NOW_S = Math.floor(Date.now() / 1000)
// The first phase's reading carries the note an idle server cache answers with once, and the second's drops
// it, as the next poll does: the kept reading has the note and the fresh one does not.
const NOTE = "Refreshing · last updated 12m ago"
const QUOTA = {
  claude: { status: "ok", planType: "max", windows: [{ key: "5h", label: "5h", usedPercent: 34, resetsAt: NOW_S + 3 * 3600 }, { key: "weekly", label: "Weekly", usedPercent: 61, resetsAt: NOW_S + 3 * 86400 }] },
  codex: { status: "ok", planType: "pro", windows: [{ key: "5h", label: "5h", usedPercent: 12, resetsAt: NOW_S + 4 * 3600 }, { key: "weekly", label: "Weekly", usedPercent: 47, resetsAt: NOW_S + 5 * 86400 }] },
}
const AUTH = { claude: "authed", codex: "authed", emails: {} }
const OPENCODE = { status: "ok", cost: 5.87, tokens: 807842, sessions: 3 }
const PREFS = { backend: "claude", claude: {}, codex: {} }

test("the phone's Usage group keeps one height while its readings land", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    // Hold even the board's prefetch until the sheet is measured. A fixed delay can expire before
    // Settings opens on a busy machine, skipping the kept reading entirely.
    let readingsReady: Promise<void>
    let quotaNote: string | undefined = NOTE
    let readingsAnswered = 0
    await page.setRequestInterception(true)
    page.on("request", async (request) => {
      const name = new URL(request.url()).pathname.match(/\/rpc\/([A-Za-z]+)$/)?.[1]
      const body = name === "quota" ? { ...QUOTA, claude: { ...QUOTA.claude, detail: quotaNote } } : name === "authStatus" ? AUTH : name === "opencodeUsage" ? OPENCODE : name === "dispatchPreferencesGet" && request.method() === "GET" ? PREFS : undefined
      if (!body) return request.continue()
      if (name === "quota" || name === "opencodeUsage") {
        await readingsReady
        readingsAnswered++
      }
      return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ result: body }) })
    })
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })

    const group = '[data-settings-group="Usage"]'
    const reading = () => page.$eval(group, (el) => ({
      height: el.getBoundingClientRect().height,
      placeholder: Boolean(el.querySelector("[data-usage-placeholder]")),
      placeholders: el.querySelectorAll("[data-usage-placeholder]").length,
      // "" while Claude's note is drawn, "checked" while the line says when the reading was checked.
      note: el.querySelector('[data-usage-provider="claude"] [data-quota-detail]')?.getAttribute("data-quota-detail") ?? null,
      blocks: [...el.querySelectorAll<HTMLElement>("[data-usage-provider]")].map((b) => b.dataset.usageProvider),
    }))
    const openSettingsAndMeasure = async () => {
      let release!: () => void
      readingsReady = new Promise<void>((resolve) => { release = resolve })
      readingsAnswered = 0
      await page.goto(url!, { waitUntil: "domcontentloaded" })
      await page.waitForSelector("[data-mobile-board]")
      await page.click("[data-mobile-settings]")
      await page.waitForSelector(group)
      // A box measured mid-rise carries the transform's float noise.
      await page.waitForFunction(() => {
        const sheet = document.querySelector<HTMLElement>("[data-settings-sheet]")!
        return sheet.style.transform === "translateY(0%)" && sheet.getAnimations().length === 0
      })
      const first = await reading()
      release()
      await page.waitForFunction((note) =>
        !document.querySelector("[data-usage-placeholder]") &&
        document.querySelector('[data-usage-provider="claude"] [data-quota-detail]')?.getAttribute("data-quota-detail") === note,
      { timeout: 20_000 }, quotaNote ? "" : "checked")
      assert.ok(readingsAnswered > 0, "the readings were asked for and answered")
      return { first, last: await reading() }
    }

    // The fresh browser profile has nothing kept: a placeholder, then the reading, at one height.
    const fresh = await openSettingsAndMeasure()
    assert.equal(fresh.first.placeholder, true, "nothing kept, so the card opens on its placeholder")
    assert.equal(fresh.first.placeholders, fresh.first.blocks.length, `every block is a placeholder: ${JSON.stringify(fresh.first)}`)
    assert.ok(fresh.first.blocks.includes("claude"), JSON.stringify(fresh.first))
    assert.equal(fresh.last.note, "", "the fresh reading's note is drawn")
    assert.equal(fresh.last.height, fresh.first.height, `the placeholder is the reading's height: ${JSON.stringify(fresh)}`)

    // The same device again, with the readings late: it opens on the kept reading, and the fresh one
    // changes nothing but the text.
    // A minute old, so the queries refetch it rather than trust it as fresh.
    await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("frizz.usage.v1")!) as Record<string, { at?: number }>
      for (const entry of Object.values(saved)) if (entry && typeof entry.at === "number") entry.at -= 60_000
      localStorage.setItem("frizz.usage.v1", JSON.stringify(saved))
    })
    quotaNote = undefined
    const kept = await openSettingsAndMeasure()
    assert.equal(kept.first.placeholder, false, "the kept reading is drawn at once")
    assert.deepEqual([kept.first.note, kept.last.note], ["", "checked"], "the kept note goes when the fresh reading lands without one")
    assert.equal(kept.last.height, kept.first.height, `the fresh reading lands in place: ${JSON.stringify(kept)}`)
    assert.equal(kept.first.height, fresh.last.height)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

import assert from "node:assert/strict"
import test from "node:test"

// WHAT ONE KEYSTROKE COSTS IN THE PROMPT BOX. Every box in the app is a `Composer`, and a keystroke in it
// used to render it twice and force four layouts: `noteCaret` stored a fresh but equal caret object from
// `onChange` and again from the `select` event after it, and the auto-grow effect depended on the value,
// so every character rebuilt a ResizeObserver, a frame and a `fonts.ready` callback that each measured
// the textarea again (colinhacks/frizz#105). Neither showed in the code as a cost; both showed here.
// So this pins the whole class rather than those two effects: whatever new effect, observer or state
// update lands on the keystroke path, a count moves.
//
// Drives dispatch-composer-profile-fixture. Skipped unless FRIZZ_COMPOSER_KEYSTROKE_BUDGET_E2E_URL names
// a vite serving the fixtures (scripts/e2e-web.mjs sets it).
const baseUrl = process.env.FRIZZ_COMPOSER_KEYSTROKE_BUDGET_E2E_URL

// Renders come from the dev render scan (src/perf-scan.ts, `?scan=1`). Forced measurements are reads of
// the textarea's `scrollHeight`, which `snapHeight` makes and which flush layout; real layouts come from
// Chromium's own LayoutCount.
const PROBE = `(() => {
  const c = window.__keystrokeProbe = { on: false, scrollHeight: 0 }
  const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")
  Object.defineProperty(Element.prototype, "scrollHeight", { ...scrollHeight, get() {
    if (c.on && this instanceof HTMLTextAreaElement) c.scrollHeight++
    return scrollHeight.get.call(this)
  } })
})()`

type Probe = { on: boolean; scrollHeight: number }
type Scan = { reset(): void; records: Map<string, { count: number }> }
const TEXT = "Retry the upload with backoff"

for (const viewport of [
  { name: "desktop", width: 1100, height: 900 },
  { name: "a phone-width touch screen", width: 390, height: 844, isMobile: true, hasTouch: true },
]) {
  test(`a keystroke in the prompt box renders it once and measures it once, on ${viewport.name}`, {
    skip: !baseUrl,
    timeout: 60_000,
  }, async () => {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    const browser = await launchHeadless()
    try {
      const page = await browser.newPage()
      await page.setViewport({ ...viewport, deviceScaleFactor: 1 })
      const errors: string[] = []
      page.on("pageerror", (e) => errors.push(String(e)))
      await page.evaluateOnNewDocument(PROBE)
      const cdp = await page.createCDPSession()
      await cdp.send("Performance.enable")
      const layouts = async () => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "LayoutCount")!.value
      await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?scan=1`, { waitUntil: "networkidle0" })
      const box = "textarea[data-surface='newComposer']"
      await page.waitForSelector(box)
      await page.waitForFunction(() => Boolean((window as unknown as { __frizzScan?: Scan }).__frizzScan))
      await page.focus(box)
      // The first character turns an empty box into a draft (the send button arms), one render of its own.
      await page.keyboard.type(TEXT[0])
      await new Promise((resolve) => setTimeout(resolve, 300))

      const before = await layouts()
      await page.evaluate(() => {
        (window as unknown as { __frizzScan: Scan }).__frizzScan.reset();
        (window as unknown as { __keystrokeProbe: Probe }).__keystrokeProbe.on = true
      })
      for (const ch of TEXT.slice(1)) {
        await page.keyboard.type(ch)
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
      await page.evaluate(() => { (window as unknown as { __keystrokeProbe: Probe }).__keystrokeProbe.on = false })
      const forced = (await layouts()) - before
      // The scan reports a commit's renders after it, not inside it.
      await new Promise((resolve) => setTimeout(resolve, 500))
      const counts = await page.evaluate(() => ({
        composer: (window as unknown as { __frizzScan: Scan }).__frizzScan.records.get("Composer")?.count ?? 0,
        scrollHeight: (window as unknown as { __keystrokeProbe: Probe }).__keystrokeProbe.scrollHeight,
      }))

      assert.equal(await page.$eval(box, (el) => (el as HTMLTextAreaElement).value), TEXT, "every character reached the box")
      const typed = TEXT.length - 1
      // Exact, not "at most": a scan that stopped seeing renders must fail here rather than pass every budget.
      assert.equal(counts.composer, typed, `one Composer render per character, not ${counts.composer / typed}`)
      assert.equal(counts.scrollHeight, typed, `one auto-grow measurement per character, not ${counts.scrollHeight / typed}`)
      // The measurement's own layout plus the frame's, with room for one more: 3.0 per character measured on
      // 2026-11-30, against 9.0 before colinhacks/frizz#105.
      assert.ok(forced <= typed * 4, `at most four layouts per character, not ${(forced / typed).toFixed(2)}`)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}

import assert from "node:assert/strict"
import test from "node:test"

// What keeping the running marks running costs the page's main thread, asked of a real browser. The fixture
// draws every mark the app animates for as long as something runs (the rail's box spinners, the project
// rail's rings, the home screen tile's ring, the working shimmer) and nothing else that moves. Each must be
// one the compositor runs. An animation of a stroke, a background or a custom property costs a style pass
// per frame (infiniteAnimations.guard.test.ts refuses those in the source; this proves the browser
// agrees). Each mark must also really move: held at two instants of its lap, its own crop must differ.
//
// Composited animations are not quite free on a React page: React listens for `animationiteration` at its
// root, and while anything listens for it Chrome looks in on running animations several times a second to
// find their iteration boundaries (a bare page with one such listener and one rotating box: 24 style passes
// in 4s; without the listener, none). That is the floor the bound below allows for.
//
//   cd packages/web && nubx vite --port 5951 --strictPort
//   FRIZZ_RUNNING_ANIMATIONS_E2E_URL=http://127.0.0.1:5951 nub run test packages/web/src/components/runningAnimations.e2e.test.ts
const baseUrl = process.env.FRIZZ_RUNNING_ANIMATIONS_E2E_URL

test("the running marks turn without a style pass per frame", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    for (const [device, viewport] of [
      ["desktop", { width: 700, height: 600, deviceScaleFactor: 2 }],
      ["phone", { width: 390, height: 700, deviceScaleFactor: 3, isMobile: true, hasTouch: true }],
    ] as const) {
      const page = await browser.newPage()
      const errors: string[] = []
      page.on("pageerror", (error) => errors.push(String(error)))
      await page.setViewport(viewport)
      await page.goto(`${baseUrl}/running-animations-fixture.html`, { waitUntil: "networkidle0" })
      await page.waitForFunction(() => document.querySelectorAll("[data-shot]").length === 4)
      const marks = await page.$$eval("[data-mark]", (els) => els.map((el) => el.getAttribute("data-mark")!))
      // Three spinners, five rail rings, two tile rings and two shimmers.
      assert.equal(marks.length, 12, `${device}: the fixture draws ${marks.length} marks`)
      await new Promise((resolve) => setTimeout(resolve, 500))

      // 1. What they cost while they run.
      const cdp = await page.createCDPSession()
      await cdp.send("Performance.enable")
      const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m: { name: string; value: number }) => [m.name, m.value]))
      const start = await metrics()
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      const end = await metrics()
      const recalcs = end.RecalcStyleCount - start.RecalcStyleCount
      // On the main thread these cost one pass per frame: 240 in 2s here (2026-12-18). On the compositor, only
      // the iteration checks above: about 7 a second.
      assert.ok(recalcs < 60, `${device}: ${recalcs} style recalculations in 2s while the marks ran`)

      // 2. That EACH ONE moves: every animation on the page held at one instant of its lap and then at another,
      //    and each mark's crop compared on its own, so one mark standing still is named even while the rest
      //    turn. 0.6s and 0.8s are 12 of the spinners' 66 frames apart, 65° of the tile ring's turn, and both
      //    inside the stretch where the shimmer's band is on its text, at whatever width.
      const at = async (ms: number) => {
        await page.evaluate((ms) => {
          for (const animation of document.getAnimations()) {
            animation.pause()
            animation.currentTime = ms
          }
        }, ms)
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(true))))
        const crops: Record<string, string> = {}
        for (const handle of await page.$$("[data-mark]")) {
          const name = await handle.evaluate((el) => el.getAttribute("data-mark")!)
          crops[name] = Buffer.from(await handle.screenshot({ encoding: "binary" })).toString("base64")
        }
        return crops
      }
      const early = await at(600)
      const late = await at(800)
      const still = marks.filter((mark) => early[mark] === late[mark])
      assert.deepEqual(still, [], `${device}: these marks drew the same picture at two instants of their lap`)
      assert.deepEqual(errors, [])
      await page.close()
    }
  } finally {
    await browser.close()
  }
})

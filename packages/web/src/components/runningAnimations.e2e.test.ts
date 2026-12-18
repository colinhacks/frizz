import assert from "node:assert/strict"
import test from "node:test"

// What keeping the running marks running costs the page's main thread, asked of a real browser. The fixture
// draws every mark the app animates for as long as something runs (the rail's box spinners, the project
// rail's rings, the home screen tile's ring, the working shimmer) and nothing else that moves. Each must be
// one the compositor runs. An animation of a stroke, a background or a custom property costs a style pass
// per frame (infiniteAnimations.guard.test.ts refuses those in the source; this proves the browser
// agrees). The marks must also really move, so two screenshots a fraction of a lap apart must differ.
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
      const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)
      // Three spinners, five rail rings, two tile rings and two shimmers: at least one animation each.
      assert.ok(running >= 12, `${device}: only ${running} animations running`)
      await new Promise((resolve) => setTimeout(resolve, 500))

      const cdp = await page.createCDPSession()
      await cdp.send("Performance.enable")
      const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m: { name: string; value: number }) => [m.name, m.value]))
      const shot = async () => Buffer.from(await page.screenshot({ encoding: "binary" })).toString("base64")
      const start = await metrics()
      const first = await shot()
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      const second = await shot()
      const end = await metrics()
      const recalcs = end.RecalcStyleCount - start.RecalcStyleCount
      assert.notEqual(first, second, `${device}: nothing moved in 2s`)
      // On the main thread these cost one pass per frame: 240 in 2s here (2026-12-18). On the compositor, only
      // the iteration checks above: about 7 a second.
      assert.ok(recalcs < 60, `${device}: ${recalcs} style recalculations in 2s while the marks ran`)
      assert.deepEqual(errors, [])
      await page.close()
    }
  } finally {
    await browser.close()
  }
})

import assert from "node:assert/strict"
import test from "node:test"

// What keeping the running marks running costs the page's main thread, asked of a real browser. The fixture
// draws every mark the app animates for as long as something runs (the rail's box spinners, the project
// rail's rings, the home screen tile's ring, the working shimmer) and nothing else that moves. Each must be
// one the compositor runs. An animation of a stroke, a background or a custom property costs a style pass
// per frame (infiniteAnimations.guard.test.ts refuses those in the source; this proves the browser
// agrees). Every spinner and ring must be at the same point of its lap as the others, including ones that
// mounted later. Each mark must also run on its own clock through that window, and really move: held at two
// instants of its lap, its own crop must differ.
//
// Composited animations are not quite free on a React page: React listens for `animationiteration` at its
// root, and while anything listens for it Chrome looks in on running animations several times a second to
// find their iteration boundaries (a bare page with one such listener and one rotating box: 24 style passes
// in 4s; without the listener, none). That is the floor the bound below allows for.
//
//   cd packages/web && nubx vite --port 5951 --strictPort
//   FRIZZ_RUNNING_ANIMATIONS_E2E_URL=http://127.0.0.1:5951 nub run test packages/web/src/components/runningAnimations.e2e.test.ts
const baseUrl = process.env.FRIZZ_RUNNING_ANIMATIONS_E2E_URL

test("the running marks turn in step, each one moving, without a style pass per frame", { skip: !baseUrl, timeout: 90_000 }, async () => {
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
      // Four spinners, six rail rings, three tile rings and two shimmers; three of them mount late.
      await page.waitForFunction(() => document.querySelectorAll("[data-mark]").length === 15)
      const marks = await page.$$eval("[data-mark]", (els) => els.map((el) => el.getAttribute("data-mark")!))
      await new Promise((resolve) => setTimeout(resolve, 500))

      // 0. That every spinner and ring is at the same point of its lap, the late ones too: each lap's clock,
      //    read at one instant, modulo the 1.1s lap (lib/sharedLap.ts).
      const outOfStep = async () => {
        const laps = await page.evaluate(() => {
          const out: Record<string, number> = {}
          for (const animation of document.getAnimations()) {
            const name = (animation as Animation & { animationName?: string }).animationName
            if (name !== "frizz-box-spinner-lap" && name !== "frizz-tile-badge-lap") continue
            const mark = (animation.effect as KeyframeEffect | null)?.target?.closest("[data-mark]")?.getAttribute("data-mark")
            if (mark) out[mark] = Number(animation.currentTime ?? 0) % 1100
          }
          return out
        })
        assert.equal(Object.keys(laps).length, 13, `${device}: laps found on ${Object.keys(laps).join(", ")}`)
        const lead = laps.spinner
        return Object.entries(laps)
          .map(([mark, at]) => [mark, Math.round(Math.min(Math.abs(at - lead), 1100 - Math.abs(at - lead)))] as const)
          .filter(([, ms]) => ms > 1)
      }
      assert.deepEqual(await outOfStep(), [], `${device}: these marks are this many ms of the lap away from the first spinner`)
      // A lap the stylesheet takes away and gives back, with no remount, rejoins the others: reduced motion
      // stops the tile rings' turn, and turning it off again starts each a new one (sharedLap.ts).
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
      await new Promise((resolve) => setTimeout(resolve, 370))
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }])
      await new Promise((resolve) => setTimeout(resolve, 300))
      assert.deepEqual(await outOfStep(), [], `${device}: after reduced motion came and went, these marks are this many ms of the lap away`)
      // So does one under something hidden and shown again (`display: none` ends every animation inside it).
      // The spinners and rail rings also come back through the offscreen pause; the tile rings only this way.
      for (const display of ["none", ""]) {
        await page.evaluate((display) => {
          for (const shot of document.querySelectorAll<HTMLElement>('[data-shot="spinners"], [data-shot="rail-rings"], [data-shot="tile-rings"]')) shot.style.display = display
        }, display)
        await new Promise((resolve) => setTimeout(resolve, display ? 370 : 300))
      }
      assert.deepEqual(await outOfStep(), [], `${device}: after being hidden and shown, these marks are this many ms of the lap away`)

      // 1. What they cost while they run.
      const cdp = await page.createCDPSession()
      await cdp.send("Performance.enable")
      const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m: { name: string; value: number }) => [m.name, m.value]))
      // Each animation's clock as the window opens, kept on the page so the same animations are read at its close.
      await page.evaluate(() => {
        ;(window as unknown as { clocks: Map<Animation, number> }).clocks = new Map(document.getAnimations().map((a) => [a, Number(a.currentTime ?? 0)]))
      })
      const start = await metrics()
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      const end = await metrics()
      const recalcs = end.RecalcStyleCount - start.RecalcStyleCount
      // On the main thread these cost one pass per frame: 240 in 2s here (2026-12-18). On the compositor, only
      // the iteration checks above: about 7 a second.
      assert.ok(recalcs < 60, `${device}: ${recalcs} style recalculations in 2s while the marks ran`)

      // 2. That each one RAN through that window by itself: some animation on the mark, inside it or on one of
      //    its pseudo-elements kept time for most of the 2s. A paused animation (`animation-play-state`) holds
      //    its clock, and so does a mark with no animation at all; the seek below would move the first anyway.
      const ran = await page.evaluate(() => {
        const out: Record<string, number> = {}
        for (const [animation, before] of (window as unknown as { clocks: Map<Animation, number> }).clocks) {
          const mark = (animation.effect as KeyframeEffect | null)?.target?.closest("[data-mark]")?.getAttribute("data-mark")
          if (mark) out[mark] = Math.max(out[mark] ?? 0, Number(animation.currentTime ?? 0) - before)
        }
        return out
      })
      const idle = marks.filter((mark) => !((ran[mark] ?? 0) > 1_500))
      assert.deepEqual(idle, [], `${device}: these marks ran no animation through 2s on their own`)

      // 3. That EACH ONE moves: every animation on the page held at one instant of its lap and then at another,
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

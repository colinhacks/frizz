import assert from "node:assert/strict"
import test from "node:test"

// PROGRESSIVE SWIPE-TO-SNOOZE ON THE PHONE BOARD (MobileBoard SwipeRow, lib/swipeSnooze.ts).
//
// Swiping a row left uncovers Snooze (starting at 1h) and Done; continuing further left steps through
// SNOOZE_PRESETS (1h → Tomorrow → 1d → 3d → 1w), stretching the Snooze tile flush with the row. Releasing
// settles the row open with that preset locked onto Snooze for a confirming tap, and Settings › Queue no
// longer carries a "Snooze length" row. Real server, real board, real touch gestures:
//
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs a> > stack.log 2>&1
//   nub scripts/seed-phone-board.mjs --home=<home> --project=<launcher.id>=<launcher.dir>=4,3,5,4,3,12
//   FRIZZ_PHONE_SWIPE_SNOOZE_E2E_URL=http://127.0.0.1:<port>/project/<a's slug> nub run test <this file>
const url = process.env.FRIZZ_PHONE_SWIPE_SNOOZE_E2E_URL?.replace(/\/$/, "")

type Page = Awaited<ReturnType<Awaited<ReturnType<typeof import("../../../../scripts/lib/headless-browser.mjs").launchHeadless>>["newPage"]>>

async function dragRow(page: Page, rowSelector: string, startX: number, moves: readonly number[], release = true) {
  const y = await page.$eval(rowSelector, (el) => {
    const r = el.getBoundingClientRect()
    return r.y + r.height / 2
  })
  await page.touchscreen.touchStart(startX, y)
  for (const x of moves) {
    await page.touchscreen.touchMove(x, y)
    await new Promise((r) => setTimeout(r, 12))
  }
  if (release) await page.touchscreen.touchEnd()
  return y
}

function steps(from: number, to: number, count = 12): number[] {
  return Array.from({ length: count }, (_, i) => from + ((to - from) * (i + 1)) / count)
}

test("swiping further left steps the snooze duration, locks on release, and snoozes on confirm", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const origin = new URL(url!).origin
  const rpc = createRpcClient(`${origin}/`)
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(20_000)
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })

    await page.goto(url!, { waitUntil: "networkidle2" })
    await page.waitForSelector('[data-mobile-row-list="queue"]')
    await new Promise((r) => setTimeout(r, 300))

    // Settings › Queue no longer offers a fixed Snooze length row.
    await page.tap("[data-mobile-settings]")
    await page.waitForSelector('[data-settings-group="Queue"]', { visible: true })
    assert.equal(await page.$('[data-setting="snooze-length"]'), null, "Snooze length is gone from Queue settings")
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => document.querySelector('[data-settings-group="Queue"]') === null, { timeout: 5_000 })

    const readSnooze = (slug: string) =>
      page.$eval(`[data-mobile-thread-row="${slug}"]`, (el) => {
        const container = el.parentElement!.parentElement!
        const button = container.querySelector<HTMLElement>("[data-mobile-swipe-snooze]")!
        const fg = el.parentElement!.getBoundingClientRect()
        const btn = button.getBoundingClientRect()
        return {
          preset: button.dataset.mobileSwipeSnoozePreset,
          step: Number(button.dataset.mobileSwipeStep),
          label: button.textContent?.trim(),
          width: Math.round(btn.width),
          seamGap: Math.round(btn.left - fg.right),
          inert: button.parentElement!.hasAttribute("inert"),
        }
      })

    // 1. Casual left swipe opens on 1h and confirming snoozes ~1h out.
    const queueRow = '[data-mobile-row-list="queue"][data-mobile-thread-row]'
    const firstSlug = await page.$eval(queueRow, (el) => el.getAttribute("data-mobile-thread-row")!)
    await dragRow(page, `[data-mobile-thread-row="${firstSlug}"]`, 340, steps(340, 200))
    await new Promise((r) => setTimeout(r, 260))
    const openFirst = await readSnooze(firstSlug)
    assert.equal(openFirst.preset, "1h")
    assert.equal(openFirst.step, 0)
    assert.equal(openFirst.width, 76)
    assert.equal(openFirst.inert, false)

    const before1h = Date.now()
    await page.$eval(`[data-mobile-thread-row="${firstSlug}"]`, (el) =>
      el.parentElement!.parentElement!.querySelector<HTMLButtonElement>("[data-mobile-swipe-snooze]")!.click(),
    )
    await page.waitForFunction((slug) => !document.querySelector(`[data-mobile-thread-row="${slug}"]`), { timeout: 10_000 }, firstSlug)
    const boardAfter1h = (await rpc.query("board")) as { threads: { id: string; snoozedUntil?: string }[] }
    const snoozed1h = boardAfter1h.threads.find((t) => t.id === firstSlug)
    assert.ok(snoozed1h?.snoozedUntil, "first thread got a snoozedUntil timestamp")
    const delta1h = Date.parse(snoozed1h.snoozedUntil) - before1h
    assert.ok(delta1h > 50 * 60_000 && delta1h < 70 * 60_000, `1h swipe snoozed ~1h out (got ${Math.round(delta1h / 60_000)}m)`)

    // 2. Pulling further left walks every preset (1h → Tomorrow → 1d → 3d → 1w), stretches flush with
    //    no gap, dials back on reverse drag (1w → 3d), settles open holding 3d, and confirms ~3d on tap.
    const secondSlug = await page.$eval(queueRow, (el) => el.getAttribute("data-mobile-thread-row")!)
    assert.notEqual(secondSlug, firstSlug)
    const rowSel = `[data-mobile-thread-row="${secondSlug}"]`
    const y = await dragRow(page, rowSel, 360, steps(360, 210), false) // dist 150 → 1h
    assert.equal((await readSnooze(secondSlug)).preset, "1h")

    const observed: string[] = ["1h"]
    for (const targetX of [180, 152, 124, 96]) {
      for (const x of steps(targetX + 28, targetX, 4)) {
        await page.touchscreen.touchMove(x, y)
        await new Promise((r) => setTimeout(r, 10))
      }
      const state = await readSnooze(secondSlug)
      observed.push(state.preset!)
      assert.ok(Math.abs(state.seamGap) <= 1, `no seam gap at ${state.preset}: ${state.seamGap}px`)
      assert.ok(state.width > 76, `snooze tile stretches while pulling past open (${state.preset}: ${state.width}px)`)
    }
    assert.deepEqual(observed, ["1h", "tomorrow", "1d", "3d", "1w"], "steps through every SNOOZE_PRESETS entry")

    // Reverse slightly from 1w (x=96, dist=264) back to 3d (x=124, dist=236), then release.
    for (const x of steps(96, 124, 5)) {
      await page.touchscreen.touchMove(x, y)
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.equal((await readSnooze(secondSlug)).preset, "3d", "dragging slightly right dials back down")
    await page.touchscreen.touchEnd()
    await new Promise((r) => setTimeout(r, 300))

    const settled3d = await readSnooze(secondSlug)
    assert.equal(settled3d.preset, "3d", "release locks the chosen preset onto the Snooze button")
    assert.equal(settled3d.width, 76, "settles back to the resting action width")
    assert.equal(settled3d.inert, false)

    const before3d = Date.now()
    await page.$eval(rowSel, (el) =>
      el.parentElement!.parentElement!.querySelector<HTMLButtonElement>("[data-mobile-swipe-snooze]")!.click(),
    )
    await page.waitForFunction((slug) => !document.querySelector(`[data-mobile-thread-row="${slug}"]`), { timeout: 10_000 }, secondSlug)
    const boardAfter3d = (await rpc.query("board")) as { threads: { id: string; snoozedUntil?: string }[] }
    const snoozed3d = boardAfter3d.threads.find((t) => t.id === secondSlug)
    assert.ok(snoozed3d?.snoozedUntil, "second thread got a snoozedUntil timestamp")
    const delta3d = Date.parse(snoozed3d.snoozedUntil) - before3d
    const threeDaysMs = 3 * 24 * 60 * 60_000
    assert.ok(Math.abs(delta3d - threeDaysMs) < 5 * 60_000, `3d swipe snoozed ~3d out (off by ${Math.round((delta3d - threeDaysMs) / 1000)}s)`)

    // 3. Re-dragging an already-open row left continues incrementing, and tapping the row closes and resets to 1h.
    const thirdSlug = await page.$eval(queueRow, (el) => el.getAttribute("data-mobile-thread-row")!)
    const thirdSel = `[data-mobile-thread-row="${thirdSlug}"]`
    await dragRow(page, thirdSel, 340, steps(340, 200))
    await new Promise((r) => setTimeout(r, 260))
    assert.equal((await readSnooze(thirdSlug)).preset, "1h")
    // Drag left 45px from the open row: 152 + 45 = 197 → 1d.
    await dragRow(page, thirdSel, 180, steps(180, 135))
    await new Promise((r) => setTimeout(r, 260))
    assert.equal((await readSnooze(thirdSlug)).preset, "1d", "second leftward drag on an open row increments")
    // Tap the row to close it, then re-open casually → back to 1h.
    const y3 = await page.$eval(thirdSel, (el) => { const r = el.getBoundingClientRect(); return r.y + r.height / 2 })
    await page.touchscreen.tap(60, y3)
    await new Promise((r) => setTimeout(r, 300))
    await dragRow(page, thirdSel, 340, steps(340, 200))
    await new Promise((r) => setTimeout(r, 260))
    assert.equal((await readSnooze(thirdSlug)).preset, "1h", "closing resets the preset back to 1h")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

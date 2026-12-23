import assert from "node:assert/strict"
import test from "node:test"

// PROGRESSIVE SWIPE-TO-SNOOZE ON THE PHONE BOARD (MobileBoard SwipeRow, lib/swipeSnooze.ts).
//
// Swiping a row left uncovers Snooze (starting at 1h) and Done; continuing further left scrubs through every
// hour (1h..23h) and day up to a week (1d..6d, 1w), stretching the Snooze tile flush with the row. Releasing
// settles the row open with that span locked onto Snooze for a confirming tap, and Settings › Queue carries
// neither Snooze length nor Show. Real server, real board, real touch gestures:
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
    await new Promise((r) => setTimeout(r, 10))
  }
  if (release) await page.touchscreen.touchEnd()
  return y
}

function steps(from: number, to: number, count = 12): number[] {
  return Array.from({ length: count }, (_, i) => from + ((to - from) * (i + 1)) / count)
}

test("swiping further left scrubs every hour through 1w, locks on release, and snoozes on confirm", { skip: !url, timeout: 120_000 }, async () => {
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
    await page.waitForSelector('[data-mobile-row-list="queue"][data-mobile-thread-row]')
    await new Promise((r) => setTimeout(r, 300))

    // Settings › Queue carries neither Snooze length nor the phone-only Show filter.
    await page.tap("[data-mobile-settings]")
    await page.waitForSelector('[data-settings-group="Queue"]', { visible: true })
    assert.equal(await page.$('[data-setting="snooze-length"]'), null, "Snooze length is gone from Queue settings")
    assert.equal(await page.$('[data-setting="queue-show"]'), null, "Show is gone from Queue settings")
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
    const boardAfter1h = (await rpc.query("board")) as { threads: { id: string; snooze?: { kind: string; until?: string } }[] }
    const snoozed1h = boardAfter1h.threads.find((t) => t.id === firstSlug)
    assert.ok(snoozed1h?.snooze?.until, "first thread got a clock snooze")
    const delta1h = Date.parse(snoozed1h.snooze.until) - before1h
    assert.ok(delta1h > 50 * 60_000 && delta1h < 70 * 60_000, `1h swipe snoozed ~1h out (got ${Math.round(delta1h / 60_000)}m)`)

    // 2. Pulling further left scrubs through every hour (1h..23h) and day through 1w with zero seam gap,
    //    dials back to 7h on reverse drag, settles open holding 7h, and confirms ~7h on tap.
    const secondSlug = await page.$eval(queueRow, (el) => el.getAttribute("data-mobile-thread-row")!)
    assert.notEqual(secondSlug, firstSlug)
    const rowSel = `[data-mobile-thread-row="${secondSlug}"]`
    const startX = 360
    const y = await dragRow(page, rowSel, startX, steps(startX, startX - 150, 10), false) // dist 150 → 1h
    assert.equal((await readSnooze(secondSlug)).preset, "1h")

    const observed = new Set<string>(["1h"])
    for (let dist = 164; dist <= 304; dist += 5) {
      await page.touchscreen.touchMove(startX - dist, y)
      await new Promise((r) => setTimeout(r, 8))
      const state = await readSnooze(secondSlug)
      observed.add(state.preset!)
      assert.ok(Math.abs(state.seamGap) <= 1, `no seam gap at ${state.preset}: ${state.seamGap}px`)
      assert.ok(state.width > 76, `snooze tile stretches while pulling past open (${state.preset}: ${state.width}px)`)
    }
    const expected = [
      "1h", "2h", "3h", "4h", "5h", "6h", "7h", "8h", "9h", "10h", "11h", "12h",
      "13h", "14h", "15h", "16h", "17h", "18h", "19h", "20h", "21h", "22h", "23h",
      "1d", "2d", "3d", "4d", "5d", "6d", "1w",
    ]
    assert.deepEqual([...observed], expected, "scrubs every single hour 1h..23h and day 1d..6d through 1w")

    // Reverse back to 7h (step 6: dist = 162 + 5 * 5 + 2 = 189), then release.
    for (const x of steps(startX - 304, startX - 189, 10)) {
      await page.touchscreen.touchMove(x, y)
      await new Promise((r) => setTimeout(r, 8))
    }
    assert.equal((await readSnooze(secondSlug)).preset, "7h", "dragging right dials back to an exact hour")
    await page.touchscreen.touchEnd()
    await new Promise((r) => setTimeout(r, 300))

    const settled7h = await readSnooze(secondSlug)
    assert.equal(settled7h.preset, "7h", "release locks 7h onto the Snooze button")
    assert.equal(settled7h.width, 76, "settles back to the resting action width")
    assert.equal(settled7h.inert, false)

    const before7h = Date.now()
    await page.$eval(rowSel, (el) =>
      el.parentElement!.parentElement!.querySelector<HTMLButtonElement>("[data-mobile-swipe-snooze]")!.click(),
    )
    await page.waitForFunction((slug) => !document.querySelector(`[data-mobile-thread-row="${slug}"]`), { timeout: 10_000 }, secondSlug)
    const boardAfter7h = (await rpc.query("board")) as { threads: { id: string; snooze?: { kind: string; until?: string } }[] }
    const snoozed7h = boardAfter7h.threads.find((t) => t.id === secondSlug)
    assert.ok(snoozed7h?.snooze?.until, "second thread got a clock snooze")
    const delta7h = Date.parse(snoozed7h.snooze.until) - before7h
    const sevenHoursMs = 7 * 60 * 60_000
    assert.ok(Math.abs(delta7h - sevenHoursMs) < 5 * 60_000, `7h swipe snoozed ~7h out (off by ${Math.round((delta7h - sevenHoursMs) / 1000)}s)`)

    // 3. Re-dragging an already-open row nudges +1h per 5px past slop without skipping, and closing resets to 1h.
    const thirdSlug = await page.$eval(queueRow, (el) => el.getAttribute("data-mobile-thread-row")!)
    const thirdSel = `[data-mobile-thread-row="${thirdSlug}"]`
    await dragRow(page, thirdSel, 340, steps(340, 200))
    await new Promise((r) => setTimeout(r, 260))
    assert.equal((await readSnooze(thirdSlug)).preset, "1h")
    // Move 10px left to claim slop, then 15px more (3 steps -> 4h).
    await dragRow(page, thirdSel, 180, [175, 170, 165, 160, 155])
    await new Promise((r) => setTimeout(r, 260))
    assert.equal((await readSnooze(thirdSlug)).preset, "4h", "re-dragging an open row steps past slop without skipping")
    // Tap the row to close it, then re-open casually → back to 1h.
    const y3 = await page.$eval(thirdSel, (el) => { const r = el.getBoundingClientRect(); return r.y + r.height / 2 })
    await page.touchscreen.tap(60, y3)
    await new Promise((r) => setTimeout(r, 300))
    await dragRow(page, thirdSel, 340, steps(340, 200))
    await new Promise((r) => setTimeout(r, 260))
    assert.equal((await readSnooze(thirdSlug)).preset, "1h", "closing resets the duration back to 1h")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

import assert from "node:assert/strict"
import test from "node:test"

// A row that lands above the reader holds the reader still by scrolling the page (lib/readerPin), and a
// list whose rows all fit on screen has nothing to hold. iOS Safari leaves such a page a scroll range of
// its own, about 40px, short of the 65px a row needs, so a short Queue that a new ask arrived on was left
// 40px down with its top row half under the header (2026-12-01). Headless Chrome has no such range, so
// this gives the list the same 40px. A list longer than the screen must still be held. Real server, real
// broker, scripted workers resting into a newest-first Queue.
//
// An isolated adhoc-stack over a throwaway repository, with the scripted worker as its `claude`. Never
// point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=/abs/empty-git-repo --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_PHONE_SHORT_LIST_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
const url = process.env.FRIZZ_PHONE_SHORT_LIST_E2E_URL

test("a row arriving above holds a long phone list still and scrolls a short one not at all", { skip: !url, timeout: 300_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${new URL(url!).origin}/`)
  await api.waitForHealth()
  let dispatched = ((await api.query("board")) as { threads: unknown[] }).threads.length
  const dispatch = () => api.mutate("dispatch", {
    prompt: `[script ending=needs paras=1 think=300] row ${dispatched++}`,
    backend: "claude",
    model: "haiku",
    effort: "low",
  })

  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    // Newest first, so an arrival lands above every row.
    await page.evaluateOnNewDocument(() => {
      try { localStorage.setItem("frizz.prefs.v1", JSON.stringify({ queueOrder: "lifo" })) } catch {}
    })
    await page.setViewport({ width: 440, height: 860, isMobile: true, hasTouch: true })

    const rowCount = () => page.evaluate(() => document.querySelectorAll("[data-mobile-board] [data-mobile-thread-row]").length)
    const queueTo = async (n: number) => {
      while (dispatched < n) await dispatch()
      await page.waitForFunction((n) => document.querySelectorAll("[data-mobile-board] [data-mobile-thread-row]").length >= n, { timeout: 60_000 }, n)
      // Past the arrival's opening and any scroll its layout effect queued.
      await new Promise((resolve) => setTimeout(resolve, 800))
    }
    const read = () => page.evaluate(() => ({
      scrollY: Math.round(window.scrollY),
      header: Math.round(document.querySelector("[data-mobile-board-header]")!.getBoundingClientRect().bottom),
      tops: [...document.querySelectorAll("[data-mobile-board] [data-mobile-thread-row]")].map((row) =>
        Math.round((row.closest("[data-row-motion]") ?? row).getBoundingClientRect().top)),
    }))

    // Three rows, every one on screen, and the page left 40px of range as iOS leaves it.
    while (dispatched < 3) await dispatch()
    await page.goto(url!, { waitUntil: "networkidle2" })
    await queueTo(3)
    await page.addStyleTag({ content: "[data-mobile-board-list]{min-height:calc(100dvh + 40px) !important}" })
    const short = await read()
    assert.equal(short.scrollY, 0)
    await queueTo(dispatched + 1)
    const shortAfter = await read()
    assert.equal(shortAfter.scrollY, 0, `a list that fits is not scrolled (top row at ${shortAfter.tops[0]}, header ends at ${shortAfter.header})`)
    assert.equal(shortAfter.tops[0], shortAfter.header, "the arrival opens at the top, wholly in view")

    // Longer than the screen and scrolled into it: the rows on screen hold still as one lands above.
    await queueTo(14)
    await page.evaluate(() => window.scrollTo(0, 200))
    await new Promise((resolve) => setTimeout(resolve, 300))
    const long = await read()
    assert.ok(long.scrollY > 100, `the list scrolls (scrollY ${long.scrollY}); it needs more rows`)
    const count = await rowCount()
    await queueTo(dispatched + 1)
    const longAfter = await read()
    assert.equal(await rowCount(), count + 1)
    assert.ok(Math.abs(longAfter.scrollY - long.scrollY - 65) <= 1, `the page made room above: scrollY ${long.scrollY} → ${longAfter.scrollY}`)
    const onScreen = long.tops.filter((top) => top >= long.header)
    assert.deepEqual(longAfter.tops.slice(1).filter((top) => top >= long.header).slice(0, onScreen.length), onScreen, "the rows on screen did not move")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

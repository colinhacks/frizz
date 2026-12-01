import assert from "node:assert/strict"
import test from "node:test"

// Every list the phone board draws scrolls the window, so each must keep its own place in it
// (lib/pageViewScroll). The Working tab's Done row, tapped from far down the tab, opened the Done list
// already that far down; and Back from the Done list brought the Working tab back wherever the Done list
// had been left. Real server, real board, real history.
//
// An isolated adhoc-stack with eight snoozed and fourteen Done threads, so both lists scroll at 390×420 on
// snoozed rows alone. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo>   (its json line names `home` and `launcher`)
//   nub scripts/seed-console-bands.mjs --home=<home> --project=<launcher.id>=<launcher.dir> --done=14 --snoozed=8
//   FRIZZ_MOBILE_VIEW_SCROLL_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
const url = process.env.FRIZZ_MOBILE_VIEW_SCROLL_E2E_URL

test("each phone list keeps its own scroll offset across the Done list and Back", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    // A phone's Back is not instant. Each ← lands 100ms after it is pressed, so a scroll that fires before
    // the Back has landed is recorded against the entry still on screen, as it is on a slow device.
    await page.evaluateOnNewDocument(() => {
      const back = history.back.bind(history)
      history.back = () => void setTimeout(back, 100)
    })
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    // Short, so the Working tab's five recent Done rows and its "All done threads" row scroll.
    await page.setViewport({ width: 390, height: 420, isMobile: true, hasTouch: true })
    await page.goto(url!, { waitUntil: "networkidle2" })

    const list = (key: string) => page.waitForSelector(`[data-mobile-board-list="${key}"]`)
    // Two frames: the layout effect has run and any scroll it queued has landed.
    const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const scrollY = async () => {
      await settle()
      return page.evaluate(() => Math.round(window.scrollY))
    }
    const scrollTo = async (y: number) => {
      await page.evaluate((top) => window.scrollTo({ top, behavior: "auto" }), y)
      await settle()
    }
    const near = (actual: number, expected: number, what: string) => assert.ok(Math.abs(actual - expected) <= 1, `${what}: scrollY ${actual}, expected ${expected}`)

    await page.click('[data-mobile-tab="working"]')
    await list("working")
    await page.waitForSelector("[data-mobile-all-done]")
    await page.$eval("[data-mobile-all-done]", (row) => row.scrollIntoView({ block: "center" }))
    const working = await scrollY()
    assert.ok(working > 50, `the Working tab scrolls (scrollY ${working}); seed more threads`)

    // Opening the Done list starts it at its top.
    await page.click("[data-mobile-all-done]")
    await list("all-done")
    near(await scrollY(), 0, "the Done list opens at its top")
    await scrollTo(150)
    const done = await scrollY()
    assert.ok(done > 100, `the Done list scrolls (scrollY ${done}); seed more Done threads`)

    // Back puts the Working tab where it was left, and Forward the Done list.
    await page.goBack()
    await list("working")
    near(await scrollY(), working, "Back to the Working tab")
    await page.goForward()
    await list("all-done")
    near(await scrollY(), done, "Forward to the Done list")

    // The header's ← is the same Back.
    await page.click("[data-mobile-status-back]")
    await list("working")
    near(await scrollY(), working, "the Done list's ← back to the Working tab")

    // A thread opened over the list and closed again is not a change of list: the page lock holds it.
    const row = await page.$eval("[data-mobile-board-list='working'] [data-mobile-thread-row]", (el) => el.getAttribute("data-mobile-thread-row"))
    await page.$eval(`[data-mobile-thread-row="${row}"]`, (el) => el.scrollIntoView({ block: "end" }))
    const beforeThread = await scrollY()
    await page.click(`[data-mobile-thread-row="${row}"]`)
    await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
    await page.goBack()
    await page.waitForFunction(() => !document.querySelector("[data-mobile-thread-back]") && document.body.style.position !== "fixed")
    near(await scrollY(), beforeThread, "Back from a thread opened over the Working tab")

    // A tab picked from the Done list is that tab at its top, not the Working tab's place.
    await page.click("[data-mobile-all-done]")
    await list("all-done")
    await scrollTo(150)
    await page.click('[data-mobile-tab="queue"]')
    await list("queue")
    near(await scrollY(), 0, "the Queue tab picked from the Done list")
    // …and the Done list kept its own place for a Forward: the tab's landing did not overwrite it.
    await page.goForward()
    await list("all-done")
    near(await scrollY(), 150, "Forward to the Done list after a tab was picked from it")

    // The Working tab, picked from the Done list, is a tab picked again: its top, not its old place.
    await page.click('[data-mobile-tab="working"]')
    await list("working")
    near(await scrollY(), 0, "the Working tab picked from the Done list")

    // A reload keeps the tab's history, and the places its entries kept (iOS reloads a tab it put away).
    await page.$eval("[data-mobile-all-done]", (row) => row.scrollIntoView({ block: "center" }))
    const workingAgain = await scrollY()
    await page.click("[data-mobile-all-done]")
    await list("all-done")
    await scrollTo(150)
    await page.reload({ waitUntil: "networkidle2" })
    await list("all-done")
    near(await scrollY(), 0, "the reloaded Done list opens at its top")
    await page.goBack()
    await list("working")
    near(await scrollY(), workingAgain, "Back from the reloaded Done list to the Working tab")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

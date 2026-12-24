import assert from "node:assert/strict"
import test from "node:test"

// Every list the phone board draws scrolls the window, so each must keep its own place in it
// (lib/pageViewScroll). The Working tab's Done row, tapped from far down the tab, opened the Done list
// already that far down; and Back from the Done list brought the Working tab back wherever the Done list
// had been left. Since 2026-12-02 every list is a tab of the bar (Queue · Running · Snoozed · Done): a tab
// picked from the bar starts at its top, the tab already shown too, a thread opened over a list and closed
// again moves nothing, Back to an entry (from the Projects page the header's ‹ opens) lands where that entry's
// list was left, and a reload opens the list it showed at its top. Real server, real board, real history.
//
// An isolated adhoc-stack with eight snoozed and fourteen Done threads, so both lists scroll at 390×420, and six
// more projects (`--also-project`), so the Projects page does.
// Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo>   (its json line names `home` and `launcher`)
//   nub scripts/seed-console-bands.mjs --home=<home> --project=<launcher.id>=<launcher.dir> --done=14 --snoozed=8
//   FRIZZ_MOBILE_VIEW_SCROLL_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
const url = process.env.FRIZZ_MOBILE_VIEW_SCROLL_E2E_URL

test("each phone list keeps its own scroll offset across the bar, a thread and Back", { skip: !url, timeout: 120_000 }, async () => {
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
    await page.setViewport({ width: 390, height: 420, isMobile: true, hasTouch: true })
    await page.goto(url!, { waitUntil: "networkidle2" })

    const list = (key: string) => page.waitForSelector(`[data-mobile-board-list="${key}"] [data-mobile-thread-row]`)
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
    const pick = async (tab: string) => {
      await page.click(`[data-mobile-tab="${tab}"]`)
      await list(tab)
    }

    await pick("snoozed")
    await scrollTo(180)
    const snoozed = await scrollY()
    assert.ok(snoozed > 100, `the Snoozed list scrolls (scrollY ${snoozed}); seed more threads`)

    // Done opens at its top, and Snoozed picked again starts at its top too: a tab is a different list.
    await pick("done")
    near(await scrollY(), 0, "the Done list opens at its top")
    await scrollTo(150)
    const done = await scrollY()
    assert.ok(done > 100, `the Done list scrolls (scrollY ${done}); seed more Done threads`)
    await pick("snoozed")
    near(await scrollY(), 0, "Snoozed picked again")
    await pick("done")
    near(await scrollY(), 0, "Done picked again")

    // The tab already shown, picked again, goes to its top.
    await scrollTo(150)
    await page.click('[data-mobile-tab="done"]')
    near(await scrollY(), 0, "Done picked while it is shown")
    await scrollTo(150)

    // A thread opened over the list and closed again is not a change of list: the page lock holds it.
    const row = await page.$eval("[data-mobile-board-list='done'] [data-mobile-thread-row]", (el) => el.getAttribute("data-mobile-thread-row"))
    await page.$eval(`[data-mobile-thread-row="${row}"]`, (el) => el.scrollIntoView({ block: "end" }))
    const beforeThread = await scrollY()
    await page.click(`[data-mobile-thread-row="${row}"]`)
    await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
    await page.goBack()
    await page.waitForFunction(() => !document.querySelector("[data-mobile-thread-back]") && document.body.style.position !== "fixed")
    near(await scrollY(), beforeThread, "Back from a thread opened over the Done list")
    await list("done")

    // The ‹ to the Projects page is a new entry, and Back from it returns to this one: the Done list where it
    // was left. The page opens at its own top, not as far down as the board stood.
    await scrollTo(150)
    const beforeProjects = await scrollY()
    await page.click("[data-mobile-projects]")
    await page.waitForSelector("[data-mobile-projects-page]")
    const range = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
    assert.ok(range > 100, `the Projects page scrolls (by ${range}px); register more projects`)
    near(await scrollY(), 0, "the Projects page opens at its top")
    // It keeps its own place in turn: a project opened from down the page opens at its top, and Back finds the
    // page where it was left.
    await scrollTo(100)
    await page.$eval("[data-mobile-console-row]", (el) => (el as HTMLElement).click())
    // On whichever list: the Queue when something on any project asks.
    await page.waitForSelector("[data-mobile-board-list] [data-mobile-thread-row]")
    near(await scrollY(), 0, "All projects, opened from down the Projects page")
    await page.goBack()
    await page.waitForSelector("[data-mobile-projects-page]")
    near(await scrollY(), 100, "Back to the Projects page")
    await page.goBack()
    await list("done")
    near(await scrollY(), beforeProjects, "Back from the Projects page")

    // Then a tab picked from the bar is at its top.
    await page.click('[data-mobile-tab="queue"]')
    await page.waitForSelector('[data-mobile-board-list="queue"]')
    near(await scrollY(), 0, "the Queue tab")
    await pick("snoozed")
    near(await scrollY(), 0, "Snoozed")

    // A reload keeps the tab, and opens it at the top.
    await scrollTo(150)
    await page.reload({ waitUntil: "networkidle2" })
    await list("snoozed")
    near(await scrollY(), 0, "the reloaded Snoozed list opens at its top")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

import assert from "node:assert/strict"
import test from "node:test"

// A project picked on the phone's Projects page (the board header's title) opens on the list tab that was open
// (lib/phoneTabMemory.ts, the last list tab), and picking the checked project goes Back to its board as it was
// left. Real server, two real projects, real history. Neither project may have asks: a row showing asks opens
// its board on the Queue instead (lib/phoneTabMemory.ts ASKS_LANDING).
//
// An isolated, unseeded adhoc-stack with two projects. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs a> --also-project=<abs b>
//   FRIZZ_PHONE_CARRY_TAB_E2E_URL=http://127.0.0.1:<port> FRIZZ_PHONE_CARRY_TAB_E2E_SLUGS=<a>,<b> nub run test <this file>
const baseUrl = process.env.FRIZZ_PHONE_CARRY_TAB_E2E_URL
const slugs = process.env.FRIZZ_PHONE_CARRY_TAB_E2E_SLUGS?.split(",")

test("a project picked on the Projects page opens on the list tab that was open", { skip: !baseUrl || slugs?.length !== 2, timeout: 120_000 }, async () => {
  const [a, b] = slugs!
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const waitForTab = (tab: string) => page.waitForFunction((t) => {
      const tabs = [...document.querySelectorAll<HTMLElement>("[data-mobile-board] [data-mobile-tab]")]
      return tabs.find((el) => el.getAttribute("aria-current") === "page")?.dataset.mobileTab === t
    }, { timeout: 10_000 }, tab)
    const projectsPage = async () => {
      await page.click("[data-mobile-projects]")
      await page.waitForSelector("[data-mobile-projects-page]")
    }
    const pick = async (slug: string) => {
      await projectsPage()
      const row = `[data-mobile-project-row="${slug}"]`
      await page.waitForSelector(row, { visible: true })
      await page.click(row)
    }
    const onBoard = (slug: string) => page.waitForFunction((s) => location.pathname === `/project/${s}` && document.querySelector("[data-mobile-board]") !== null, { timeout: 10_000 }, slug)

    await page.goto(`${baseUrl}/project/${a}`, { waitUntil: "networkidle2" })
    await waitForTab("queue")

    // Running on A, then B from the Projects page: B opens on Running.
    await page.click('[data-mobile-tab="running"]')
    await waitForTab("running")
    await pick(b)
    await onBoard(b)
    await waitForTab("running")

    // Snoozed on B, then A: A opens on Snoozed, not on the Queue it showed first.
    await page.click('[data-mobile-tab="snoozed"]')
    await waitForTab("snoozed")
    await pick(a)
    await onBoard(a)
    await waitForTab("snoozed")

    // Done on A, then the checked project: Back to the same board, on the list it was on.
    await page.click('[data-mobile-tab="done"]')
    await waitForTab("done")
    const depth = await page.evaluate(() => history.length)
    await projectsPage()
    await page.waitForSelector(`[data-mobile-project-row="${a}"] [data-mobile-project-current]`)
    await page.click(`[data-mobile-project-row="${a}"]`)
    await onBoard(a)
    await waitForTab("done")
    assert.equal(await page.evaluate(() => history.length), depth + 1, "the Projects page's entry is all that was added")

    // Back past the Projects page B's title opened returns to B's board on the Snoozed it left: an entry's own tab
    // outranks the last list tab (Done).
    await page.goBack()
    await page.waitForSelector("[data-mobile-projects-page]")
    await page.goBack()
    await onBoard(b)
    await waitForTab("snoozed")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

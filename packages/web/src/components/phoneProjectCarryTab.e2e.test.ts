import assert from "node:assert/strict"
import test from "node:test"

// Picking a project in the phone's Projects tab opens it on the list tab that was open before the
// Projects tab (lib/phoneTabMemory.ts, the last list tab), and picking the checked project returns to that
// list. Real server, two real projects, real history. Neither project may have asks: a row showing asks
// opens its board on the Queue instead (lib/phoneTabMemory.ts ASKS_LANDING).
//
// An isolated, unseeded adhoc-stack with two projects. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs a> --also-project=<abs b>
//   FRIZZ_PHONE_CARRY_TAB_E2E_URL=http://127.0.0.1:<port> FRIZZ_PHONE_CARRY_TAB_E2E_SLUGS=<a>,<b> nub run test <this file>
const baseUrl = process.env.FRIZZ_PHONE_CARRY_TAB_E2E_URL
const slugs = process.env.FRIZZ_PHONE_CARRY_TAB_E2E_SLUGS?.split(",")

test("a project picked in the Projects tab opens on the list tab open before it", { skip: !baseUrl || slugs?.length !== 2, timeout: 120_000 }, async () => {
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
    const pick = async (slug: string) => {
      await page.click('[data-mobile-tab="projects"]')
      await waitForTab("projects")
      const row = `[data-mobile-project-row="${slug}"]`
      await page.waitForSelector(row, { visible: true })
      await page.click(row)
    }
    const onBoard = (slug: string) => page.waitForFunction((s) => location.pathname === `/project/${s}`, { timeout: 10_000 }, slug)

    await page.goto(`${baseUrl}/project/${a}`, { waitUntil: "networkidle2" })
    await waitForTab("queue")

    // Working on A, then B from the Projects tab: B opens on Working.
    await page.click('[data-mobile-tab="working"]')
    await waitForTab("working")
    await pick(b)
    await onBoard(b)
    await waitForTab("working")

    // Pinned on B, then A: A opens on Pinned, not on the Working it showed last.
    await page.click('[data-mobile-tab="pinned"]')
    await waitForTab("pinned")
    await pick(a)
    await onBoard(a)
    await waitForTab("pinned")

    // The checked project returns to the list it was on, on the same board.
    await pick(a)
    await waitForTab("pinned")
    assert.equal(new URL(page.url()).pathname, `/project/${a}`)

    // Back returns to B's board on the Projects tab A was picked from: an entry's own tab outranks the
    // last list tab.
    await page.goBack()
    await onBoard(b)
    await waitForTab("projects")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

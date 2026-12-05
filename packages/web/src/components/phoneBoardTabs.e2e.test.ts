import assert from "node:assert/strict"
import test from "node:test"

// THE PHONE BOARD'S CHROME (MobileBoard, colinhacks/frizz#175): a bar of four lists, Queue · Running ·
// Snoozed · Done, a floating +, and the header's ‹ to the Projects page. Pinned threads are a shelf at the head
// of the Queue. Real server, real board, real history.
//
//   · Each tab shows its own list, and only that list's rows. Queue's badge counts the Queue and the pinned
//     asks, Running's its rows, and Snoozed and Done carry none.
//   · A cold `/status/archived` (the Done list's own page until 2026-12-02) opens the Done tab, and the address
//     goes back to the board's.
//   · The ‹ wears no badge while another project has asks, which wait on the Projects page; it opens that page
//     with this board checked, and the checked row goes Back to the board, on the tab it left.
//   · The Pinned shelf folds, wears its asks while folded, and stays folded across a reload.
//   · Settings › Queue › Show › Needs you leaves only the asks in the Queue, and the Queue badge still counts
//     the whole Queue.
//   · Settings › Queue › Other projects' asks, off by default, puts the other projects' asks back on the ‹ as
//     an accent badge, counted as their rows on the Projects page count them. Two digits widen the ‹ rather
//     than run into the project's mark, so a tap on the badge's far edge opens Projects (colinhacks/frizz#245).
//     Off again, the ‹ is bare.
//   · The + opens the new-thread page.
//
// An isolated adhoc-stack with two projects. The board needs Queue rows of both kinds (asks and plain rests),
// running, snoozed and done threads, a pinned ask, and the other project ten asks or more of its own, so the ‹'s
// badge has two digits. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs a> --also-project=<abs b> > stack.log 2>&1
//   nub scripts/seed-phone-board.mjs --home=<home> --project=<launcher.id>=<launcher.dir>=4,3,5,4,3,12 \
//     --project=<tenants[0].id>=<tenants[0].dir>=12,1,0,1,0,3 --pin=ask-1,resting-2,running-1
//   FRIZZ_PHONE_BOARD_TABS_E2E_URL=http://127.0.0.1:<port>/project/<a's slug> nub run test <this file>
// An ask is told from a plain rest by its seeded id (`ask-<n>`), which is the seeder's contract with this file.
const url = process.env.FRIZZ_PHONE_BOARD_TABS_E2E_URL?.replace(/\/$/, "")

const TABS = ["queue", "running", "snoozed", "done"] as const

test("the phone board's four tabs, its ‹, its Pinned shelf, Show and its +", { skip: !url, timeout: 180_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  // The adhoc stack opens a project on its first read, and a project nobody has opened counts no asks, so the
  // other project's would read 0 on the Projects page below. A real server opens each one shortly after boot.
  const origin = new URL(url!).origin
  const projects = (await createRpcClient(`${origin}/`).query("projectsList")) as { id: string }[]
  await Promise.all(projects.map((project) => createRpcClient(`${origin}/`, project.id).query("board")))
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(20_000)
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const boardPath = new URL(url!).pathname
    const slug = boardPath.split("/").pop()!

    const openTab = () => page.evaluate(() => document.querySelector<HTMLElement>('[data-mobile-tab][aria-current="page"]')?.dataset.mobileTab ?? null)
    const waitForTab = (tab: string, how = tab) => page.waitForFunction((t) =>
      document.querySelector<HTMLElement>('[data-mobile-tab][aria-current="page"]')?.dataset.mobileTab === t
      && document.querySelector(`[data-mobile-board-list="${t}"]`) !== null, { timeout: 10_000 }, tab)
      .catch(async () => assert.fail(`${how}: the open tab is ${await openTab()}, not ${tab}`))
    // Every row on the list, with the list it says it belongs to.
    const rows = () => page.$$eval("[data-mobile-board-list] [data-mobile-thread-row]", (all) =>
      all.map((row) => ({ id: row.getAttribute("data-mobile-thread-row")!, list: row.getAttribute("data-mobile-row-list")! })))
    const badge = (tab: string) => page.evaluate((t) => {
      const b = document.querySelector(`[data-mobile-tab="${t}"] [data-mobile-tab-badge]`)
      return b ? Number(b.getAttribute("data-mobile-tab-badge-count")) : null
    }, tab)
    // A count badge's digits, without its screen-reader label.
    const badgeDigits = (selector: string) => page.evaluate((s) => {
      const b = document.querySelector(s)
      return b ? Number(b.querySelector("[aria-hidden]")?.textContent ?? b.textContent) : null
    }, selector)
    const isAsk = (id: string) => /(^|[~/])ask-\d+$/.test(id)

    await page.goto(url!, { waitUntil: "networkidle2" })
    await waitForTab("queue", "a first visit")
    assert.equal(await page.$$eval("[data-mobile-tab]", (tabs) => tabs.map((t) => t.getAttribute("data-mobile-tab")).join()), TABS.join(), "four tabs, in order")

    // THE QUEUE TAB: the Pinned shelf, open, then the Queue under its own head.
    await page.waitForSelector('section[data-mobile-pinned-shelf="open"] [data-mobile-thread-row]')
    const queueTab = await rows()
    const pinned = queueTab.filter((r) => r.list === "pinned")
    const queue = queueTab.filter((r) => r.list === "queue")
    assert.ok(pinned.length >= 2 && pinned.some((r) => isAsk(r.id)), `a pinned ask and another pin: ${JSON.stringify(pinned)}`)
    assert.ok(queue.some((r) => isAsk(r.id)) && queue.some((r) => !isAsk(r.id)), `the Queue holds asks and plain rests: ${JSON.stringify(queue)}`)
    assert.deepEqual(new Set(queueTab.map((r) => r.list)), new Set(["pinned", "queue"]))
    assert.deepEqual(
      await page.$$eval("[data-mobile-section-header]", (heads) => heads.map((h) => h.getAttribute("data-mobile-section-header"))),
      ["pinned", "queue"],
      "a Pinned head, then a Queue head",
    )
    const pinnedAsks = pinned.filter((r) => isAsk(r.id)).length
    assert.equal(await badge("queue"), queue.length + pinnedAsks, "the Queue badge: the Queue's rows and the pinned asks")

    // EACH TAB ITS OWN LIST, from its top.
    const counts: Record<string, number> = {}
    for (const tab of ["running", "snoozed", "done"] as const) {
      await page.evaluate(() => window.scrollTo(0, 120))
      await page.tap(`[data-mobile-tab="${tab}"]`)
      await waitForTab(tab)
      const shown = await rows()
      assert.ok(shown.length > 0, `the ${tab} list has rows; seed more`)
      assert.deepEqual(new Set(shown.map((r) => r.list)), new Set([tab]), `the ${tab} tab shows only its own rows`)
      assert.equal(await page.$("[data-mobile-section-header]"), null, `no section heads on ${tab}`)
      assert.equal(await page.evaluate(() => Math.round(scrollY)), 0, `the ${tab} tab opens at its top`)
      counts[tab] = shown.length
      // A Snoozed row says when it wakes on its second line, so its title has the row's width: no right column.
      if (tab === "snoozed") assert.equal(await page.$("[data-mobile-row-list='snoozed'] [data-mobile-row-right]"), null, "no right-hand column on a Snoozed row")
    }
    assert.equal(await badge("running"), counts.running, "the Running badge counts its rows")
    assert.equal(await badge("snoozed"), null, "Snoozed carries no badge")
    assert.equal(await badge("done"), null, "Done carries no badge")

    // A COLD /status/archived opens the Done tab, and the address becomes the board's.
    await page.goto(`${url}/status/archived`, { waitUntil: "networkidle2" })
    await waitForTab("done", "a cold /status/archived")
    await page.waitForFunction((path) => location.pathname === path, { timeout: 10_000 }, boardPath)
      .catch(() => assert.fail(`the address stayed ${page.url()}`))
    assert.equal((await rows()).length, counts.done, "the whole Done list")

    // THE ‹ opens the Projects page, this board checked. It draws nothing but its chevron, though another
    // project has asks (counted below): a project's board shows that project alone.
    const chevronMarks = await page.$eval("[data-mobile-projects]", (a) => ({ text: a.textContent?.trim() ?? "", children: [...a.children].map((c) => c.tagName.toLowerCase()) }))
    await page.tap("[data-mobile-projects]")
    await page.waitForSelector("[data-mobile-projects-page]")
    assert.equal(new URL(page.url()).pathname, "/")
    await page.waitForSelector(`[data-mobile-project-row="${slug}"] [data-mobile-project-current]`)
    assert.equal(await page.$$eval("[data-mobile-project-current]", (checks) => checks.length), 1, "one board checked")
    const elsewhere = await page.$$eval(`[data-mobile-project-row]:not([data-mobile-project-row="${slug}"]) [data-mobile-project-counts]`, (all) =>
      all.reduce((sum, b) => sum + Number(b.querySelector("[aria-hidden]")?.textContent ?? 0), 0))
    assert.ok(elsewhere > 0, "another project has asks; seed one")
    assert.deepEqual(chevronMarks, { text: "", children: ["svg"] }, "the ‹ is its chevron alone: no badge for the other projects' asks")
    // A reload of the page stays on it.
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector(`[data-mobile-projects-page] [data-mobile-project-row="${slug}"] [data-mobile-project-current]`)
    // The checked row goes Back to the board, on the tab it left.
    const depth = await page.evaluate(() => history.length)
    await page.tap(`[data-mobile-project-row="${slug}"]`)
    await page.waitForFunction((path) => location.pathname === path, { timeout: 10_000 }, boardPath)
    await waitForTab("done", "the checked project's row")
    assert.equal(await page.evaluate(() => history.length), depth, "Back, not a new entry")

    // THE PINNED SHELF FOLDS, wears its asks folded, and stays folded across a reload.
    await page.tap('[data-mobile-tab="queue"]')
    await waitForTab("queue")
    const head = '[data-mobile-section-header="pinned"]'
    assert.equal(await page.$eval(head, (h) => h.getAttribute("aria-expanded")), "true")
    assert.equal(await page.$("[data-mobile-shelf-asks]"), null, "no asks badge on an open shelf")
    await page.tap(head)
    await page.waitForSelector('section[data-mobile-pinned-shelf="folded"]')
    assert.equal(await page.$eval(head, (h) => h.getAttribute("aria-expanded")), "false")
    assert.deepEqual(new Set((await rows()).map((r) => r.list)), new Set(["queue"]), "a folded shelf draws no rows")
    assert.equal(await badgeDigits("[data-mobile-shelf-asks]"), pinnedAsks, "folded, the head wears the pinned asks")
    assert.equal(await badge("queue"), queue.length + pinnedAsks, "the fold changes no count")
    assert.equal(await page.evaluate((s) => JSON.parse(localStorage.getItem(`frizz.sidebarBands.v1:${s}`) ?? "{}").pinned, slug), true, "kept per board")
    await page.reload({ waitUntil: "networkidle2" })
    await waitForTab("queue", "the reload")
    await page.waitForSelector('section[data-mobile-pinned-shelf="folded"]')
      .catch(() => assert.fail("the reload unfolded the shelf"))
    await page.tap(head)
    await page.waitForSelector('section[data-mobile-pinned-shelf="open"] [data-mobile-thread-row]')

    // SETTINGS › QUEUE › SHOW › NEEDS YOU: the asks alone, in the Queue's order; the badge still the whole Queue.
    await page.tap("[data-mobile-settings]")
    const segments = '[data-setting="queue-show"] [data-segment]'
    await page.waitForSelector(segments, { visible: true })
    assert.equal(await page.$$eval(segments, (s) => s.length), 2)
    // The second segment is the asks alone (SettingsDrawer QUEUE_SHOW_OPTIONS).
    await page.$$eval(segments, (s) => (s[1] as HTMLElement).click())
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("frizz.prefs.v1") ?? "{}").phoneQueueShow === "asks", { timeout: 5_000 })
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => document.querySelector('[data-setting="queue-show"]') === null, { timeout: 5_000 })
    await page.waitForFunction((n) => document.querySelectorAll('[data-mobile-row-list="queue"]').length === n, { timeout: 5_000 }, queue.filter((r) => isAsk(r.id)).length)
      .catch(async () => assert.fail(`Needs you left ${JSON.stringify(await rows())}`))
    const narrowed = (await rows()).filter((r) => r.list === "queue")
    assert.deepEqual(narrowed.map((r) => r.id), queue.filter((r) => isAsk(r.id)).map((r) => r.id), "only the asks, in the Queue's order")
    assert.equal(await badge("queue"), queue.length + pinnedAsks, "the badge still counts the whole Queue")
    assert.ok((await rows()).some((r) => r.list === "pinned" && !isAsk(r.id)), "Show narrows the Queue, not the shelf")

    // SETTINGS › QUEUE › OTHER PROJECTS' ASKS: on, the ‹ wears every other project's asks, the sum of the
    // badges on their rows; off again, it is its chevron alone.
    const otherAsks = (on: boolean) => page.waitForFunction((v) => JSON.parse(localStorage.getItem("frizz.prefs.v1") ?? "{}").phoneOtherAsks === v, { timeout: 5_000 }, on)
    const toggleOtherAsks = async (on: boolean) => {
      await page.tap("[data-mobile-settings]")
      await page.waitForSelector('[data-setting="other-asks"] [role="switch"]', { visible: true })
      assert.equal(await page.$eval('[data-setting="other-asks"] [role="switch"]', (s) => s.getAttribute("aria-checked")), String(!on))
      await page.$eval('[data-setting="other-asks"] [role="switch"]', (s) => (s as HTMLElement).click())
      await otherAsks(on)
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => document.querySelector('[data-setting="other-asks"]') === null, { timeout: 5_000 })
    }
    const chevronBadge = '[data-mobile-projects] [data-mobile-tab-badge="ask"]'
    await toggleOtherAsks(true)
    await page.waitForSelector(chevronBadge)
    assert.equal(await badgeDigits(chevronBadge), elsewhere, "the ‹'s badge is the other projects' asks")
    // TWO DIGITS stay inside the ‹ and clear of the title's mark, and the badge's far edge is the ‹'s to tap.
    assert.ok(elsewhere >= 10, `a two-digit badge; seed ten asks in the other project, not ${elsewhere}`)
    const edge = await page.evaluate((b) => {
      const badge = document.querySelector(b)!.getBoundingClientRect()
      const link = document.querySelector("[data-mobile-projects]")!.getBoundingClientRect()
      const title = document.querySelector("[data-mobile-projects]")!.nextElementSibling!.getBoundingClientRect()
      return { x: badge.right - 1, y: (badge.top + badge.bottom) / 2, inLink: badge.right <= link.right, clear: badge.right <= title.left }
    }, chevronBadge)
    assert.ok(edge.inLink && edge.clear, `the badge stays in the ‹ and off the title: ${JSON.stringify(edge)}`)
    await page.touchscreen.tap(edge.x, edge.y)
    await page.waitForSelector("[data-mobile-projects-page]", { timeout: 5_000 })
      .catch(() => assert.fail("a tap on the badge's far edge did not open Projects"))
    await page.goBack({ waitUntil: "networkidle2" })
    await page.waitForSelector(chevronBadge)
    await toggleOtherAsks(false)
    await page.waitForFunction(() => document.querySelector("[data-mobile-projects] [data-mobile-tab-badge]") === null, { timeout: 5_000 })
    assert.deepEqual(
      await page.$eval("[data-mobile-projects]", (a) => ({ text: a.textContent?.trim() ?? "", children: [...a.children].map((c) => c.tagName.toLowerCase()) })),
      chevronMarks,
      "off again, the ‹ is its chevron alone",
    )

    // THE + opens the new-thread page.
    await page.tap("[data-mobile-new-thread]")
    await page.waitForSelector("[data-phone-new-thread] textarea", { visible: true, timeout: 10_000 })

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

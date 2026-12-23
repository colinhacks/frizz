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
//   · The Queue's head ends in its order: a tap flips the rows and moves neither the page nor the control.
//   · The + opens the new-thread page.
//
// An isolated adhoc-stack with two projects. The board needs Queue rows of both kinds (asks and plain rests),
// running, snoozed and done threads, a pinned ask, and the other project an ask of its own. Never point at a
// live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs a> --also-project=<abs b> > stack.log 2>&1
//   nub scripts/seed-phone-board.mjs --home=<home> --project=<launcher.id>=<launcher.dir>=4,3,5,4,3,12 \
//     --project=<tenants[0].id>=<tenants[0].dir>=2,1,0,1,0,3 --pin=ask-1,resting-2,running-1
//   FRIZZ_PHONE_BOARD_TABS_E2E_URL=http://127.0.0.1:<port>/project/<a's slug> nub run test <this file>
// An ask is told from a plain rest by its seeded id (`ask-<n>`), which is the seeder's contract with this file.
const url = process.env.FRIZZ_PHONE_BOARD_TABS_E2E_URL?.replace(/\/$/, "")

const TABS = ["queue", "running", "snoozed", "done"] as const

test("the phone board's four tabs, its ‹, its Pinned shelf and its +", { skip: !url, timeout: 180_000 }, async () => {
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

    // THE QUEUE FOLDS UNDER ITS HEAD TOO (2026-12-17), wears its asks folded, and leaves the shelf open.
    const queueHead = '[data-mobile-section-header="queue"]'
    assert.equal(await page.$eval(queueHead, (h) => h.getAttribute("aria-expanded")), "true")
    await page.tap(queueHead)
    await page.waitForFunction((h) => document.querySelector(h)?.getAttribute("aria-expanded") === "false", { timeout: 5_000 }, queueHead)
    assert.deepEqual(new Set((await rows()).map((r) => r.list)), new Set(["pinned"]), "a folded Queue draws no rows")
    assert.equal(await badgeDigits(`${queueHead} [data-mobile-shelf-asks]`), queue.filter((r) => isAsk(r.id)).length, "folded, the head wears the Queue's asks")
    assert.equal(await page.$("[data-mobile-queue-empty]"), null, "a folded Queue does not call itself empty")
    assert.equal(await badge("queue"), queue.length + pinnedAsks, "the fold changes no count")
    await page.tap(queueHead)
    await page.waitForSelector('[data-mobile-row-list="queue"]')

    // THE QUEUE'S HEAD ENDS IN ITS ORDER (2026-12-23): one tap flips the Queue, leaves the shelf in its pin order,
    // and moves neither the page nor the control under the thumb, though every row the reader saw has moved.
    const order = "[data-mobile-queue-order]"
    const orderAt = () => page.$eval(order, (b) => ({ is: b.getAttribute("data-mobile-queue-order"), top: Math.round(b.getBoundingClientRect().top), right: Math.round(b.getBoundingClientRect().right), y: Math.round(scrollY) }))
    const idsOf = async (list: string) => (await rows()).filter((r) => r.list === list).map((r) => r.id)
    const flipped = (to: string) => page.waitForFunction((s, t) => document.querySelector(s)?.getAttribute("data-mobile-queue-order") === t, { timeout: 5_000 }, order, to)
    const [oldest, shelf] = [await idsOf("queue"), await idsOf("pinned")]
    // The head just under the page's header, on a short screen: the row being read is then the Queue's first, which
    // the flip sends to the other end, and the reader pin would follow it there.
    await page.setViewport({ width: 390, height: 520, isMobile: true, hasTouch: true })
    const y = await page.evaluate((s) => {
      window.scrollTo(0, document.querySelector(s)!.getBoundingClientRect().top - document.querySelector("[data-mobile-board-header]")!.getBoundingClientRect().bottom - 10)
      return Math.round(scrollY)
    }, order)
    const before = await orderAt()
    assert.ok(before.is === "fifo" && y > 60, `oldest first, the page scrolled ${y}px to the Queue's head; pin more threads if it cannot`)
    await page.tap(order)
    await flipped("lifo")
    assert.deepEqual(await idsOf("queue"), [...oldest].reverse(), "one tap: newest first")
    assert.deepEqual(await idsOf("pinned"), shelf, "the shelf keeps its pin order")
    assert.deepEqual(await orderAt(), { ...before, is: "lifo" }, "the control and the page stay put")
    await page.reload({ waitUntil: "networkidle2" })
    await waitForTab("queue", "the reload")
    await flipped("lifo")
    await page.waitForSelector('[data-mobile-row-list="queue"]')
    assert.deepEqual(await idsOf("queue"), [...oldest].reverse(), "kept across a reload")
    // Its target reaches 6px past the band, over the row under it, and stops there.
    const edge = await page.$eval(order, (b) => {
      const box = b.getBoundingClientRect()
      const at = (y: number) => document.elementFromPoint(box.left + box.width / 2, y)?.closest("[data-mobile-queue-order]") !== null
      return { above: at(box.top - 5), below: at(box.bottom + 5), past: at(box.bottom + 8) }
    })
    assert.deepEqual(edge, { above: true, below: true, past: false }, "a 44px target on a 32px band")
    await page.tap(order)
    await flipped("fifo")
    assert.deepEqual(await idsOf("queue"), oldest, "a second tap: oldest first again")
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })

    // WITH PINNED THREADS INCLUDED IN QUEUE, the shelf wears no mark of its own, its waiting pins being Queue
    // rows too, and folding it leaves the reader where they are: until 2026-12-17 the reader pin found the
    // folded row's Queue copy and scrolled the page down to it.
    const settingsRpc = createRpcClient(`${origin}/`)
    const settings = (await settingsRpc.query("settingsGet")) as Record<string, unknown>
    await settingsRpc.mutate("settingsSet", { ...settings, queuePinnedThreads: true })
    try {
      const pinnedAsk = pinned.find((r) => isAsk(r.id))!.id
      await page.waitForSelector(`[data-mobile-row-list="queue"][data-mobile-thread-row="${pinnedAsk}"]`, { timeout: 10_000 })
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.tap(head)
      await page.waitForSelector('section[data-mobile-pinned-shelf="folded"]')
      await new Promise((r) => setTimeout(r, 300))
      assert.equal(await page.evaluate(() => Math.round(scrollY)), 0, "folding the shelf moves nothing")
      assert.equal(await page.$("[data-mobile-shelf-asks]"), null, "folded, the shelf wears no asks: they are in the Queue")
      await page.tap(head)
      await page.waitForSelector('section[data-mobile-pinned-shelf="open"] [data-mobile-thread-row]')
    } finally {
      await settingsRpc.mutate("settingsSet", { ...settings, queuePinnedThreads: false })
    }
    await page.waitForFunction((id) => !document.querySelector(`[data-mobile-row-list="queue"][data-mobile-thread-row="${id}"]`), { timeout: 10_000 }, pinned.find((r) => isAsk(r.id))!.id)

    // THE + opens the new-thread page.
    // The + keeps the gap around it: a thumb that lands short of the bar, past the disc's side or just above
    // it starts a thread rather than opening the one under the gap.
    const plusMisses = await page.$eval("[data-mobile-new-thread]", (button) => {
      const box = button.getBoundingClientRect(), bar = document.querySelector("[data-mobile-bottom-bar]")!.getBoundingClientRect()
      const out: string[] = []
      for (let y = box.top - 7; y < bar.top - 1; y++) for (let x = box.left - 7; x < innerWidth - 1; x++) if (!button.contains(document.elementFromPoint(x, y))) out.push(`${x},${y}`)
      return out
    })
    assert.deepEqual(plusMisses, [], "the gap around the + is the +'s")
    await page.tap("[data-mobile-new-thread]")
    await page.waitForSelector("[data-phone-new-thread] textarea", { visible: true, timeout: 10_000 })

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

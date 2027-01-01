import assert from "node:assert/strict"
import test from "node:test"
import { rendersPerDelta } from "../lib/boardPushRenders.ts"

// WHAT A BOARD DELTA COSTS THE PHONE'S LISTS. A running thread sends the board several deltas a second, and
// each is a new threads array in which every thread it did not touch keeps its object (store.ts
// threadsWithDelta). The phone board and All projects drew every row of the open list again on each one
// until 2026-12-18 (the row was not memoized, and its list handed it new callbacks every render): with 12
// running threads, ~1,500 row renders every 15s on a project's Queue and ~4,300 on All projects, each row a
// swipe frame, a mark, a link and two icons, and the header and the bar's tabs with them. Now a row
// re-renders when its own thread does, a list when one of its rows does, a tab when its count does, and the
// header and the Pinned and Queue heads not at all. This pins the class on both lists: a new read of the
// board in a row, or a prop that changes every render (a fold's press written inline), puts a count here off.
// So does any component the board draws around them (lib/boardPushRenders.ts).
// The same for the board's other views: the Done tab's foot, a status list's rows (`/status/<status>`) and the
// questions feed's cards, each of which re-rendered whole on every delta too.
//
// Drives phone-board-push-fixture. Skipped unless FRIZZ_PHONE_BOARD_PUSH_E2E_URL names a vite serving the
// fixtures (scripts/e2e-web.mjs sets it).
const baseUrl = process.env.FRIZZ_PHONE_BOARD_PUSH_E2E_URL

type Scan = { reset(): void; records: Map<string, { count: number }> }
type Fixture = {
  ids: { running: string[]; queued: string[]; pinned: string[]; done: string[] }
  delta(id: string): void
  rename(id: string, title: string): void
  start(): void
  poll(): Promise<void>
  finish(id: string): void
}
type Page = Awaited<ReturnType<Awaited<ReturnType<typeof import("../../../../scripts/lib/headless-browser.mjs").launchHeadless>>["newPage"]>>
const DELTAS = 12
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

const COUNTED = [
  "MobileBoard", "PhoneBoardHeader", "SectionHead", "ThreadRows", "MobileThreadRow", "FarRow", "SwipeRow", "MobileThreadMark", "BarTab", "PhoneTabBadge",
  "ConsoleSidebar", "ThreadRow", "RowSquare",
  "DoneMore", "StatusListView", "StatusListRow", "AppLink", "FeedItem", "FeedCard",
] as const
function renders(page: Page) {
  return page.evaluate((names) => {
    const records = (window as unknown as { __frizzScan: Scan }).__frizzScan.records
    return Object.fromEntries(names.map((name) => [name, records.get(name)?.count ?? 0])) as Record<string, number>
  }, [...COUNTED])
}
/** Until the board has drawn nothing for half a second: the page's own reads (the projects, the counts, the
 *  server's status, which a fixture vite answers with a 404) land on their own time, and one landing inside a
 *  window is a render no delta caused. `board` is the list that reads every delta. */
async function quiet(page: Page, board: (typeof COUNTED)[number]) {
  for (let i = 0; i < 20; i++) {
    await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
    await settle(500)
    if ((await renders(page))[board] === 0) return
  }
  throw new Error("the board never stopped rendering")
}
async function measure(page: Page, act: () => Promise<void>, board: (typeof COUNTED)[number] = "MobileBoard") {
  // Clear of the shared clock's tick (lib/liveClock.ts, every 30s on the wall clock's edge), which re-renders
  // every row and the board on purpose, as it should.
  const toTick = await page.evaluate(() => 30_000 - (Date.now() % 30_000))
  if (toTick < 6_000) await settle(toTick + 300)
  await quiet(page, board)
  await act()
  // The scan reports a commit's renders after it, not inside it.
  await settle(500)
  return renders(page)
}
const fixture = (page: Page) => page.evaluate(() => (window as unknown as { __phoneFixture: Fixture }).__phoneFixture.ids)
async function deltas(page: Page, id: string) {
  for (let i = 0; i < DELTAS; i++) {
    await page.evaluate((id) => (window as unknown as { __phoneFixture: Fixture }).__phoneFixture.delta(id), id)
    await settle()
  }
}

const fixtureCall = (page: Page, call: "rename" | "finish", id: string, title = "") =>
  page.evaluate((call, id, title) => {
    const f = (window as unknown as { __phoneFixture: Fixture }).__phoneFixture
    if (call === "rename") f.rename(id, title)
    else f.finish(id)
  }, call, id, title)

/** A fresh page on the fixture at a phone's width, on `view` (the board's tabs when empty), once `ready` draws. */
async function open(scope: string, view: string, ready: (ids: Fixture["ids"]) => string, query = "") {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  // The caller's finally closes it once this returns; a setup that throws first closes it here.
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    // `load`, not network idle: the Done tab's read of an older page, the server's status and the counts are
    // all reads a fixture vite answers with a 404, on their own time.
    await page.goto(`${baseUrl}/phone-board-push-fixture.html?scan=1&scope=${scope}&view=${view}${query}`, { waitUntil: "load" })
    await page.waitForFunction(() => Boolean((window as unknown as { __phoneFixture?: Fixture; __frizzScan?: Scan }).__phoneFixture && (window as unknown as { __frizzScan?: Scan }).__frizzScan))
    const ids = await fixture(page)
    await page.waitForSelector(ready(ids))
    await settle(300)
    return { browser, page, ids, errors }
  } catch (e) {
    await browser.close()
    throw e
  }
}

for (const scope of ["project", "console"] as const) {
  const where = scope === "console" ? "All projects" : "a project's board"
  test(`${where}: a delta re-renders its own thread's row and no other`, { skip: !baseUrl, timeout: 90_000 }, async () => {
    const { browser, page, ids, errors } = await open(scope, "", (ids) => `[data-mobile-thread-row="${ids.queued[0]}"]`)
    try {
      if (scope === "console") assert.ok(await page.$("[data-mobile-row-project]"), "All projects' rows name their project")
      // The Pinned and Queue heads stand, so the zeros below are theirs to keep, each fold's press included.
      assert.ok(await page.$('[data-mobile-section-header="pinned"]'), "the Pinned shelf's head is drawn")
      assert.ok(await page.$('[data-mobile-section-header="queue"]'), "the Queue's head is drawn")

      // ON THE QUEUE, a running thread's deltas touch no row, no tab, no band head and the header: none of its
      // rows is that thread, and the lists are the same lists.
      await measure(page, () => deltas(page, ids.running[0]!))
      // The board's own render is in it: a scan that stopped seeing renders must fail here too.
      assert.deepEqual(await rendersPerDelta(page, DELTAS), { MobileBoard: 1 }, "the board reads every delta, and nothing in it draws again")

      // Nor does the counts poll draw the header (every 5s here), whose answer changes nothing it shows.
      const polled = await measure(page, () => page.evaluate(() => (window as unknown as { __phoneFixture: Fixture }).__phoneFixture.poll()))
      assert.equal(polled.PhoneBoardHeader, 0, "a counts poll draws no header")

      // A queued thread's own deltas re-render its list and its row, once each, and no other row.
      const onList = await measure(page, () => deltas(page, ids.queued[2]!))
      assert.deepEqual({ list: onList.ThreadRows, rows: onList.MobileThreadRow, tabs: onList.BarTab }, { list: DELTAS, rows: DELTAS, tabs: 0 })

      // And what a row shows still reaches it.
      await page.evaluate((id) => (window as unknown as { __phoneFixture: Fixture }).__phoneFixture.rename(id, "Renamed on the board"), ids.queued[1]!)
      await page.waitForFunction((id) => document.querySelector(`[data-mobile-thread-row="${id}"]`)?.textContent?.includes("Renamed on the board"), {}, ids.queued[1]!)

      // ON RUNNING, the same for a running thread's row among its siblings.
      await page.click('[data-mobile-tab="running"]')
      await page.waitForSelector(`[data-mobile-thread-row="${ids.running[1]}"]`)
      await settle(300)
      const running = await measure(page, () => deltas(page, ids.running[1]!))
      assert.deepEqual({ rows: running.MobileThreadRow, tabs: running.BarTab }, { rows: DELTAS, tabs: 0 })

      // A count that moves still moves its tab: a thread starting re-renders the Running tab and its badge.
      const badge = () => page.$eval('[data-mobile-tab="running"]', (el) => el.getAttribute("aria-label"))
      const before = await badge()
      const started = await measure(page, () => page.evaluate(() => (window as unknown as { __phoneFixture: Fixture }).__phoneFixture.start()))
      assert.equal(started.BarTab, 1, "the Running tab, and only it")
      assert.ok(started.PhoneTabBadge >= 1, "with its badge")
      assert.notEqual(await badge(), before)

      // ON DONE, its rows and its foot (the older page it has not read) hold still under a running thread's
      // deltas: the foot's list is the same list until a row or the read moves.
      await page.click('[data-mobile-tab="done"]')
      await page.waitForSelector(`[data-mobile-thread-row="${ids.done[0]}"]`)
      await page.waitForSelector("[data-mobile-done-more]")
      await settle(300)
      await measure(page, () => deltas(page, ids.running[0]!))
      assert.deepEqual(await rendersPerDelta(page, DELTAS), { MobileBoard: 1 })
      // A thread marked done joins the list, and the foot reads the list it now ends.
      const finished = await measure(page, () => fixtureCall(page, "finish", ids.running[2]!))
      assert.equal(finished.DoneMore, 1, "the foot, once")
      assert.ok(await page.$(`[data-mobile-thread-row="${ids.running[2]}"]`), "the finished thread's row")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })

  test(`${where}: a status list re-renders the row of the thread that changed, and no other`, { skip: !baseUrl, timeout: 90_000 }, async () => {
    const { browser, page, ids, errors } = await open(scope, "status", (ids) => `[data-status-list-row="${ids.running[0]}"]`)
    try {
      const rows = await page.$$eval("[data-status-list-row]", (els) => els.length)
      assert.ok(rows > 5, "the list holds every open thread")
      const changed = await measure(page, () => deltas(page, ids.running[0]!))
      // Each row is a link, and the view draws no other: the links count the rows whatever they are called.
      assert.deepEqual({ list: changed.StatusListView, rows: changed.StatusListRow, links: changed.AppLink }, { list: DELTAS, rows: DELTAS, links: DELTAS })
      await fixtureCall(page, "rename", ids.queued[1]!, "Renamed on the board")
      await page.waitForFunction((id) => document.querySelector(`[data-status-list-row="${id}"]`)?.textContent?.includes("Renamed on the board"), {}, ids.queued[1]!)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })

  test(`${where}: the questions feed re-renders the card of the thread that changed, and no other`, { skip: !baseUrl, timeout: 90_000 }, async () => {
    const { browser, page, ids, errors } = await open(scope, "questions", () => "[data-questions-feed-card]")
    try {
      assert.equal(await page.$$eval("[data-questions-feed-card]", (els) => els.length), 2, "a card per question asked")
      // A running thread asks nothing: no card draws again.
      await measure(page, () => deltas(page, ids.running[0]!))
      assert.deepEqual(await rendersPerDelta(page, DELTAS), { MobileBoard: 1, "Lazy(QuestionsFeed)": 1, QuestionsFeed: 1 }, "the board and the feed read every delta")
      // An asking thread's deltas draw its own card, once each.
      const on = await measure(page, () => deltas(page, ids.queued[0]!))
      assert.deepEqual({ cards: on.FeedItem, card: on.FeedCard }, { cards: DELTAS, card: DELTAS })
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}

// The parts the board draws only sometimes: the placeholder of the thread its page was opened on, which stays mounted
// once the board lands (MobileBoard ThreadPlaceholder), and the Threads | Questions switch over the Queue.
test("with a thread's placeholder and the questions switch in it, a delta re-renders nothing in the board", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { browser, page, ids, errors } = await open("project", "", (ids) => `[data-mobile-thread-row="${ids.queued[0]}"]`, "&landing=1&questions=switch")
  try {
    assert.ok(await page.$("[data-mobile-queue-switch]"), "the switch is drawn")
    await measure(page, () => deltas(page, ids.running[0]!))
    assert.deepEqual(await rendersPerDelta(page, DELTAS), { MobileBoard: 1 })
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// THE DESKTOP'S ALL PROJECTS, the same class: its rows are memoized too (Sidebar.tsx ThreadRow), and each wears
// its project's square, which a new element per row per render defeated, so every delta re-rendered every
// row (ConsoleSidebar's `square`). By status, where every row wears one.
// A LONG LIST draws each row away from the screen in its plain form (MobileBoard FarRow), which reads what the row
// reads: hundreds of them, so they re-render as the rows do, when their own thread does.
test("a long Done list re-renders the row, near or far, of the thread that changed, and no other", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { browser, page, ids, errors } = await open("project", "", (ids) => `[data-mobile-thread-row="${ids.queued[0]}"]`, "&done=600")
  try {
    await page.click('[data-mobile-tab="done"]')
    await page.waitForSelector(`[data-mobile-thread-row="${ids.done[1]}"]`)
    await settle(300)
    assert.ok(await page.$(`[data-row-motion="${ids.done[500]}"] [data-row-away]`), "a row far down the list is in its plain form")
    const near = await measure(page, () => fixtureCall(page, "rename", ids.done[1]!, "Renamed near"))
    assert.deepEqual({ list: near.ThreadRows, rows: near.MobileThreadRow, far: near.FarRow }, { list: 1, rows: 1, far: 0 })
    const far = await measure(page, () => fixtureCall(page, "rename", ids.done[500]!, "Renamed far"))
    assert.deepEqual({ list: far.ThreadRows, rows: far.MobileThreadRow, far: far.FarRow }, { list: 1, rows: 0, far: 1 })
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("desktop All projects: a delta re-renders its own thread's row and no other", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1100, height: 900, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.goto(`${baseUrl}/phone-board-push-fixture.html?scan=1&scope=console&surface=desktop&group=status`, { waitUntil: "networkidle0" })
    const ids = await fixture(page)
    await page.waitForSelector(`[data-sidebar-item="${ids.queued[0]}"]`)
    await page.waitForSelector(`[data-sidebar-item="${ids.running[0]}"]`)
    await page.waitForFunction(() => Boolean((window as unknown as { __frizzScan?: Scan }).__frizzScan))
    await settle(300)
    // By status, then: a Queue row wears its project's square (RowSquare's title), as no row does by project.
    assert.ok(await page.$(`[data-sidebar-item="${ids.queued[0]}"] [title^="Project "]`), "the list is grouped by status")

    // A running thread's deltas: the list reads each, and no row draws again. The fixture's delta moves only the
    // thread's rest instant, which a running row does not show, so even its own row skips (Sidebar.tsx
    // sameThreadRowProps), and its square is the same element.
    const own = await measure(page, () => deltas(page, ids.running[0]!), "ConsoleSidebar")
    assert.equal(own.ConsoleSidebar, DELTAS, "the list reads every delta")
    assert.deepEqual({ rows: own.ThreadRow, squares: own.RowSquare }, { rows: 0, squares: 0 })

    // And what a row shows still reaches it.
    await page.evaluate((id) => (window as unknown as { __phoneFixture: Fixture }).__phoneFixture.rename(id, "Renamed on the board"), ids.queued[1]!)
    await page.waitForFunction((id) => document.querySelector(`[data-sidebar-item="${id}"]`)?.textContent?.includes("Renamed on the board"), {}, ids.queued[1]!)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

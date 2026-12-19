import assert from "node:assert/strict"
import test from "node:test"

// WHAT A BOARD DELTA COSTS THE PAGE CHROME. The project rail (mounted on every page, hidden on a phone) and
// the drawer stack read the whole board, so every delta to any thread re-rendered every rail square with
// its Radix tooltip, and the stack with them: with 22 projects and 12 running threads, ~23,000 renders every
// ten seconds on an idle phone thread page, enough to make typing lag. Now the rail reads the board in a
// thin wrapper and its column re-renders only when the project's counts move, and the stack reads only the
// threads it draws. The sidebar has to re-render on every delta, since it draws every thread, so what it
// carries at its top (the status row, its project menu and the prompt box) reads its own values and skips
// those renders. This pins the whole class: whatever new board read lands in any of them, a count moves.
//
// Drives rail-board-push-fixture. Skipped unless FRIZZ_RAIL_BOARD_PUSH_E2E_URL names a vite serving the
// fixtures (scripts/e2e-web.mjs sets it).
const baseUrl = process.env.FRIZZ_RAIL_BOARD_PUSH_E2E_URL

type Scan = { reset(): void; records: Map<string, { count: number }> }
type Fixture = { delta(): void; start(): void; rest(): void; clear(): void; load(): void; go(path: string): void }
const DELTAS = 20

test("a board delta that moves no count re-renders no rail square, no drawer stack, and nothing atop the sidebar", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1100, height: 900, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.goto(`${baseUrl}/rail-board-push-fixture.html?scan=1`, { waitUntil: "networkidle0" })
    await page.waitForSelector("[data-project-rail] a[data-rail-reorderable]")
    await page.waitForSelector("[data-status-row] [data-project-crumb]")
    await page.waitForSelector("textarea[data-surface='newComposer']")
    await page.waitForFunction(() => Boolean((window as unknown as { __frizzScan?: Scan }).__frizzScan))
    await new Promise((resolve) => setTimeout(resolve, 300))

    const renders = () => page.evaluate(() => {
      const records = (window as unknown as { __frizzScan: Scan }).__frizzScan.records
      const count = (name: string) => records.get(name)?.count ?? 0
      return {
        wrapper: count("ProjectRail"), column: count("RailColumn"), squares: count("RailLink"), stack: count("DrawerStack"),
        sidebar: count("Sidebar"), statusRow: count("StatusRow"), breadcrumb: count("Breadcrumb"), projectMenu: count("ProjectMenu"), promptBox: count("DispatchForm"),
      }
    })
    await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
    for (let i = 0; i < DELTAS; i++) {
      await page.evaluate(() => (window as unknown as { __railFixture: Fixture }).__railFixture.delta())
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    // The scan reports a commit's renders after it, not inside it.
    await new Promise((resolve) => setTimeout(resolve, 500))
    const quiet = await renders()
    // Exact, not "at most": a scan that stopped seeing renders must fail here rather than pass the zeros.
    assert.equal(quiet.wrapper, DELTAS, "the wrapper reads every delta")
    assert.equal(quiet.sidebar, DELTAS, "the sidebar draws every delta")
    const { wrapper: _wrapper, sidebar: _sidebar, ...chrome } = quiet
    assert.deepEqual(chrome, { column: 0, squares: 0, stack: 0, statusRow: 0, breadcrumb: 0, projectMenu: 0, promptBox: 0 })

    // And a count that moves still reaches the squares.
    await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
    await page.evaluate(() => (window as unknown as { __railFixture: Fixture }).__railFixture.start())
    await new Promise((resolve) => setTimeout(resolve, 500))
    const moved = await renders()
    assert.equal(moved.column, 1, "a new running thread re-renders the column once")
    assert.ok(moved.squares > 0, "and its squares")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// AND WHERE THE RAIL IS MOUNTED BUT NOT DRAWN, IT TAKES NO DELTA AT ALL. RootLayout keeps it mounted, hidden, on
// a phone, under 800px and on the grid, so coming back to it rebuilds nothing, and its thin wrapper still took
// every delta there: 12 renders in 15s on a phone's thread page with five workers running, for a column nobody
// could see. Hidden, it subscribes to no board update (hooks.ts useBoardThreads and useBoardLoaded `drawn`): not a
// delta, not one that moves its counts, and not a board arriving or being cleared. Drawn again, it shows the
// counts of that moment from its first visible frame: every frame is sampled from before the change, so a frame
// of the counts it was hidden with fails here. One case per way the rail is hidden: the phone's own shell
// (`phone:hidden`), a desktop window under 800px (`max-columns:hidden`), and the route (the grid,
// lib/projectRail.ts routeShowsRail).
const HIDDEN = [
  { name: "a phone's thread page, widened to a desktop's", at: "/project/p0/thread/a", viewport: { width: 390, height: 844 }, show: { viewport: { width: 1100, height: 900 } } },
  { name: "a desktop window under 800px, widened", at: "/project/p0/thread/a", viewport: { width: 760, height: 900 }, show: { viewport: { width: 1100, height: 900 } } },
  { name: "the grid, left for a board", at: "/", viewport: { width: 1100, height: 900 }, show: { path: "/project/p0/thread/a" } },
] as const
for (const { name, at, viewport, show } of HIDDEN) {
  test(`on ${name}, the hidden rail renders for no board delta, and comes back with the latest counts`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    const browser = await launchHeadless()
    try {
      const page = await browser.newPage()
      await page.setViewport({ ...viewport, deviceScaleFactor: 1 })
      const errors: string[] = []
      page.on("pageerror", (e) => errors.push(String(e)))
      await page.goto(`${baseUrl}/rail-board-push-fixture.html?scan=1&at=${encodeURIComponent(at)}`, { waitUntil: "networkidle0" })
      await page.waitForSelector("[data-project-rail] a[data-rail-reorderable]")
      await page.waitForFunction(() => Boolean((window as unknown as { __frizzScan?: Scan }).__frizzScan))
      await new Promise((resolve) => setTimeout(resolve, 300))
      const railDrawn = () => page.evaluate(() => document.querySelector("[data-project-rail]")!.checkVisibility())
      assert.equal(await railDrawn(), false, "the rail is mounted and hidden")

      const renders = () => page.evaluate(() => {
        const records = (window as unknown as { __frizzScan: Scan }).__frizzScan.records
        const count = (component: string) => records.get(component)?.count ?? 0
        return { wrapper: count("ProjectRail"), column: count("RailColumn"), squares: count("RailLink"), sidebar: count("Sidebar") }
      })
      await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
      for (let i = 0; i < DELTAS; i++) {
        await page.evaluate(() => (window as unknown as { __railFixture: Fixture }).__railFixture.delta())
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      // The board goes and comes back, each on its own frame: a board arriving or being cleared is an update too.
      const fixture = (step: "clear" | "load" | "start" | "rest") => page.evaluate((s) => (window as unknown as { __railFixture: Fixture }).__railFixture[s](), step)
      await fixture("clear")
      await new Promise((resolve) => setTimeout(resolve, 100))
      await fixture("load")
      await new Promise((resolve) => setTimeout(resolve, 100))
      // Two that move the project's counts: one more running, and one waiting on the human (a queue badge).
      await fixture("start")
      await fixture("rest")
      // And the board goes once more and arrives with those counts, so the rail is shown on a board that came
      // while it was hidden.
      await fixture("clear")
      await new Promise((resolve) => setTimeout(resolve, 100))
      await fixture("load")
      await new Promise((resolve) => setTimeout(resolve, 500))
      const hidden = await renders()
      // The sidebar beside it draws every delta: a scan that stopped seeing renders fails here, not on the zeros.
      assert.ok(hidden.sidebar >= DELTAS, `the sidebar draws every delta (${hidden.sidebar})`)
      assert.deepEqual({ wrapper: hidden.wrapper, column: hidden.column, squares: hidden.squares }, { wrapper: 0, column: 0, squares: 0 })

      // Every frame from here on, with the rail's state in it: drawn or not, and the queue badge (only the project on screen has one: the polled counts are all zero).
      await page.evaluate(() => {
        const w = window as unknown as { __frames: { drawn: boolean; queued: string | null }[]; __sampling: boolean }
        w.__frames = []
        w.__sampling = true
        const sample = () => {
          const rail = document.querySelector("[data-project-rail]")!
          w.__frames.push({ drawn: rail.checkVisibility(), queued: rail.querySelector("[data-rail-queue-count]")?.getAttribute("data-rail-queue-count") ?? null })
          if (w.__sampling) requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
        // Two hidden frames on record before the change.
        return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      if ("viewport" in show) await page.setViewport({ ...show.viewport, deviceScaleFactor: 1 })
      else await page.evaluate((path) => (window as unknown as { __railFixture: Fixture }).__railFixture.go(path), show.path)
      await page.waitForFunction(() => document.querySelector("[data-project-rail]")!.checkVisibility())
      await new Promise((resolve) => setTimeout(resolve, 300))
      const frames = await page.evaluate(() => {
        const w = window as unknown as { __frames: { drawn: boolean; queued: string | null }[]; __sampling: boolean }
        w.__sampling = false
        return w.__frames
      })
      const drawn = frames.filter((frame) => frame.drawn)
      assert.ok(drawn.length > 0 && frames.some((frame) => !frame.drawn), "the samples span the rail coming back")
      assert.deepEqual([...new Set(drawn.map((frame) => frame.queued))], ["1"], "every frame that draws the rail draws the project's queue as it is now")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}

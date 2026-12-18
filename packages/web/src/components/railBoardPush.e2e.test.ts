import assert from "node:assert/strict"
import test from "node:test"

// WHAT A BOARD DELTA COSTS THE PAGE CHROME. The project rail (mounted on every page, hidden on a phone) and
// the drawer stack read the whole board, so every delta to any thread re-rendered every rail square with
// its Radix tooltip, and the stack with them: with 22 projects and 12 running threads, ~23,000 renders every
// ten seconds on an idle phone thread page, enough to make typing lag. Now the rail reads the board in a
// thin wrapper and its column re-renders only when the project's counts move, and the stack reads only the
// threads it draws. This pins the whole class: whatever new board read lands in either, a count moves.
//
// Drives rail-board-push-fixture. Skipped unless FRIZZ_RAIL_BOARD_PUSH_E2E_URL names a vite serving the
// fixtures (scripts/e2e-web.mjs sets it).
const baseUrl = process.env.FRIZZ_RAIL_BOARD_PUSH_E2E_URL

type Scan = { reset(): void; records: Map<string, { count: number }> }
type Fixture = { delta(): void; start(): void }
const DELTAS = 20

test("a board delta that moves no count re-renders no rail square and no drawer stack", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1100, height: 900, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.goto(`${baseUrl}/rail-board-push-fixture.html?scan=1`, { waitUntil: "networkidle0" })
    await page.waitForSelector("[data-project-rail] a[data-rail-reorderable]")
    await page.waitForFunction(() => Boolean((window as unknown as { __frizzScan?: Scan }).__frizzScan))
    await new Promise((resolve) => setTimeout(resolve, 300))

    const renders = () => page.evaluate(() => {
      const records = (window as unknown as { __frizzScan: Scan }).__frizzScan.records
      const count = (name: string) => records.get(name)?.count ?? 0
      return { wrapper: count("ProjectRail"), column: count("RailColumn"), squares: count("RailLink"), stack: count("DrawerStack") }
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
    assert.deepEqual({ column: quiet.column, squares: quiet.squares, stack: quiet.stack }, { column: 0, squares: 0, stack: 0 })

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

import assert from "node:assert/strict"
import test from "node:test"

// WHAT A BOARD DELTA COSTS THE DESKTOP SIDEBARS. A running thread sends the board several deltas a second, and
// until 2026-12-18 each one re-rendered every row's sub-agent list, every band header, the status row, the
// prompt box and the view chips on a project's board, and on All projects every project's header and running
// block as well: with 12 threads running, ~1,800 SubAgentRows renders every 15s beside a thread in the pane,
// ~3,800 on All projects, and every project header with its square ~450. Now a delta to one thread re-renders
// that thread's row and, on All projects, its project's running block, and nothing else in the column. This
// pins the class on the real components: a new board read in the column's chrome, a row that loses its memo
// or a callback rebuilt per render moves a count here.
//
// Drives sidebar-board-push-fixture. Skipped unless FRIZZ_SIDEBAR_BOARD_PUSH_E2E_URL names a vite serving the
// fixtures (scripts/e2e-web.mjs sets it).
const baseUrl = process.env.FRIZZ_SIDEBAR_BOARD_PUSH_E2E_URL

type Scan = { reset(): void; records: Map<string, { count: number }> }
type Fixture = { delta(): void; start(): void }
const DELTAS = 20

/** Every component drawn once per column that must not move on a delta to one thread. */
const CHROME = ["StatusRow", "Breadcrumb", "DispatchForm", "RailViewChips", "QuestionsRow", "SectionHeader"]

async function deltaRenders(query: string, names: readonly string[]) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.goto(`${baseUrl}/sidebar-board-push-fixture.html?scan=1${query}`, { waitUntil: "networkidle0" })
    await page.waitForSelector("[data-sidebar-item]")
    await page.waitForFunction(() => Boolean((window as unknown as { __frizzScan?: Scan }).__frizzScan))
    await new Promise((resolve) => setTimeout(resolve, 500))

    const renders = () => page.evaluate((names: readonly string[]) => {
      const records = (window as unknown as { __frizzScan: Scan }).__frizzScan.records
      return Object.fromEntries(names.map((name) => [name, records.get(name)?.count ?? 0]))
    }, names)
    const scan = (action: keyof Fixture) => page.evaluate((action: keyof Fixture) => {
      ;(window as unknown as { __sidebarFixture: Fixture }).__sidebarFixture[action]()
    }, action)
    await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
    for (let i = 0; i < DELTAS; i++) {
      await scan("delta")
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    // The scan reports a commit's renders after it, not inside it.
    await new Promise((resolve) => setTimeout(resolve, 500))
    const quiet = await renders()

    // A thread starting moves a count, and the column has to draw it.
    await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
    await scan("start")
    await new Promise((resolve) => setTimeout(resolve, 500))
    const moved = await renders()
    return { quiet, moved, errors }
  } finally {
    await browser.close()
  }
}

test("a delta to one thread re-renders its own row and none of a project board's chrome", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { quiet, errors } = await deltaRenders("", ["Sidebar", "ThreadRow", "SubAgentRows", ...CHROME])
  // Exact, not "at most": a scan that stopped seeing renders must fail here rather than pass the zeros.
  assert.equal(quiet.Sidebar, DELTAS, "the column reads every delta")
  assert.deepEqual({ ThreadRow: quiet.ThreadRow, SubAgentRows: quiet.SubAgentRows }, { ThreadRow: DELTAS, SubAgentRows: DELTAS }, "only the changed thread's row")
  assert.deepEqual(Object.fromEntries(CHROME.map((name) => [name, quiet[name]])), Object.fromEntries(CHROME.map((name) => [name, 0])))
  assert.deepEqual(errors, [])
})

for (const group of ["project", "status"] as const) {
  test(`a delta to one thread re-renders no other row and no project header on All projects, by ${group}`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const chrome = [...CHROME.filter((name) => name !== "Breadcrumb"), "ConsoleDispatch", "ProjectHeader", "ProjectSquare", "FoldedBand"]
    const { quiet, moved, errors } = await deltaRenders(`&surface=console&group=${group}`, ["ConsoleSidebar", "ThreadRow", "SubAgentRows", "RunningRows", ...chrome])
    assert.equal(quiet.ConsoleSidebar, DELTAS, "the column reads every delta")
    assert.deepEqual({ ThreadRow: quiet.ThreadRow, SubAgentRows: quiet.SubAgentRows }, { ThreadRow: DELTAS, SubAgentRows: DELTAS }, "only the changed thread's row")
    // By project, the changed thread's block re-renders, and the other two projects' do not.
    assert.equal(quiet.RunningRows, group === "project" ? DELTAS : 0, "only the changed project's running block")
    assert.deepEqual(Object.fromEntries(chrome.map((name) => [name, quiet[name]])), Object.fromEntries(chrome.map((name) => [name, 0])))
    // A new thread in beta still reaches its block and the rows' headers.
    if (group === "project") assert.equal(moved.RunningRows, 1, "a thread starting re-renders its project's block alone")
    else assert.ok(moved.SectionHeader > 0, "a thread starting re-renders the Running header")
    assert.deepEqual(errors, [])
  })
}

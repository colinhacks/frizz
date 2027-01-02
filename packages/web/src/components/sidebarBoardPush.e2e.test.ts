import assert from "node:assert/strict"
import test from "node:test"
import { clearOfClockTick, rendersPerDelta } from "../lib/boardPushRenders.ts"

// WHAT A BOARD DELTA COSTS THE DESKTOP SIDEBARS. A running thread sends the board several deltas a second, and
// until 2026-12-18 each one re-rendered every row's sub-agent list, every band header, the view chips and the
// Questions row, and on All projects every project's header and running block as well: with 12 threads
// running, ~4,700 SubAgentRows renders every 15s beside a thread in the pane and ~10,000 on All projects. The
// running thread's own row re-rendered too, with its two Radix tooltips, though a running thread's records
// move only fields the row does not draw. Now such a delta re-renders the column and nothing in it, while a
// change the row does draw (its title, its rest time, a sub-agent) still reaches exactly that row. This pins
// the class on the real components, in the real pane layout: a new board read in the column's chrome or the
// pane beside it, a row that loses its memo or a callback rebuilt per render moves a count here.
// It counts every component (lib/boardPushRenders.ts).
//
// Drives sidebar-board-push-fixture. Skipped unless FRIZZ_SIDEBAR_BOARD_PUSH_E2E_URL names a vite serving the
// fixtures (scripts/e2e-web.mjs sets it).
const baseUrl = process.env.FRIZZ_SIDEBAR_BOARD_PUSH_E2E_URL

type Scan = { reset(): void; records: Map<string, { count: number }> }
type Action = "delta" | "retitle" | "rest" | "subagent" | "start" | "poll"
type Counts = Record<string, number>
const DELTAS = 20

async function onFixture(query: string, drive: (run: (action: Action, times?: number) => Promise<Counts>) => Promise<void>) {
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
    /** Run `action` `times` times and return what rendered, from a fresh count: per delta for a run of deltas. */
    const run = async (action: Action, times = 1): Promise<Counts> => {
      await clearOfClockTick()
      await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
      for (let i = 0; i < times; i++) {
        await page.evaluate((action: Action) => (window as unknown as { __sidebarFixture: Record<Action, () => void> }).__sidebarFixture[action](), action)
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      // The scan reports a commit's renders after it, not inside it.
      await new Promise((resolve) => setTimeout(resolve, 500))
      if (action === "delta") return rendersPerDelta(page, times)
      return page.evaluate(() => Object.fromEntries([...(window as unknown as { __frizzScan: Scan }).__frizzScan.records].map(([name, { count }]) => [name, count])))
    }
    await drive(run)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

/** The launcher's status is polled every 8s for as long as the page is open, and the same answer moves no row. */
async function statusPollMovesNoRow(run: (action: Action, times?: number) => Promise<Counts>) {
  const polled = await run("poll", 5)
  for (const name of ["ThreadRow", "SubAgentRows", "DispatchForm"]) assert.equal(polled[name] ?? 0, 0, `a status poll re-renders no ${name}`)
}

/** What the row draws still reaches it: exactly the one row, once. */
async function drawnChangesReachTheRow(run: (action: Action) => Promise<Counts>) {
  assert.equal((await run("retitle")).ThreadRow, 1, "a new title re-renders its row")
  assert.equal((await run("rest")).ThreadRow, 1, "a new rest time re-renders its row")
  assert.equal((await run("subagent")).SubAgentRows, 1, "a new sub-agent re-renders its row's sub-agents")
}

test("a running thread's delta re-renders nothing in a project board's column", { skip: !baseUrl, timeout: 60_000 }, async () => {
  await onFixture("", async (run) => {
    // The column's own render is in it: a scan that stopped seeing renders must fail here too.
    assert.deepEqual(await run("delta", DELTAS), { Sidebar: 1 }, "the column reads every delta, and nothing in it draws again")
    await statusPollMovesNoRow(run)
    await drawnChangesReachTheRow(run)
  })
})

test("the Questions view in the pane passes a delta that asks nothing new by", { skip: !baseUrl, timeout: 60_000 }, async () => {
  await onFixture("&pane=questions", async (run) => {
    assert.deepEqual(await run("delta", DELTAS), { Sidebar: 1, QuestionsFeed: 1 }, "the column and the feed read every delta")
  })
})

for (const group of ["project", "status"] as const) {
  test(`a running thread's delta re-renders no row and no project header on All projects, by ${group}`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    await onFixture(`&surface=console&group=${group}`, async (run) => {
      // By project, the changed thread's block re-renders (its rows are compared by identity), and draws no row. The scan
      // counts it twice, the second time with no name: a memo with its own comparison is a fiber of its own.
      const block = group === "project" ? { RunningRows: 1, "<anonymous>": 1 } : {}
      assert.deepEqual(await run("delta", DELTAS), { ConsoleSidebar: 1, ...block }, "the column reads every delta")
      await statusPollMovesNoRow(run)
      await drawnChangesReachTheRow(run)
      // A new thread in beta still reaches its block and the band's header.
      const moved = await run("start")
      if (group === "project") assert.equal(moved.RunningRows, 1, "a thread starting re-renders its project's block alone")
      else assert.ok((moved.SectionHeader ?? 0) > 0, "a thread starting re-renders the Running header")
    })
  })
}

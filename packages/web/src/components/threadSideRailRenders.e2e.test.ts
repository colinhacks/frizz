import assert from "node:assert/strict"
import test from "node:test"

// WHAT A BOARD DELTA TO A THREAD COSTS THE ROWS THAT LIST ITS RUNNING WORK. A running thread's row on the board
// changes several times a second (its last line, its activity time), and every surface that lists what it has
// running renders with it: the full-screen page's side rail, the resting card's table, the line of counts over
// a prompt box and the panel each count opens. Until 2026-12-18 each of them drew every row again on every
// delta. On a phone's thread page, whose rail is not even displayed, four background shell rows rendered 120
// times in 15s. Now a row renders when what it draws changes, or its clock ticks: the rows are memoized
// (AwaitingBackgroundCard.tsx, ChildOpRow.tsx), the board keeps an item's identity while it says the same
// (store.ts sharedUpserts), a row's callbacks are held per item (lib/heldCallback.ts), and the rail draws no
// rows below the split width, where it is hidden (StandaloneThreadPage.tsx SidePane).
//
// Drives transcript-tail-fixture with `?ops=1` (sub-agents, background shells, a child thread, a watched PR, a
// monitor and a timer beside the running thread). Each delta is the thread again as a new object with its last
// line and activity time moved on, and the work it lists moved on as well (each sub-agent's activity and count
// of calls, each shell's last output, the child thread's last line): nothing any row draws. Skipped unless FRIZZ_TRANSCRIPT_TAIL_E2E_URL names a vite
// serving the fixtures (scripts/e2e-web.mjs sets it).
const baseUrl = process.env.FRIZZ_TRANSCRIPT_TAIL_E2E_URL

type Scan = { reset(): void; records: Map<string, { count: number }> }
type Thread = { subAgents: { label: string; toolUses?: number }[]; bgShells: { state: string; lastActivityAt?: string }[] }
type Fixture = { touch(patch?: object | ((thread: Thread) => object)): void }
const DELTAS = 8
// Every component that draws one row of running work, on any of these surfaces.
const ROWS = ["AgentRow", "BgShellRow", "ShellWatchRow", "ChildThreadRow", "GithubWatchRow", "CommandWatchRow", "TimerRow", "SavedLinkRow", "WaitRow", "ChildOpRow", "OpsCount", "LiveDot"]

type Page = Awaited<ReturnType<typeof open>>["page"]
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// The rows' clock (lib/liveClock.ts) ticks on the wall clock's 30s edges, and a tick is a render the rows owe.
// A window of deltas starts clear of the next edge, so the rows render for nothing but the deltas.
async function clearOfClockTick(): Promise<void> {
  const toEdge = 30_000 - (Date.now() % 30_000)
  if (toEdge < 5_000) await sleep(toEdge + 250)
}

async function open(viewport: { width: number; height: number; isMobile?: boolean; hasTouch?: boolean }, query: string) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  // The caller closes the browser once this returns; a setup that fails closes it here, or it outlives the run.
  try {
    const page = await browser.newPage()
    await page.setViewport({ ...viewport, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.goto(`${baseUrl}/transcript-tail-fixture.html?scan=1&ops=1&${query}`, { waitUntil: "load" })
    await page.waitForSelector("[data-transcript-source-id]")
    await page.waitForFunction(() => Boolean((window as unknown as { __frizzScan?: Scan }).__frizzScan))
    await sleep(1500)
    return { browser, page, errors }
  } catch (error) {
    await browser.close()
    throw error
  }
}

/** Renders per component over `times` deltas, each made by `delta` (a plain delta by default). */
async function renders(page: Page, times = DELTAS, patch?: (thread: Thread) => object): Promise<Record<string, number>> {
  await clearOfClockTick()
  await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
  for (let i = 0; i < times; i++) {
    await page.evaluate((source: string | undefined) => {
      const fixture = (window as unknown as { __tailFixture: Fixture }).__tailFixture
      // A function crosses as its source, since the thread it reads is the page's.
      fixture.touch(source ? (new Function(`return ${source}`)() as (thread: Thread) => object) : undefined)
    }, patch?.toString())
    await sleep(150)
  }
  await sleep(300)
  return page.evaluate(() => Object.fromEntries([...(window as unknown as { __frizzScan: Scan }).__frizzScan.records].map(([name, r]) => [name, r.count])))
}

const rowRenders = (counts: Record<string, number>) => Object.fromEntries(ROWS.map((name) => [name, counts[name] ?? 0]).filter(([, n]) => n !== 0))

const PAGES = [
  { name: "a phone", viewport: { width: 390, height: 844, isMobile: true, hasTouch: true }, drawn: false },
  { name: "a desktop", viewport: { width: 1400, height: 900 }, drawn: true },
]
for (const { name, viewport, drawn } of PAGES) {
  test(`on ${name}, a board delta to a thread renders none of its side rail's rows on its own page`, { skip: !baseUrl, timeout: 90_000 }, async () => {
    const { browser, page, errors } = await open(viewport, "surface=page")
    try {
      const railRows = await page.evaluate(() => document.querySelectorAll("[data-focus-rail] [data-wait-row]").length)
      // Drawn, the rail lists every row; hidden below the split width, it draws none to hide.
      if (drawn) assert.ok(railRows >= 12, `the rail lists the thread's work (${railRows} rows)`)
      else assert.equal(railRows, 0, "a hidden rail draws no rows")
      const counts = await renders(page)
      // The surface takes every delta: a scan that stopped seeing them must fail here, not pass the zeros.
      assert.ok((counts.ChatView ?? 0) >= DELTAS, `the surface renders for each delta (${counts.ChatView})`)
      assert.deepEqual(rowRenders(counts), {}, "no row renders for a delta that changes nothing it draws")
      if (drawn) {
        assert.ok((counts.FocusRailRows ?? 0) >= DELTAS, `the drawn rail reads each delta (${counts.FocusRailRows})`)
      } else {
        // Hidden, the rail itself skips them too, and the transcript's changes as well: it reads none of it.
        assert.deepEqual({ box: counts.FocusRailBox ?? 0, rows: counts.FocusRailRows ?? 0 }, { box: 0, rows: 0 }, "a hidden rail renders nothing for a delta")
        await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
        for (let i = 0; i < 4; i++) {
          await page.evaluate(() => (window as unknown as { __tailFixture: { narrate(): void } }).__tailFixture.narrate())
          await sleep(150)
        }
        await sleep(300)
        const narrated = await page.evaluate(() => Object.fromEntries([...(window as unknown as { __frizzScan: Scan }).__frizzScan.records].map(([name, r]) => [name, r.count])))
        assert.ok((narrated.ThreadMessage ?? 0) >= 4, `the transcript took the new messages (${narrated.ThreadMessage})`)
        assert.equal(narrated.FocusRailBox ?? 0, 0, "a hidden rail renders nothing for a change to the transcript")
        // Widened past the split, the rail is drawn with every row, and reads the file groups it owed once.
        const filesReads = () => page.evaluate(() => ((window as unknown as { __rpcCalls?: string[] }).__rpcCalls ?? []).filter((method) => method === "threadFiles").length)
        assert.equal(await filesReads(), 0, "a hidden rail reads no file groups")
        // The same page, wider (a change of `isMobile` would reload it).
        await page.setViewport({ ...viewport, width: 1400, height: 900, deviceScaleFactor: 1 })
        await page.waitForFunction(() => document.querySelectorAll("[data-focus-rail] [data-wait-row]").length >= 12, { timeout: 5000 })
        await sleep(500)
        assert.equal(await filesReads(), 1, "the read a hidden rail owed is paid once it is drawn")
      }
      if (drawn) {
        // And the other way: a delta that changes what a row draws renders that row, and only it. The live
        // progress of a sub-agent or a shell, running or settled (whose row carries a ×), is not drawn on its
        // row; a sub-agent's label and a shell's state are.
        const progress = await renders(page, 3, (thread) => ({
          subAgents: thread.subAgents.map((agent) => ({ ...agent, toolUses: (agent.toolUses ?? 0) + 1 })),
          bgShells: thread.bgShells.map((shell) => ({ ...shell, lastActivityAt: new Date().toISOString() })),
        }))
        assert.deepEqual(rowRenders(progress), {}, "the live progress of its sub-agents and shells, which no row draws, renders no row")
        const relabeled = await renders(page, 1, (thread) => ({ subAgents: thread.subAgents.map((agent, i) => (i === 1 ? { ...agent, label: `${agent.label} again` } : agent)) }))
        assert.equal(relabeled.AgentRow ?? 0, 1, "a sub-agent's new label renders its row, and no other")
        const stopped = await renders(page, 1, (thread) => ({ bgShells: thread.bgShells.map((shell, i) => (i === 0 ? { ...shell, state: "stale" } : shell)) }))
        assert.equal(stopped.BgShellRow ?? 0, 1, "a shell that stopped renders its row, and no other")
        assert.equal(stopped.AgentRow ?? 0, 0)
      }
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}

// The same rows elsewhere: the line of counts over a desktop drawer's prompt box and each count's panel, open,
// and the resting card's table when the thread rests on its shells.
test("a board delta to a thread renders none of the rows in its line of counts, its open panels or its resting card", { skip: !baseUrl, timeout: 120_000 }, async () => {
  for (const kind of ["", "agent", "shell", "pr", "command", "timer"]) {
    const { browser, page, errors } = await open({ width: 1000, height: 900 }, "surface=drawer")
    try {
      await page.waitForSelector("[data-ops-count]")
      if (kind) {
        await page.click(`[data-ops-count=${kind}]`)
        await page.waitForSelector(`[data-queue-ops-panel=${kind}]`)
        await sleep(400)
      }
      const counts = await renders(page)
      assert.ok((counts.QueueOpsSummary ?? 0) >= DELTAS, `the line reads each delta (${counts.QueueOpsSummary})`)
      assert.deepEqual(rowRenders(counts), {}, `no row renders${kind ? ` in the ${kind} panel` : " in the line"}`)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
  const { browser, page, errors } = await open({ width: 1000, height: 900 }, "surface=drawer&rest=1")
  try {
    await page.waitForSelector("[data-wait-kind=shell]")
    const counts = await renders(page)
    assert.ok((counts.AwaitingBackgroundCard ?? 0) >= DELTAS, `the resting card reads each delta (${counts.AwaitingBackgroundCard})`)
    assert.deepEqual(rowRenders(counts), {}, "no row of the resting card renders")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// THE READER'S CHOICES ON THE RAIL OUTLAST A NARROWER WINDOW. Below the split width the rail draws no rows, and
// the rows are where an open answer and a folded checkout were kept until 2026-12-18: narrowed and widened
// again, the rail came back with the answer closed and the checkout unfolded. They are kept in the rail's box,
// which stays mounted (FocusRail useRailView).
test("an aside's answer the reader opened and a checkout they folded stay so when the window narrows and widens", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { browser, page, errors } = await open({ width: 1410, height: 900 }, "surface=page")
  try {
    await page.waitForSelector("[data-focus-rail] [data-aside-rail='asd_tail1'] button")
    await page.waitForSelector("[data-focus-rail] [data-worktree-changes]")
    await page.click("[data-focus-rail] [data-aside-rail='asd_tail1'] button")
    await page.waitForSelector("[data-focus-rail] [data-aside-rail-answer]")
    // Fold the first checkout's group, which keeps the second open: an override of the saved default.
    const folds = () => page.evaluate(() => [...document.querySelectorAll("[data-focus-rail] button[aria-expanded]")].filter((b) => b.textContent?.startsWith("Changes in")).map((b) => b.getAttribute("aria-expanded")))
    const before = await folds()
    assert.equal(before.length, 2, "two checkouts are listed")
    await page.evaluate(() => ([...document.querySelectorAll("[data-focus-rail] button[aria-expanded]")].find((b) => b.textContent?.startsWith("Changes in")) as HTMLElement).click())
    await sleep(200)
    const folded = await folds()
    assert.notDeepEqual(folded, before, "the first checkout folds")
    assert.notEqual(folded[0], folded[1], "on its own")

    await page.setViewport({ width: 1000, height: 900, deviceScaleFactor: 1 })
    await page.waitForFunction(() => document.querySelectorAll("[data-focus-rail] [data-wait-row]").length === 0, { timeout: 5000 })
    await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: 1 })
    await page.waitForSelector("[data-focus-rail] [data-aside-rail='asd_tail1']")
    await sleep(300)
    assert.ok(await page.$("[data-focus-rail] [data-aside-rail-answer]"), "the answer is still open")
    assert.deepEqual(await folds(), folded, "the checkouts are folded as they were")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

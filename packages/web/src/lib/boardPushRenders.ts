// WHAT A RUN OF BOARD DELTAS DREW, for the e2e guards that push them (railBoardPush, sidebarBoardPush and
// phoneBoardPush .e2e.test.ts). Every component the dev render scan (`?scan=1`) saw, never a list of names: a list
// passes the next component added to a shell that reads every delta. The phone's + and placeholders, its queue order
// and the desktop's Pinned band each re-rendered on every delta beside a list that did not name them (2027-01-02).

type Scan = { records: Map<string, { count: number }> }
type Page = Awaited<ReturnType<Awaited<ReturnType<typeof import("../../../../scripts/lib/headless-browser.mjs").launchHeadless>>["newPage"]>>

/** The most renders in a run that are put down to the page's own reads (a status poll landing in it). */
const STRAYS = 2

/**
 * Wait until the shared clock (lib/liveClock.ts) is a run's length away from its tick, every 30s on the wall clock's
 * edge: a tick draws every row that shows a time, as it should, and a run it lands in counts those rows.
 */
export async function clearOfClockTick(): Promise<void> {
  const toTick = 30_000 - (Date.now() % 30_000)
  if (toTick < 6_000) await new Promise((resolve) => setTimeout(resolve, toTick + 300))
}

/**
 * How many times each component drew per delta, over `deltas` of them: a whole number for one that keeps pace with
 * them, give or take STRAYS, and a fraction for one that draws on some of them, which a guard must fail on too.
 */
export async function rendersPerDelta(page: Page, deltas: number): Promise<Record<string, number>> {
  const counts = await page.evaluate(() => [...(window as unknown as { __frizzScan: Scan }).__frizzScan.records].map(([name, { count }]) => [name, count] as const))
  return Object.fromEntries(counts.filter(([, count]) => count > STRAYS).map(([name, count]) => {
    const whole = Math.round(count / deltas)
    return [name, Math.abs(count - whole * deltas) <= STRAYS ? whole : count / deltas] as const
  }))
}

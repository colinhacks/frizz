// WHAT A RUN OF BOARD DELTAS DREW, for the e2e guards that push them (railBoardPush, sidebarBoardPush and
// phoneBoardPush .e2e.test.ts). Every component the dev render scan (`?scan=1`) saw, never a list of names: a list
// passes the next component added to a shell that reads every delta. The phone's + and placeholders, its queue order
// and the desktop's Pinned band each re-rendered on every delta beside a list that did not name them (2027-01-02).

type Scan = { records: Map<string, { count: number }> }
type Page = Awaited<ReturnType<Awaited<ReturnType<typeof import("../../../../scripts/lib/headless-browser.mjs").launchHeadless>>["newPage"]>>

/**
 * How many times each component drew per delta, over `deltas` of them. Rounded, so a render or two of the page's own
 * reads landing in the window (a status poll) is not put down to the deltas, and one drawn twice by each still is.
 */
export async function rendersPerDelta(page: Page, deltas: number): Promise<Record<string, number>> {
  const counts = await page.evaluate(() => [...(window as unknown as { __frizzScan: Scan }).__frizzScan.records].map(([name, { count }]) => [name, count] as const))
  return Object.fromEntries(counts.map(([name, count]) => [name, Math.round(count / deltas)] as const).filter(([, perDelta]) => perDelta > 0))
}

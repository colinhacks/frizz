import assert from "node:assert/strict"
import test from "node:test"

// SETTINGS AND RELOAD STAND AT THE RAIL'S FOOT WHILE THE RAIL SHOWS, and in the status row whenever it does
// not (2026-11-30; ProjectRail.tsx RailFoot, StatusRow.tsx, lib/projectRail.ts useProjectRailShowing). The
// complaint this answers is a gear that moved with the window and the pane, so the test is the gear's
// PLACE: one spot on every surface at every width the rail shows at, and a gear in the row below that.
//
// Point it at a board URL of an isolated adhoc stack with a thread in the queue, a project with no thread
// at all, and the Console (two or three projects; seed-console-bands.mjs seeds the threads):
//   nub scripts/adhoc-stack.mjs --port=47731 --project=<repo a> --also-project=<repo b> --also-project=<empty repo c> > stack.log 2>&1
//   nub scripts/seed-console-bands.mjs --home=<home> --project=<a id>=<a dir> --project=<b id>=<b dir> --done=3,2
//   FRIZZ_RAIL_SETTINGS_E2E_URL=http://127.0.0.1:47731/project/<a> FRIZZ_RAIL_SETTINGS_E2E_EMPTY=<c slug> \
//     nub run test packages/web/src/components/railSettings.e2e.test.ts
// The rail setting is put back as it was found. An adhoc stack has no supervisor, so the reload button is
// answered in the browser: a launcher with an update to offer.
const boardUrl = process.env.FRIZZ_RAIL_SETTINGS_E2E_URL?.replace(/\/$/, "")
const emptySlug = process.env.FRIZZ_RAIL_SETTINGS_E2E_EMPTY

type PuppeteerModule = typeof import("puppeteer")
type Browser = Awaited<ReturnType<PuppeteerModule["launch"]>>
type Page = Awaited<ReturnType<Browser["newPage"]>>

const SUPERVISOR = { protocol: 1, state: "ready", updateRestart: true, version: "0.15.55", updateVersion: "0.16.0", updateAvailable: true }

/** A build that would not promote: what the supervisor answers a refused update. */
const REFUSED = "npm ERR! 404 frizz-server@0.16.0 is not in this registry"

async function open(browser: Browser, width: number, height: number, refuseUpdate = false): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  await page.setRequestInterception(true)
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/_frizz/control/status") {
      void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(SUPERVISOR) })
    } else if (refuseUpdate && new URL(request.url()).pathname === "/_frizz/control/update-restart") {
      void request.respond({ status: 500, contentType: "application/json", body: JSON.stringify({ error: REFUSED }) })
    } else void request.continue()
  })
  await page.setViewport({ width, height })
  return { page, errors }
}

/** What the page draws where: the rail's gear and reload, and the visible status row's parts. */
function readout() {
  const box = (el: Element | null | undefined) => {
    const r = el?.getBoundingClientRect()
    return r && r.width > 0 ? { x: r.left, y: r.top, w: r.width } : null
  }
  const row = [...document.querySelectorAll("[data-status-row]")].find((el) => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.right > 0 && r.left < innerWidth
  })
  return {
    railGear: box(document.querySelector("[data-rail-settings]")),
    railReload: box(document.querySelector('[data-restart-frizz="rail"] button')),
    rowGear: box(row?.querySelector('button[aria-label="Settings"]')),
    rowReload: box(row?.querySelector('[data-restart-frizz="row"] button')),
    rowCrumb: row?.querySelector("[data-project-crumb]") != null,
    rowHouse: row?.querySelector('a[aria-label="Projects"]') != null,
    gears: [...document.querySelectorAll('button[aria-label="Settings"]')].filter((el) => el.getBoundingClientRect().width > 0).length,
  }
}

test("the gear stands in one spot at the rail's foot on every surface, and the row keeps it under 800px", { skip: !boardUrl || !emptySlug, timeout: 300_000 }, async () => {
  const origin = new URL(boardUrl!).origin
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  await api.waitForHealth()
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const board = (await api.query("board")) as { threads: { id: string; archived?: boolean }[] }
  const thread = board.threads.find((t) => !t.archived)?.id
  assert.ok(thread, "the board has a thread to open")
  const surfaces: [string, string][] = [
    ["board", boardUrl!],
    ["pane", `${boardUrl}?thread=${thread}`],
    ["full screen", `${boardUrl}/thread/${thread}`],
    ["first task", `${origin}/project/${emptySlug}`],
    ["Console", `${origin}/console`],
    ["status list", `${boardUrl}/status/archived`],
  ]
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  try {
    await api.mutate("settingsSet", { ...settings, projectRail: true })
    for (const [width, height] of [[1440, 900], [1000, 800], [760, 800]] as const) {
      for (const [name, url] of surfaces) {
        const { page, errors } = await open(browser, width, height)
        try {
          await page.goto(url, { waitUntil: "networkidle2" })
          await page.waitForFunction(() => document.querySelector('button[aria-label="Settings"]') !== null, { timeout: 20_000 })
          // The reload button waits on the supervisor's answer.
          await page.waitForFunction(() => document.querySelector("[data-restart-frizz] button") !== null, { timeout: 10_000 })
          const seen = await page.evaluate(readout)
          const where = `${name} at ${width}px`
          if (width >= 800) {
            // The rail's foot: 8px in from the left (the 40px square centered in the 56px column) and 12px up
            // from the bottom (the rail's own py-3), whatever the page beside it is doing.
            assert.deepEqual(seen.railGear, { x: 8, y: height - 52, w: 40 }, `${where}: the gear is in the window's bottom-left corner`)
            assert.ok(seen.railReload && seen.railReload.y === height - 100, `${where}: reload stands over the gear`)
            assert.equal(seen.rowGear, null, `${where}: the row draws no gear`)
            assert.equal(seen.rowReload, null, `${where}: the row draws no reload`)
            assert.equal(seen.rowHouse, false, `${where}: the rail's house is the one`)
            assert.equal(seen.rowCrumb, false, `${where}: the rail is the switcher`)
            await page.click("[data-rail-settings]")
          } else if (name === "full screen") {
            // Full screen under 800px the sidebar, and the row with it, is put away off the left edge;
            // pointing at that edge brings it back (ThreadPane.tsx). Unchanged by the rail.
            assert.equal(seen.railGear, null, `${where}: no rail`)
            await page.mouse.move(2, height / 2)
            await page.waitForSelector("[data-pane-sidebar-peek] [data-status-row] button[aria-label='Settings']", { visible: true, timeout: 5_000 })
            await page.click("[data-pane-sidebar-peek] [data-status-row] button[aria-label='Settings']")
          } else {
            assert.equal(seen.railGear, null, `${where}: the rail is hidden, and draws nothing`)
            assert.equal(seen.railReload, null, `${where}: no second update control in the hidden rail`)
            assert.ok(seen.rowGear, `${where}: the row keeps the gear`)
            assert.ok(seen.rowReload, `${where}: the row keeps reload`)
            assert.ok(seen.rowHouse, `${where}: the row keeps the house`)
            if (name !== "Console") assert.ok(seen.rowCrumb, `${where}: the row keeps the project switcher`)
            await page.click('[data-status-row] button[aria-label="Settings"]')
          }
          assert.equal(seen.gears, 1, `${where}: exactly one gear on screen`)
          await page.waitForSelector('[role="dialog"][aria-label="Settings"]', { timeout: 5_000 })
          assert.deepEqual(errors, [], `${where}: no page errors`)
        } finally {
          await page.close()
        }
      }
    }
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

test("the rail's update panel opens to the right, its arrow on the reload glyph", { skip: !boardUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  try {
    await api.mutate("settingsSet", { ...settings, projectRail: true })
    const { page, errors } = await open(browser, 1440, 900)
    await page.goto(boardUrl!, { waitUntil: "networkidle2" })
    await page.waitForSelector('[data-restart-frizz="rail"] button')
    await page.hover('[data-restart-frizz="rail"] button')
    await page.waitForSelector("#update-restart-popover")
    const geometry = await page.evaluate(() => {
      const panel = document.getElementById("update-restart-popover")!.getBoundingClientRect()
      const arrow = document.querySelector("#update-restart-popover > span[aria-hidden]")!.getBoundingClientRect()
      const button = document.querySelector('[data-restart-frizz="rail"] button')!.getBoundingClientRect()
      const glyph = document.querySelector('[data-restart-frizz="rail"] button svg')!.getBoundingClientRect()
      return {
        rightOfButton: panel.left > button.right,
        onScreen: panel.bottom <= innerHeight && panel.top >= 0,
        arrowOnGlyph: Math.abs(arrow.top + arrow.height / 2 - (glyph.top + glyph.height / 2)) < 0.5,
        apexGap: Math.round((arrow.left - button.right) * 10) / 10,
      }
    })
    assert.deepEqual(geometry, { rightOfButton: true, onScreen: true, arrowOnGlyph: true, apexGap: 4.5 })
    assert.deepEqual(errors, [])
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

// THE GRID KEEPS THE RAIL MOUNTED, HIDDEN (routes.tsx RootLayout), so a foot that ignored the route stayed
// mounted behind it, and the reload button's failure card, portaled to <body>, came along: open it at the
// rail, click the house, and it floated over the grid (pullfrog on #102). The foot asks the route
// (lib/projectRail.ts routeShowsRail), so on the grid there is no foot and no card.
test("a failure card opened at the rail does not follow the operator onto the / grid", { skip: !boardUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  try {
    await api.mutate("settingsSet", { ...settings, projectRail: true })
    const { page, errors } = await open(browser, 1440, 900, true)
    await page.goto(boardUrl!, { waitUntil: "networkidle2" })
    await page.waitForSelector('[data-restart-frizz="rail"] button')
    await page.click('[data-restart-frizz="rail"] button')
    await page.mouse.move(700, 300)
    // The card's heading; the reason under it is the server's own reading of the 500.
    await page.waitForFunction(() => [...document.querySelectorAll('[role="alert"]')].some((el) => el.textContent?.startsWith("Update failed")), { timeout: 5_000 })
    await page.click("[data-rail-home]")
    await page.waitForFunction(() => location.pathname === "/" && !new URLSearchParams(location.search).has("thread"), { timeout: 10_000 })
    // The URL moves before React commits the page, so wait for the grid itself, then a beat for the layout.
    await page.waitForSelector("[data-home-grid]", { timeout: 10_000 })
    await new Promise((resolve) => setTimeout(resolve, 500))
    const onGrid = await page.evaluate(() => ({
      foot: document.querySelector("[data-rail-foot]") !== null,
      card: [...document.querySelectorAll('[role="alert"]')].some((el) => el.textContent?.startsWith("Update failed")),
    }))
    assert.deepEqual(onGrid, { foot: false, card: false }, "the grid draws neither the rail's foot nor its failure card")
    assert.deepEqual(errors, [])
    await page.close()
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

// NO DEAD SPACE IN THE RAIL'S COLUMN (lib/railControls.ts RAIL_HIT_*). A pointer anywhere from the window's
// top edge to its bottom edge, at any x in the column, is over a control: beside a square, in the gap
// between two, across a hairline, between reload and the gear. The one place allowed to hit nothing is the
// band's own empty space under its last square, which is no gap between targets. Asked of the hit test
// (elementFromPoint), the question the browser answers for a click.
test("every point in the rail's column between its controls hits one of them", { skip: !boardUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  try {
    await api.mutate("settingsSet", { ...settings, projectRail: true })
    const { page, errors } = await open(browser, 1440, 900)
    await page.goto(boardUrl!, { waitUntil: "networkidle2" })
    await page.waitForSelector('[data-restart-frizz="rail"] button')
    const scan = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Projects"]')!
      const column = nav.getBoundingClientRect()
      const targets = [...nav.querySelectorAll<HTMLElement>("a, button")]
      const squares = targets.filter((el) => el.closest(".frizz-rail-scroll"))
      const lastSquare = squares[squares.length - 1]!.getBoundingClientRect()
      const add = nav.querySelector('button[aria-label="Add a project"]')!.getBoundingClientRect()
      const misses: string[] = []
      const narrow: string[] = []
      for (let y = 0; y < innerHeight; y++) {
        const hits = [column.left + 0.5, column.left + 8, column.left + column.width / 2, column.right - 9, column.right - 1.5]
          .map((x) => document.elementFromPoint(x, y)?.closest("a, button") ?? null)
        const center = hits[2]
        if (!center) {
          // The band's empty space: below the last square's reach (6px of padding) and above the add button's (12px).
          if (!(y >= lastSquare.bottom + 6 && y < add.top - 12)) misses.push(`y=${y}`)
        } else if (hits.some((hit) => hit !== center)) narrow.push(`y=${y}`)
      }
      // Each control still owns its own square: the hit at its center is itself.
      const owns = targets.every((el) => {
        const r = el.getBoundingClientRect()
        return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("a, button") === el
      })
      return { targets: targets.length, misses, narrow, owns }
    })
    assert.ok(scan.targets >= 5, "the rail draws its head, squares, add, reload and the gear")
    assert.deepEqual(scan.misses, [], "no dead rows between the rail's controls")
    assert.deepEqual(scan.narrow, [], "each control spans the column's full width")
    assert.equal(scan.owns, true, "each control is what its own center hits")
    assert.deepEqual(errors, [])
    await page.close()
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

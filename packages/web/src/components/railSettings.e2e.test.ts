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

// THE RAIL HAS TWO STYLES since 2026-12-04 (Settings.projectRailStyle): `icons`, the 57px column of 40px squares,
// and `labeled`, a 224px column of 32px rows, the default. A labeled rail draws as icons below the `wide` band
// (lib/projectRail.ts useProjectRailLabeled), so a test of what both share runs each style, and expects squares
// from a labeled rail under 1360px.
type RailStyle = "icons" | "labeled"
const STYLES: RailStyle[] = ["icons", "labeled"]
const LABELED_FROM = 1360
const drawsLabeled = (style: RailStyle, width: number) => style === "labeled" && width >= LABELED_FROM
/** The rail's reload button in either style: `rail` on the squares' column, `sidebar` as a labeled row. */
const RAIL_RELOAD = ':is([data-restart-frizz="rail"], [data-restart-frizz="sidebar"]) button'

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
    railStyle: document.querySelector("nav[data-project-rail]")?.getAttribute("data-rail-style") ?? null,
    railGear: box(document.querySelector("[data-rail-settings]")),
    railReload: box(document.querySelector(':is([data-restart-frizz="rail"], [data-restart-frizz="sidebar"]) button')),
    rowGear: box(row?.querySelector('button[aria-label="Settings"]')),
    rowReload: box(row?.querySelector('[data-restart-frizz="row"] button')),
    rowCrumb: row?.querySelector("[data-project-crumb]") != null,
    rowHouse: row?.querySelector('a[aria-label="Projects"]') != null,
    gears: [...document.querySelectorAll('button[aria-label="Settings"]')].filter((el) => el.getBoundingClientRect().width > 0).length,
  }
}

test("the gear stands in one spot at the rail's foot on every surface, in either style, and the row keeps it under 800px", { skip: !boardUrl || !emptySlug, timeout: 900_000 }, async () => {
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
    for (const style of STYLES) {
      await api.mutate("settingsSet", { ...settings, projectRail: true, projectRailStyle: style })
      for (const [width, height] of [[1440, 900], [1000, 800], [760, 800]] as const) {
        for (const [name, url] of surfaces) {
          const { page, errors } = await open(browser, width, height)
          try {
            await page.goto(url, { waitUntil: "networkidle2" })
            await page.waitForFunction(() => document.querySelector('button[aria-label="Settings"]') !== null, { timeout: 20_000 })
            // The reload button waits on the supervisor's answer.
            await page.waitForFunction(() => document.querySelector("[data-restart-frizz] button") !== null, { timeout: 10_000 })
            const seen = await page.evaluate(readout)
            const where = `${name} at ${width}px, ${style}`
            if (width >= 800) {
              const labeled = drawsLabeled(style, width)
              assert.equal(seen.railStyle, labeled ? "labeled" : "icons", `${where}: the rail draws ${labeled ? "labeled" : "as squares"}`)
              // The rail's foot, 12px up from the bottom (the rail's own py-3), whatever the page beside it is
              // doing, and 32px tall in either style. As squares, 8px in from the left (the 40px control centered
              // in the 56px column), reload right over it with no gap (lib/railControls.ts RAIL_ACTION).
              // Labeled, a row inside the column's 8px padding (207px: the 224px column less its border and that
              // padding), reload one row and the 2px gap over it.
              assert.deepEqual(seen.railGear, labeled ? { x: 8, y: height - 44, w: 207 } : { x: 8, y: height - 44, w: 40 }, `${where}: the gear is in the window's bottom-left corner`)
              assert.ok(seen.railReload && seen.railReload.y === height - (labeled ? 78 : 76), `${where}: reload stands over the gear`)
              assert.equal(seen.rowGear, null, `${where}: the row draws no gear`)
              assert.equal(seen.rowReload, null, `${where}: the row draws no reload`)
              // The breadcrumb stays beside the rail (maintainer 2026-12-04); the Console's lone house leaves it to
              // the rail's head, the same link (2026-12-08).
              if (name === "Console") assert.ok(!seen.rowHouse, `${where}: the house is the rail's, not the row's`)
              else assert.ok(seen.rowHouse, `${where}: the row keeps the house`)
              if (name !== "Console") assert.ok(seen.rowCrumb, `${where}: the row keeps the project switcher`)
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
            await page.waitForSelector('[role="dialog"][aria-label="Settings"]', { timeout: 5_000 }).catch((error: Error) => {
              throw new Error(`${where}: the gear opens Settings: ${error.message}`)
            })
            assert.deepEqual(errors, [], `${where}: no page errors`)
          } finally {
            await page.close()
          }
        }
      }
    }
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

test("the rail's update panel opens to the right, its arrow on the reload glyph, in either style", { skip: !boardUrl, timeout: 600_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  try {
    for (const style of STYLES) {
      await api.mutate("settingsSet", { ...settings, projectRail: true, projectRailStyle: style })
      const { page, errors } = await open(browser, 1440, 900)
      await page.goto(boardUrl!, { waitUntil: "networkidle2" })
      await page.waitForSelector(RAIL_RELOAD)
      await page.hover(RAIL_RELOAD)
      await page.waitForSelector("#update-restart-popover")
      const geometry = await page.evaluate((selector) => {
        const panel = document.getElementById("update-restart-popover")!.getBoundingClientRect()
        const arrow = document.querySelector("#update-restart-popover > span[aria-hidden]")!.getBoundingClientRect()
        const button = document.querySelector(selector)!.getBoundingClientRect()
        const glyph = document.querySelector(`${selector} svg`)!.getBoundingClientRect()
        return {
          style: document.querySelector("nav[data-project-rail]")!.getAttribute("data-rail-style"),
          rightOfButton: panel.left > button.right,
          onScreen: panel.bottom <= innerHeight && panel.top >= 0,
          arrowOnGlyph: Math.abs(arrow.top + arrow.height / 2 - (glyph.top + glyph.height / 2)) < 0.5,
          apexGap: Math.round((arrow.left - button.right) * 10) / 10,
        }
      }, RAIL_RELOAD)
      assert.deepEqual(geometry, { style, rightOfButton: true, onScreen: true, arrowOnGlyph: true, apexGap: 4.5 }, `${style}: the panel hangs right of reload`)
      assert.deepEqual(errors, [], `${style}: no page errors`)
      await page.close()
    }
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

// THE GRID KEEPS THE RAIL MOUNTED, HIDDEN (routes.tsx RootLayout), so a foot that ignored the route stayed
// mounted behind it, and the reload button's failure card, portaled to <body>, came along: open it at the
// rail, click the house, and it floated over the grid (pullfrog on #102). The foot asks the route
// (lib/projectRail.ts routeShowsRail), so on the grid there is no foot and no card.
test("a failure card opened at the rail does not follow the operator onto the / grid, in either style", { skip: !boardUrl, timeout: 600_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  try {
    for (const style of STYLES) {
      await api.mutate("settingsSet", { ...settings, projectRail: true, projectRailStyle: style })
      const { page, errors } = await open(browser, 1440, 900, true)
      await page.goto(boardUrl!, { waitUntil: "networkidle2" })
      await page.waitForSelector(RAIL_RELOAD)
      await page.click(RAIL_RELOAD)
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
      assert.deepEqual(onGrid, { foot: false, card: false }, `${style}: the grid draws neither the rail's foot nor its failure card`)
      assert.deepEqual(errors, [], `${style}: no page errors`)
      await page.close()
    }
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

/**
 * Scan the rail's column with the hit test, at whatever the band is scrolled to: the rows that hit nothing,
 * the rows that hit different controls across the column's width, and whether each control owns its own
 * square. A square scrolled out of the band is out of that last question, since the band clips it.
 */
function scanColumn() {
  const nav = document.querySelector('nav[aria-label="Projects"]')!
  const column = nav.getBoundingClientRect()
  const scroller = nav.querySelector(".frizz-rail-scroll")!
  const band = scroller.getBoundingClientRect()
  const padding = parseFloat(getComputedStyle(scroller).paddingBottom)
  const targets = [...nav.querySelectorAll<HTMLElement>("a, button")]
  const squares = targets.filter((el) => el.closest(".frizz-rail-scroll"))
  const lastSquare = squares[squares.length - 1]!.getBoundingClientRect()
  const misses: string[] = []
  const narrow: string[] = []
  for (let y = 0; y < innerHeight; y++) {
    const hits = [column.left + 0.5, column.left + 8, column.left + column.width / 2, column.right - 9, column.right - 1.5]
      .map((x) => document.elementFromPoint(x, y)?.closest("a, button") ?? null)
    const center = hits[2]
    if (!center) {
      // A short list leaves empty space after the last control's reach.
      if (!(y >= lastSquare.bottom + padding && y < band.bottom)) misses.push(`y=${y}`)
    } else if (hits.some((hit) => hit !== center)) narrow.push(`y=${y}`)
  }
  // Each control still owns its own square: the hit at its center is itself.
  const owns = targets.every((el) => {
    const r = el.getBoundingClientRect()
    const y = r.top + r.height / 2
    if (squares.includes(el) && (y < band.top || y >= band.bottom)) return true
    return document.elementFromPoint(r.left + r.width / 2, y)?.closest("a, button") === el
  })
  return { targets: targets.length, misses, narrow, owns }
}

// NO DEAD SPACE IN THE RAIL'S COLUMN (lib/railControls.ts RAIL_HIT_*). A pointer anywhere from the window's
// top edge to its bottom edge, at any x in the column, is over a control: beside a square, in the gap
// between two, across a hairline, between reload and the gear. The one place allowed to hit nothing is the
// band's own empty space under its last square, which is no gap between targets. Asked of the hit test
// (elementFromPoint), the question the browser answers for a click.
//
// In either style: the squares' reaches are RAIL_HIT_*, and the labeled rows' SIDEBAR_HIT_* (2026-12-04).
test("every point in the rail's column between its controls hits one of them, in either style", { skip: !boardUrl, timeout: 600_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  try {
    for (const style of STYLES) {
      await api.mutate("settingsSet", { ...settings, projectRail: true, projectRailStyle: style })
      const { page, errors } = await open(browser, 1440, 900)
      await page.goto(boardUrl!, { waitUntil: "networkidle2" })
      await page.waitForSelector(`nav[data-rail-style="${style}"] ${RAIL_RELOAD}`)
      const scan = await page.evaluate(scanColumn)
      assert.ok(scan.targets >= 5, `${style}: the rail draws its head, projects, add, reload and the gear`)
      assert.deepEqual(scan.misses, [], `${style}: no dead rows between the rail's controls`)
      assert.deepEqual(scan.narrow, [], `${style}: each control spans the column's full width`)
      assert.equal(scan.owns, true, `${style}: each control is what its own center hits`)
      assert.deepEqual(errors, [], `${style}: no page errors`)
      await page.close()
    }
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

// THE STRIP UNDER THE HEAD'S HAIRLINE IS THE BAND'S, AND A CLICK THERE GOES TO WHAT IS DRAWN THERE. The band
// begins at the hairline and clips there, so a scrolled square slides right under the rule (lib/railControls.ts
// RAIL_HIT_SQUARE). At rest the first square's reach owns the 10px above it; scrolled, whichever square has
// passed under the strip does, and never the house, nothing, or a square scrolled out of sight. Until a review
// of #102 on 2026-11-30 a mask hid that strip while a square scrolled under it still took the click there,
// unseen, so this asks the hit test, at the top and scrolled.
//
// In either style. Labeled, the strip is 8px (the band's `pt-2`) and a row reaches 1px into each 2px gap
// (SIDEBAR_HIT_BAND); its band clipped 8px below the rule until 2026-12-04, where a scrolled row vanished.
const STRIP: Record<RailStyle, { first: number; halfGap: number }> = { icons: { first: 10, halfGap: 4 }, labeled: { first: 8, halfGap: 1 } }
test("a click just under the head's hairline goes to the row drawn there, however far the band is scrolled, in either style", { skip: !boardUrl, timeout: 600_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  try {
    for (const style of STYLES) {
      await api.mutate("settingsSet", { ...settings, projectRail: true, projectRailStyle: style })
      const { page, errors } = await open(browser, 1440, 900)
      await page.goto(boardUrl!, { waitUntil: "networkidle2" })
      await page.waitForSelector(`nav[data-rail-style="${style}"] ${RAIL_RELOAD}`)
      // The band has to scroll. A stack with few projects gets a shorter window instead of more projects,
      // stepped down until the band overflows: a band that does not overflow reports its own height as its
      // scrollHeight, so the room its squares leave cannot be read off it in one go.
      const overflow = () => page.evaluate(() => {
        const band = document.querySelector(".frizz-rail-scroll")!
        return band.scrollHeight - band.clientHeight
      })
      for (let height = 900; height >= 240 && (await overflow()) < 60; height -= 20) {
        await page.setViewport({ width: 1440, height })
      }
      await page.waitForFunction(() => {
        const band = document.querySelector(".frizz-rail-scroll")!
        return band.scrollHeight - band.clientHeight >= 60
      }, { timeout: 5_000 })
      const edges = await page.evaluate(() => {
        const nav = document.querySelector("[data-project-rail]")!
        const band = nav.querySelector(".frizz-rail-scroll")!
        const foot = nav.querySelector("[data-rail-foot]")!
        return {
          home: nav.querySelector("[data-rail-home]")!.getBoundingClientRect().height,
          controls: [...foot.querySelectorAll("button")].map((button) => button.getBoundingClientRect().height),
          gap: foot.querySelector("hr")!.getBoundingClientRect().top - band.getBoundingClientRect().bottom,
          mask: getComputedStyle(band).maskImage,
        }
      })
      assert.deepEqual(edges.controls, [edges.home, edges.home, edges.home], `${style}: all four controls share a height`)
      assert.equal(edges.gap, 0, `${style}: the band ends at the lower rule`)
      assert.equal(edges.mask, "none", `${style}: overflowing rows clip without fading`)
      // At the top; with the first row half under the strip; and with it all but gone. Every reading is
      // kept and compared at the end, so a failure shows all three.
      const strips: Record<number, string[]> = {}
      const scans: Record<number, ReturnType<typeof scanColumn>> = {}
      for (const scroll of [0, 30, 40]) {
        const seen = await page.evaluate((scroll, { first, halfGap }) => {
          const nav = document.querySelector('nav[aria-label="Projects"]')!
          const band = nav.querySelector<HTMLElement>(".frizz-rail-scroll")!
          band.scrollTop = scroll
          const head = nav.querySelector("[data-rail-home]")!
          const hairline = nav.querySelector("hr")!.getBoundingClientRect()
          const column = nav.getBoundingClientRect()
          const strip: string[] = []
          // Each row is asked at its half pixel, where a mouse lands on a 2x screen.
          const bandBox = band.getBoundingClientRect()
          for (let y = hairline.bottom; y < hairline.bottom + first; y++) {
            const wrong = new Set<string>()
            for (const x of [column.left + 0.5, column.left + column.width / 2, column.right - 1.5]) {
              const hit = document.elementFromPoint(x, y + 0.5)?.closest("a, button") ?? null
              if (hit === head) { wrong.add("the house"); continue }
              if (!hit?.closest(".frizz-rail-scroll")) { wrong.add(hit?.getAttribute("aria-label") ?? "nothing"); continue }
              // The row hit is the one drawn at y, or the one whose half-gap or, at the top of the list,
              // whose reach to the hairline covers it.
              const r = hit.getBoundingClientRect()
              const reach = hit === band.firstElementChild ? first : halfGap
              const drawn = r.bottom > bandBox.top && r.top - reach <= y + 0.5 && y + 0.5 < r.bottom + halfGap
              // ONE EXCEPTION, here under the head's rule only: the point lies in the reach of a row scrolled
              // wholly out of the band, so it owns no pixel anyone can see, and the first row drawn inside the
              // band takes the click. What this test protects is that no click here lands on nothing or on a
              // hidden row, and that holds. Seen on the labeled band at 40px of scroll (2026-12-04): its rows'
              // 1px reach into a 2px gap put (x, 53.5) in the reach of "All projects", drawn 21..53 against a
              // band clipping at 53, and Chrome gave the point to the row drawn at 55.
              const owner = [...band.children].find((row) => {
                const b = row.getBoundingClientRect()
                return b.top - (row === band.firstElementChild ? first : halfGap) <= y + 0.5 && y + 0.5 < b.bottom + halfGap
              })
              const ownerHidden = owner !== undefined && owner !== hit && owner.getBoundingClientRect().bottom <= bandBox.top
              const firstDrawn = [...band.children].find((row) => row.getBoundingClientRect().bottom > bandBox.top)
              if (!drawn && !(ownerHidden && hit === firstDrawn)) wrong.add(`a row drawn at ${r.top}..${r.bottom}`)
            }
            if (wrong.size > 0) strip.push(`y=${y}: ${[...wrong].join(", ")}`)
          }
          const top = band.querySelector("a")!.getBoundingClientRect()
          return { scrollTop: band.scrollTop, strip, clip: bandBox.top - hairline.bottom, firstTop: top.top + band.scrollTop - hairline.bottom }
        }, scroll, STRIP[style])
        const where = `${style}, scrolled to ${scroll}`
        assert.equal(seen.scrollTop, scroll, `${where}: the band scrolls there`)
        // The band clips at the rule, and the list starts where it always has under it at rest.
        assert.equal(seen.clip, 0, `${where}: the band clips at the hairline`)
        assert.equal(seen.firstTop, STRIP[style].first, `${where}: the first row sits ${STRIP[style].first}px under the hairline`)
        strips[scroll] = seen.strip
        scans[scroll] = await page.evaluate(scanColumn)
      }
      assert.deepEqual(strips, { 0: [], 30: [], 40: [] }, `${style}: at every scroll, the strip under the hairline goes to the row drawn there`)
      const end = await page.evaluate(() => {
        const band = document.querySelector(".frizz-rail-scroll")!
        band.scrollTop = band.scrollHeight
        const box = band.getBoundingClientRect()
        const last = [...band.querySelectorAll("a, button")].at(-1)!
        return {
          inset: box.bottom - last.getBoundingClientRect().bottom,
          hitsLast: document.elementFromPoint(box.left + box.width / 2, box.bottom - 0.5)?.closest("a, button") === last,
        }
      })
      assert.deepEqual(end, { inset: STRIP[style].first, hitsLast: true }, `${style}: the last row mirrors the first up to the rule`)
      scans[await overflow()] = await page.evaluate(scanColumn)
      for (const [scroll, scan] of Object.entries(scans)) {
        assert.deepEqual(scan.misses, [], `${style}, scrolled to ${scroll}: no dead rows between the rail's controls`)
        assert.deepEqual(scan.narrow, [], `${style}, scrolled to ${scroll}: each control spans the column's full width`)
        assert.equal(scan.owns, true, `${style}, scrolled to ${scroll}: each control is what its own center hits`)
      }
      assert.deepEqual(errors, [], `${style}: no page errors`)
      await page.close()
    }
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

// ONE CONTROL IN TWO PLACES: crossing 800px swaps the rail's copy of the update control for the row's, and
// the click and its failure belong to neither copy (RestartFrizzButton.tsx updateSession), so a failure card
// on screen moves with the control instead of vanishing with the copy that raised it. A labeled rail also
// crosses 1360px, where its row turns into a square (lib/projectRail.ts useProjectRailLabeled), and the card
// follows that too.
test("a failure card moves with the update control across 800px, and a labeled rail's across 1360px, both ways", { skip: !boardUrl, timeout: 600_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  // Where the control stands at a width: the row's under 800px, else the rail's, as a square or a labeled row.
  const placementAt = (style: RailStyle, width: number) => width < 800 ? "row" : drawsLabeled(style, width) ? "sidebar" : "rail"
  const widths: Record<RailStyle, number[]> = { icons: [1000, 760, 1000], labeled: [1440, 1000, 760, 1000, 1440] }
  try {
    for (const style of STYLES) {
      await api.mutate("settingsSet", { ...settings, projectRail: true, projectRailStyle: style })
      const [first, ...rest] = widths[style]
      const { page, errors } = await open(browser, first!, 800, true)
      const card = () => page.evaluate(() => {
        const r = [...document.querySelectorAll('[role="alert"]')].find((el) => el.textContent?.startsWith("Update failed"))?.getBoundingClientRect()
        return r ? { left: r.left, top: r.top } : null
      })
      const button = (placement: string) => page.evaluate((selector) => {
        const r = document.querySelector(selector)?.getBoundingClientRect()
        return r && r.width > 0 ? { right: r.right, bottom: r.bottom } : null
      }, `[data-restart-frizz="${placement}"] button`)
      await page.goto(boardUrl!, { waitUntil: "networkidle2" })
      const opened = placementAt(style, first!)
      await page.waitForSelector(`[data-restart-frizz="${opened}"] button`)
      await page.click(`[data-restart-frizz="${opened}"] button`)
      await page.mouse.move(700, 300)
      await page.waitForFunction(() => [...document.querySelectorAll('[role="alert"]')].some((el) => el.textContent?.startsWith("Update failed")), { timeout: 5_000 })
      const atFirst = await card()
      assert.ok(atFirst && atFirst.left > (await button(opened))!.right, `${style} at ${first}px: the card opens to the right of the rail's reload`)

      for (const width of rest) {
        const placement = placementAt(style, width)
        const where = `${style} at ${width}px`
        await page.setViewport({ width, height: 800 })
        await page.waitForSelector(`[data-restart-frizz="${placement}"] button`)
        await page.waitForFunction((placement) => [...document.querySelectorAll("[data-restart-frizz]")].every((el) => el.getAttribute("data-restart-frizz") === placement), {}, placement)
        const at = await card()
        assert.ok(at, `${where}: the card is still up once the ${placement} holds the control`)
        if (placement === "row") assert.ok(at.top > (await button("row"))!.bottom, `${where}: it hangs below the row's reload`)
        else assert.ok(at.left > (await button(placement))!.right, `${where}: it opens to the right of the rail's reload`)
      }
      assert.deepEqual(errors, [], `${style}: no page errors`)
      await page.close()
    }
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

// FULL SCREEN'S SIDEBAR PEEKS FROM THE RAIL'S EDGE WHILE THE RAIL STANDS (ThreadPane.tsx). The strip that
// brings the sidebar back sat at the window's left edge, under the rail, so once the rail was on by default
// the peek could not be reached at all (2026-11-30). It stands at the rail's right side now, through the
// `--rail-inset` the rail's inset sets (ProjectRail.tsx), and a pointer leaving the rail for the page crosses
// it without opening anything. With the rail off it is back at the window's edge. The rail's show/hide knob
// stands on the same line at mid-height (ProjectRail.tsx ProjectRailEdgeToggle) and takes its 56px of it, so
// the strip is asked three quarters of the way down, under the rail's rows (a square's tooltip lies over
// the strip beside it) and over its foot.
test("full screen's sidebar peeks from the rail's right edge in either style, not for a pointer leaving the rail, and from the window's edge without one", { skip: !boardUrl, timeout: 600_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${boardUrl}/`)
  await api.waitForHealth()
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const board = (await api.query("board")) as { threads: { id: string; archived?: boolean }[] }
  const thread = board.threads.find((t) => !t.archived)?.id
  assert.ok(thread, "the board has a thread to open")
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  const peeked = (page: Page) => page.evaluate(() => document.querySelector("[data-pane-sidebar-peek]") !== null)
  const strip = (page: Page) => page.evaluate(() => {
    const r = document.querySelector("[data-pane-edge]")!.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, innerHeight * 0.75)
    const knob = document.elementFromPoint(r.left + r.width / 2, innerHeight / 2)?.closest("[data-project-rail-toggle]") ?? null
    return { left: r.left, hit: hit?.matches("[data-pane-edge]") ?? false, knob: knob !== null }
  })
  try {
    // The strip stands at the rail's width, which is the page's inset (ProjectRail.tsx railInsetClass): 57px
    // for the squares, 224px for a labeled rail at 1440px, and the window's edge with no rail.
    for (const [style, edge] of [["icons", 57], ["labeled", 224], [null, 0]] as const) {
      const rail = style !== null
      await api.mutate("settingsSet", rail ? { ...settings, projectRail: true, projectRailStyle: style } : { ...settings, projectRail: false })
      const { page, errors } = await open(browser, 1440, 900)
      await page.goto(`${boardUrl}/thread/${thread}`, { waitUntil: "networkidle2" })
      await page.waitForSelector('[data-pane-layout="folded"] [data-pane-edge]', { timeout: 20_000 })
      const where = rail ? `with the ${style} rail` : "without the rail"
      assert.deepEqual(await strip(page), { left: edge, hit: true, knob: true }, `${where}: the strip stands at ${edge}px, the rail's knob over its middle and nothing over the rest`)

      // From the page toward the edge: the sidebar peeks, beside the rail rather than under it.
      await page.mouse.move(700, 675)
      await page.mouse.move(edge + 4, 675)
      await page.waitForSelector("[data-pane-sidebar-peek]", { timeout: 5_000 })
      await page.waitForFunction((left) => Math.abs(document.querySelector("[data-pane-sidebar-peek]")!.getBoundingClientRect().left - left) < 0.5, { timeout: 5_000 }, edge)
      // Away across the panel, as a hand moves: the panel opened under a still pointer, so a single jump
      // past it would never have entered it, and would leave nothing to close it.
      await page.mouse.move(1300, 675, { steps: 12 })
      await page.waitForFunction(() => document.querySelector("[data-pane-sidebar-peek]") === null, { timeout: 5_000 })

      if (rail) {
        // Out of the rail and onto the strip: a pointer on its way to the page, so nothing opens.
        await page.mouse.move(28, 675)
        await page.mouse.move(edge + 4, 675)
        await new Promise((resolve) => setTimeout(resolve, 400))
        assert.equal(await peeked(page), false, "a pointer leaving the rail does not peek the sidebar")
      }
      assert.deepEqual(errors, [], `${where}: no page errors`)
      await page.close()
    }
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})

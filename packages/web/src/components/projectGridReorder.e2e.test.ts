import assert from "node:assert/strict"
import test from "node:test"

// THE HOME GRID REORDERS BY DRAG (ProjectGrid.tsx useTileReorder), the rail's drag on a grid: a tile held and
// moved slides the tiles it passes aside, wrapping between rows, the drop is the grid's new order at once,
// the server keeps it across a reload, and the click the browser fires on release does not open a project.
// Alt+← on a focused tile moves it one place. And the RAIL's drop lands in one frame: its passed squares
// kept their transition at the drop until 2026-11-12, so each jumped a slot past its new place and slid back.
//
// Only a real browser shows any of it: pointer capture, the release click, and cells measured where the
// grid actually laid them out. Real server, four projects or more, nothing dispatched:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<repo a> --also-project=<repo b> --also-project=<repo c> --also-project=<repo d>
//   FRIZZ_GRID_REORDER_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
// The order and the rail setting are put back as they were found.
const baseUrl = process.env.FRIZZ_GRID_REORDER_E2E_URL

type Project = { id: string; slug: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test("a project tile dragged across rows stays there, across a reload, without opening a project", { skip: !baseUrl, timeout: 180_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const list = async () => ((await api.query("projectsList")) as Project[]).map((p) => p.slug)
  const original = (await api.query("projectsList")) as Project[]
  assert.ok(original.length >= 4, "the stack has four projects or more, so the grid wraps at 720px")
  const waitForServerOrder = async (want: string[]) => {
    let got: string[] = []
    for (let i = 0; i < 40; i++) {
      got = await list()
      if (got.join() === want.join()) return
      await sleep(100)
    }
    assert.deepEqual(got, want, "the server holds the grid's new order")
  }

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    // 720px: five tracks, so "Add a project", "All projects" and three projects fill the first row and the
    // rest wrap. (701px and under is the phone's list.)
    await page.setViewport({ width: 720, height: 900, deviceScaleFactor: 2 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    // The grid's own address: with the rail on, a bare `/` opens the last board (routes.tsx GridRoute).
    await page.goto(`${baseUrl}/?home=projects`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-home-tile-reorderable]", { timeout: 20_000 })
    const order = () => page.$$eval("[data-home-tile]", (tiles) => tiles.map((t) => t.getAttribute("data-home-tile") ?? ""))
    const movableOrder = () => page.$$eval("[data-home-tile-reorderable]", (tiles) => tiles.map((t) => t.getAttribute("data-home-tile") ?? ""))
    const squares = () =>
      page.$$eval("[data-home-tile-reorderable] [data-home-tile-square]", (els) =>
        els.map((el) => {
          const box = el.getBoundingClientRect()
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        }),
      )
    const before = await order()
    assert.deepEqual(before, original.map((p) => p.slug), "the grid draws the server's order")
    assert.equal(before[0], "home", "built-in Home is pinned first")
    const beforeMovable = await movableOrder()
    const pinnedPrefix = before.slice(0, before.length - beforeMovable.length)

    // THE DRAG: the first reorderable project onto the last one's cell, on another row.
    const cells = await squares()
    const from = cells[0]!
    const to = cells[cells.length - 1]!
    assert.ok(to.y > from.y + 50, "the last tile is on a later row")
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    for (let i = 1; i <= 16; i++) {
      await page.mouse.move(from.x + ((to.x - from.x) * i) / 16, from.y + ((to.y - from.y) * i) / 16)
      await sleep(20)
    }
    await sleep(250)
    const mid = await page.$$eval("[data-home-tile-reorderable]", (tiles) =>
      tiles.map((t) => ({ held: (t as HTMLElement).dataset.homeTileHeld === "true", transform: (t as HTMLElement).style.transform })),
    )
    assert.ok(mid[0]!.held, "the dragged tile is held")
    assert.ok(mid.slice(1).every((t) => t.transform !== ""), "every tile it passed slid aside")
    // The one that wraps: the first tile of the last row moves UP to the end of the row above.
    assert.ok(
      mid.slice(1).some((t) => /translate\(\d+px, -\d+px\)/.test(t.transform)),
      `a passed tile at a row's start wraps to the row above (got ${JSON.stringify(mid.slice(1))})`,
    )
    assert.equal(await page.$('[role="tooltip"]'), null, "no tooltip rides along with the held tile")
    await page.mouse.up()
    const droppedMovable = [...beforeMovable.slice(1), beforeMovable[0]!]
    const dropped = [...pinnedPrefix, ...droppedMovable]
    await page.waitForFunction((want) => [...document.querySelectorAll("[data-home-tile]")].map((t) => t.getAttribute("data-home-tile")).join() === want, { timeout: 5_000 }, dropped.join())
    await sleep(300)
    assert.equal(new URL(page.url()).pathname, "/", "the release did not open a project")
    assert.deepEqual(
      await page.$$eval("[data-home-tile]", (tiles) => tiles.map((t) => (t as HTMLElement).style.transform).filter(Boolean)),
      [],
      "no tile is left offset after the drop",
    )
    await waitForServerOrder(dropped)

    // A press that wanders and comes back changes nothing and opens nothing.
    const back = (await squares())[1]!
    await page.mouse.move(back.x, back.y)
    await page.mouse.down()
    await page.mouse.move(back.x + 30, back.y + 10, { steps: 5 })
    await page.mouse.move(back.x, back.y, { steps: 5 })
    await page.mouse.up()
    await sleep(600)
    assert.deepEqual(await order(), dropped, "a drag dropped where it began changes nothing")
    assert.equal(new URL(page.url()).pathname, "/", "…and opens nothing")

    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector("[data-home-tile-reorderable]")
    assert.deepEqual(await order(), dropped, "the order survives a reload")

    // THE KEYBOARD: Alt+← on the last tile's name moves it one place earlier, and focus goes with it.
    const last = droppedMovable.at(-1)!
    await page.focus(`[data-home-tile="${last}"] [data-home-tile-name]`)
    await page.keyboard.down("Alt")
    await page.keyboard.press("ArrowLeft")
    await page.keyboard.up("Alt")
    const keyedMovable = [...droppedMovable.slice(0, -2), droppedMovable.at(-1)!, droppedMovable.at(-2)!]
    const keyed = [...pinnedPrefix, ...keyedMovable]
    await page.waitForFunction((want) => [...document.querySelectorAll("[data-home-tile]")].map((t) => t.getAttribute("data-home-tile")).join() === want, { timeout: 5_000 }, keyed.join())
    await sleep(100)
    assert.equal(
      await page.evaluate(() => document.activeElement?.closest("[data-home-tile]")?.getAttribute("data-home-tile")),
      last,
      "focus followed the moved tile",
    )
    await waitForServerOrder(keyed)

    // A plain click still opens the project.
    const first = (await squares())[0]!
    await page.mouse.click(first.x, first.y)
    await page.waitForFunction((want) => location.pathname === want, { timeout: 10_000 }, `/project/${keyedMovable[0]}`)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    await api.mutate("projectsReorder", { ids: original.map((p) => p.id) })
  }
})

// In either rail style (Settings.projectRailStyle, 2026-12-04): 40px squares 48px apart, or labeled 32px rows
// 34px apart (lib/railControls.ts SIDEBAR_STEP_PX), which the drag steps by. Held over the third slot, the first
// project lands third.
test("a rail drop lands in one frame, in the slot it was held over: the squares it passed do not slide back in from a slot away", { skip: !baseUrl, timeout: 240_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const original = (await api.query("projectsList")) as Project[]
  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    for (const style of ["icons", "labeled"] as const) {
      await api.mutate("projectsReorder", { ids: original.map((p) => p.id) })
      await api.mutate("settingsSet", { ...settings, projectRail: true, projectRailStyle: style })
      const page = await browser.newPage()
      // A labeled rail shows its names from the window's `wide` band, 1360px (lib/projectRail.ts
      // useProjectRailLabeled); narrower it draws as squares.
      await page.setViewport({ width: 1440, height: 800 })
      await page.goto(`${baseUrl}/project/${original[0]!.slug}`, { waitUntil: "networkidle2" })
      const rail = `nav[aria-label="Projects"][data-rail-style="${style}"] .frizz-rail-scroll a[data-rail-reorderable]`
      await page.waitForSelector(rail, { timeout: 20_000 })
      await sleep(500)
      const squares = await page.$$eval(rail, (links) => links.map((a) => { const box = a.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, top: Math.round(box.top), href: a.getAttribute("href") } }))
      assert.ok(squares.length >= 3, `${style}: three projects to drag between`)
      const slotTops = squares.map((s) => s.top)
      await page.mouse.move(squares[0]!.x, squares[0]!.y)
      await page.mouse.down()
      for (let i = 1; i <= 12; i++) {
        await page.mouse.move(squares[0]!.x, squares[0]!.y + ((squares[2]!.y - squares[0]!.y) * i) / 12)
        await sleep(20)
      }
      await sleep(300)
      // Every square's painted top, on every frame from just before the release until well after it.
      await page.evaluate((selector) => {
        const frames: number[][] = []
        ;(window as unknown as { __railFrames: number[][] }).__railFrames = frames
        const t0 = performance.now()
        const sample = () => {
          frames.push([...document.querySelectorAll(selector)].map((a) => Math.round(a.getBoundingClientRect().top)))
          if (performance.now() - t0 < 500) requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      }, rail)
      await sleep(50)
      await page.mouse.up()
      await sleep(600)
      const frames = await page.evaluate(() => (window as unknown as { __railFrames: number[][] }).__railFrames)
      const strays = frames.flat().filter((top) => !slotTops.includes(top))
      assert.deepEqual(strays, [], `${style}: no square is ever painted between slots across the drop`)
      const after = await page.$$eval(rail, (links) => links.map((a) => a.getAttribute("href")))
      const [held, ...rest] = squares.map((s) => s.href)
      assert.deepEqual(after.slice(0, 3), [rest[0], rest[1], held], `${style}: the held project lands in the third slot`)
      await page.close()
    }
  } finally {
    await browser.close()
    await api.mutate("projectsReorder", { ids: original.map((p) => p.id) })
    await api.mutate("settingsSet", settings)
  }
})

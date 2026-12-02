import assert from "node:assert/strict"
import test from "node:test"

// ALL PROJECTS' COLLAPSIBLE PINNED BAND (ConsoleSidebar.tsx, lib/consoleBoard.ts PINS). There is ONE pin
// per thread (`pinnedAt`), shared across every project board and All projects: a thread pinned on its
// project board shows in All projects' Pinned band in BOTH "By project" and "By status", and pinning or
// unpinning from All projects writes that same pin. The band is collapsible in All projects (remembered
// across reloads). The queue the one-thread pane steps through (ThreadPane.tsx usePaneQueue,
// lib/consoleBoard consoleCardOrder) takes the band's order in both groupings: pinned asks come first, so
// `j` walks the sidebar top to bottom. The band spans projects, so a drop is written by the browser
// (`placePinnedThreads`) — one write when the moved row has room between its new neighbours, and one call
// per project touched when it has not — and the band never shows an in-between order while writes land.
//
// Real server, two projects, the scripted worker (nothing signs in):
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<throwaway repo> --also-project=<another> \
//     --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_CONSOLE_PINS_E2E_URL=http://127.0.0.1:<port> FRIZZ_CONSOLE_PINS_E2E_PROJECTS=<launcher id>,<tenant id> \
//     nub run test <this file>
// The ids are the stack's json line's `launcher.id` and `tenants[0].id`. The test dispatches six threads,
// one of them holding a tool call for 15 minutes; kill the stack's workers with the stack.
const baseUrl = process.env.FRIZZ_CONSOLE_PINS_E2E_URL
const projectIds = (process.env.FRIZZ_CONSOLE_PINS_E2E_PROJECTS ?? "").split(",").filter(Boolean)

type BoardThread = { id: string; sessionId?: string; runtime: string; pinnedAt?: string }
type Board = { projectSlug: string; threads: BoardThread[] }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test("All projects pins, orders, collapses and drags one unified pin across both groupings", { skip: !baseUrl || projectIds.length !== 2, timeout: 480_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const [alpha, beta] = projectIds.map((id) => createRpcClient(`${baseUrl}/`, id))
  await alpha!.waitForHealth()
  const board = (api: typeof alpha) => api!.query("board") as Promise<Board>
  const dispatch = async (api: typeof alpha, title: string, script: string) =>
    ((await api!.mutate("dispatch", { prompt: `[script ${script}] ${title}`, title, backend: "claude", model: "haiku", effort: "low" })) as { slug: string }).slug
  const A1 = await dispatch(alpha, "Console pins alpha one", "ending=needs paras=1")
  const A2 = await dispatch(alpha, "Console pins alpha two", "ending=question paras=1")
  const A3 = await dispatch(alpha, "Console pins alpha three, running", "ending=needs paras=1 tools=1 toolms=900000")
  const B1 = await dispatch(beta, "Console pins beta one", "ending=question paras=1")
  const B2 = await dispatch(beta, "Console pins beta two", "ending=question paras=1")
  const B3 = await dispatch(beta, "Console pins beta three, pinned on its board", "ending=question paras=1")
  let slugs = { alpha: "", beta: "" }
  for (let i = 0; i < 200; i++) {
    const [a, b] = [await board(alpha), await board(beta)]
    const rt = (bd: Board, s: string) => bd.threads.find((t) => t.id === s)?.runtime
    if ([A1, A2].every((s) => rt(a, s) === "turn-idle") && rt(a, A3) === "running" && [B1, B2, B3].every((s) => rt(b, s) === "turn-idle")) {
      slugs = { alpha: a.projectSlug, beta: b.projectSlug }
      break
    }
    await sleep(250)
  }
  assert.ok(slugs.alpha && slugs.beta, "the scripted threads settled")
  const session = async (api: typeof alpha, slug: string) => (await board(api)).threads.find((t) => t.id === slug)?.sessionId ?? ""
  // Clear any pre-existing pins so this run starts clean.
  for (const api of [alpha, beta]) {
    for (const t of (await board(api)).threads) {
      if (typeof t.pinnedAt === "string") await api!.mutate("setThreadPinned", { slug: t.id, sessionId: t.sessionId ?? "", pinned: false })
    }
  }
  // B3 is pinned on its project board, so All projects must lift it into Pinned in both groupings.
  await beta!.mutate("setThreadPinned", { slug: B3, sessionId: await session(beta, B3), pinned: true })
  const [kA1, kA2, kA3] = [A1, A2, A3].map((s) => `${slugs.alpha}~${s}`)
  const [kB1, kB2, kB3] = [B1, B2, B3].map((s) => `${slugs.beta}~${s}`)
  // The servers' unified shelf, as All projects sorts it: by instant, then key.
  const serverShelf = async () => {
    const all = [
      ...(await board(alpha)).threads.map((t) => ({ ...t, id: `${slugs.alpha}~${t.id}` })),
      ...(await board(beta)).threads.map((t) => ({ ...t, id: `${slugs.beta}~${t.id}` })),
    ]
    return all
      .filter((t) => typeof t.pinnedAt === "string")
      .sort((x, y) => x.pinnedAt!.localeCompare(y.pinnedAt!) || x.id.localeCompare(y.id))
  }
  const waitForServer = async (want: string[], label: string) => {
    let got: string[] = []
    for (let i = 0; i < 50; i++) {
      got = (await serverShelf()).map((t) => t.id)
      if (got.join() === want.join()) return
      await sleep(100)
    }
    assert.deepEqual(got, want, label)
  }

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 2 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
    const reorderCalls: string[] = []
    page.on("request", (r) => { if (/\/rpc\/placePinnedThreads\b/.test(r.url())) reorderCalls.push(new URL(r.url()).pathname.split("/")[2]!) })
    const rail = "[data-console-sidebar] [data-sidebar-rail]"
    const openRunning = async () => {
      await page.waitForSelector(`${rail} [data-band-header="running"]`, { timeout: 20_000 })
      const folded = await page.$(`${rail} [data-band-header="running"][aria-expanded="false"]`)
      if (folded) await folded.click()
    }
    const consoleUrl = `${baseUrl}/console`
    await page.goto(consoleUrl, { waitUntil: "networkidle2" })
    await page.evaluate(() => {
      localStorage.setItem("frizz:console-group", "project")
      localStorage.removeItem("frizz.sidebarBands.v1:@console")
    })
    await page.goto(consoleUrl, { waitUntil: "networkidle2" })
    await page.waitForSelector(`[data-sidebar-item="${kA3}"]`, { timeout: 20_000 })
    await page.waitForSelector(`[data-sidebar-item="${kB3}"]`, { timeout: 20_000 })

    const pinnedIds = () => page.$$eval(`${rail} [data-console-pinned] [data-pinned-row]`, (rows) => rows.map((r) => r.getAttribute("data-pinned-row")))
    const outsidePinned = () =>
      page.$$eval(`${rail} [data-sidebar-item]`, (rows) => rows.filter((r) => !r.closest("[data-console-pinned]")).map((r) => r.getAttribute("data-sidebar-item")))
    const paneSlug = () => page.evaluate(() => document.querySelector("[data-pane-thread] [data-thread-surface]")?.getAttribute("data-thread-surface") ?? null)
    const queueIds = async () => {
      await page.goto(consoleUrl, { waitUntil: "networkidle2" })
      await page.waitForSelector("[data-pane-empty]", { timeout: 20_000 })
      await page.waitForSelector(`[data-sidebar-item="${kB3}"]`, { timeout: 20_000 })
      const waiting = await page.$eval("[data-pane-empty]", (el) => Number(/(\d+) threads? (?:is|are) waiting/.exec(el.textContent ?? "")?.[1] ?? 0))
      const steps: string[] = []
      for (let i = 0; i < waiting; i++) {
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await page.keyboard.press("j")
        let now: string | null = null
        for (let w = 0; w < 100; w++) {
          now = await paneSlug()
          if (now !== null && now !== steps.at(-1)) break
          await sleep(100)
        }
        if (now === null || now === steps.at(-1)) break
        steps.push(now)
      }
      await page.goto(consoleUrl, { waitUntil: "networkidle2" })
      await page.waitForSelector(`[data-sidebar-item="${kB3}"]`, { timeout: 20_000 })
      if (await page.$(`${rail} [data-band-header="running"]`)) await openRunning()
      return steps
    }
    const offersUnpin = async (id: string) => {
      await page.hover(`[data-sidebar-item="${id}"]`)
      const label = await page.$eval(`[data-sidebar-item="${id}"] [data-sidebar-pin]`, (el) => el.getAttribute("aria-label") ?? "")
      await page.mouse.move(5, 5)
      return label.startsWith("Unpin")
    }
    const hasAge = (id: string) => page.$eval(`[data-sidebar-item="${id}"]`, (el) => el.querySelector("[data-rail-rested-age]") !== null)
    const pickGroup = async (group: "status" | "project") => {
      await page.click(`${rail} [data-rail-view-chip="group"]`)
      await page.waitForSelector(`[data-rail-view-option="${group}"]`)
      await page.click(`[data-rail-view-option="${group}"]`)
    }
    const pinVerb = async (id: string) => {
      await page.hover(`[data-sidebar-item="${id}"]`)
      await page.click(`[data-sidebar-item="${id}"] [data-sidebar-pin]`)
      await page.mouse.move(5, 5)
    }
    const waitPinned = async (want: string[], label: string) => {
      let got: (string | null)[] = []
      for (let i = 0; i < 60; i++) {
        got = await pinnedIds()
        if (got.join() === want.join()) return
        await sleep(100)
      }
      assert.deepEqual(got, want, label)
    }
    const waitQueue = async (lead: string[], label: string) => {
      let got: string[] = []
      for (let i = 0; i < 8; i++) {
        got = await queueIds()
        if (got.slice(0, lead.length).join() === lead.join()) return got
        await sleep(500)
      }
      assert.deepEqual(got.slice(0, lead.length), lead, label)
      return got
    }
    const box = (id: string) =>
      page.$eval(`[data-pinned-row="${id}"]`, (el) => {
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width / 2, top: r.top, height: r.height }
      })
    const showBand = () => page.$eval(rail, (el) => { el.scrollTop = 0 })
    const drag = async (id: string, toY: number) => {
      const from = await box(id)
      const startY = from.top + from.height / 2
      await page.mouse.move(from.x, startY)
      await page.mouse.down()
      const step = toY < startY ? -6 : 6
      for (let y = startY; step < 0 ? y > toY : y < toY; y += step) await page.mouse.move(from.x, y)
      await page.mouse.move(from.x, toY)
      await sleep(250)
      await page.mouse.up()
    }

    // 1. BY PROJECT (default) lifts board-pinned B3 into the collapsible Pinned band at the top.
    await waitPinned([kB3], "B3, pinned on beta's board, shows in By project's Pinned band")
    assert.ok(!(await outsidePinned()).includes(kB3), "B3 left beta's project block")
    assert.equal(await offersUnpin(kB3), true)
    assert.equal(await hasAge(kB3), true)

    // 2. COLLAPSE AND EXPAND the Pinned band — remembered across a reload, and shared across groupings.
    await page.click(`${rail} [data-console-pinned] [data-band-header="pinned"]`)
    assert.equal(await page.$eval(`${rail} [data-console-pinned] [data-band-header="pinned"]`, (el) => el.getAttribute("aria-expanded")), "false")
    assert.deepEqual(await pinnedIds(), [], "collapsed band hides its rows")
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector(`${rail} [data-console-pinned] [data-band-header="pinned"][aria-expanded="false"]`, { timeout: 20_000 })
    assert.deepEqual(await pinnedIds(), [], "collapsed state survived reload")
    await page.click(`${rail} [data-console-pinned] [data-band-header="pinned"]`)
    await waitPinned([kB3], "expanded again")

    // 3. PIN from By project: A2 and running A3 join B3 in the Pinned band; queue leads with B3, A2.
    await pinVerb(kA2)
    await waitPinned([kB3, kA2], "A2 lands below B3")
    await pinVerb(kA3)
    await waitPinned([kB3, kA2, kA3], "running A3 is pinned too")
    const outside = await outsidePinned()
    for (const id of [kB3, kA2, kA3]) assert.ok(!outside.includes(id), `${id} left its project block`)
    for (const id of [kA1, kB1, kB2]) assert.ok(outside.includes(id), `${id} stays in its project block`)
    await waitQueue([kB3, kA2], "By project, pinned asks lead the pane's queue in pin order")
    assert.equal(typeof (await board(alpha)).threads.find((t) => t.id === A2)!.pinnedAt, "string", "pinning in All projects writes the unified pin")

    // 4. SWITCH TO BY STATUS: the EXACT SAME Pinned band stands at the top.
    await pickGroup("status")
    await waitPinned([kB3, kA2, kA3], "By status shows the same unified Pinned band")
    await waitQueue([kB3, kA2], "By status, pinned asks lead the pane's queue in pin order")

    // 5. DRAG A3 to the top, past rows of both projects: one write, to alpha alone.
    reorderCalls.length = 0
    await showBand()
    await drag(kA3, (await box(kB3)).top + 4)
    assert.deepEqual(await pinnedIds(), [kA3, kB3, kA2], "the drop is the band's order at once")
    await waitForServer([kA3, kB3, kA2], "the servers hold it")
    assert.deepEqual(reorderCalls, [slugs.alpha], "one call, to the moved row's project")

    // 6. A TIE leaves no room, so the shelf is dealt again across BOTH projects with zero flicker.
    await beta!.mutate("setThreadPinned", { slug: B2, sessionId: await session(beta, B2), pinned: true })
    await alpha!.mutate("placePinnedThreads", { pins: [{ slug: A3, at: "2026-10-01T00:00:00.000Z" }, { slug: A2, at: "2026-10-01T01:00:00.000Z" }] })
    await beta!.mutate("placePinnedThreads", { pins: [{ slug: B3, at: "2026-10-01T00:00:00.000Z" }, { slug: B2, at: "2026-10-01T02:00:00.000Z" }] })
    await waitPinned([kA3, kB3, kA2, kB2], "A3 and B3 tied, broken on the key")
    await page.evaluate(() => {
      const w = window as unknown as { __orders: string[] }
      w.__orders = []
      const band = document.querySelector("[data-console-pinned] [data-pinned-band]")!
      new MutationObserver(() => w.__orders.push([...band.querySelectorAll(":scope > [data-pinned-row]")].map((r) => r.getAttribute("data-pinned-row")).join())).observe(band, { childList: true })
    })
    reorderCalls.length = 0
    await showBand()
    await drag(kB2, (await box(kB3)).top + 4)
    const want = [kA3, kB2, kB3, kA2]
    assert.deepEqual(await pinnedIds(), want, "the drop is the band's order at once")
    await waitForServer(want, "both projects hold it")
    await sleep(800)
    assert.deepEqual(await pinnedIds(), want, "…and the band still reads it once both boards carry it back")
    assert.deepEqual([...reorderCalls].sort(), [slugs.alpha, slugs.beta].sort(), "one call per project the deal touched")
    const instants = (await serverShelf()).map((t) => t.pinnedAt!)
    assert.ok(instants.every((v, i) => i === 0 || v > instants[i - 1]!), `no tie is left: ${instants.join(" ")}`)
    const seen = await page.evaluate(() => (window as unknown as { __orders: string[] }).__orders)
    assert.ok(seen.length > 0, "the observer saw the drop")
    for (const order of seen) assert.ok([[kA3, kB3, kA2, kB2].join(), want.join()].includes(order), `an in-between order flashed: ${order}`)

    // 7. A RELOAD reads the servers' order, and the pane's queue follows it (A3 is running: not queued).
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector(`${rail} [data-console-pinned] [data-pinned-row="${kB3}"]`, { timeout: 20_000 })
    assert.deepEqual(await pinnedIds(), want, "the order survived a reload")
    await waitQueue([kB2, kB3, kA2], "the pane's queue follows the shelf")

    // 8. UNPIN B3 from All projects: it leaves Pinned on All projects AND on beta's own board.
    await pinVerb(kB3)
    await waitPinned([kA3, kB2, kA2], "B3 unpinned")
    assert.ok((await outsidePinned()).includes(kB3))
    assert.equal(await hasAge(kB3), true)

    // 9. THE PROJECT BOARDS reflect the same pins in their relative order: alpha has [A3, A2], beta has [B2].
    await page.goto(`${baseUrl}/project/${slugs.alpha}`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-pinned-band]", { timeout: 20_000 })
    assert.deepEqual(await page.$$eval("[data-pinned-band] > [data-pinned-row]", (rows) => rows.map((r) => r.getAttribute("data-pinned-row"))), [A3, A2])
    await page.goto(`${baseUrl}/project/${slugs.beta}`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-pinned-band]", { timeout: 20_000 })
    assert.deepEqual(await page.$$eval("[data-pinned-band] > [data-pinned-row]", (rows) => rows.map((r) => r.getAttribute("data-pinned-row"))), [B2])

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

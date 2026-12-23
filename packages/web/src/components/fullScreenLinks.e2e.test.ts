import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

// THE WAYS TO FULL SCREEN ARE LINKS (maintainer 2026-12-22). Which columns stand is in the page's address, so
// every control that shows or hides one opens the page that way in a new tab on ⌘-click, and leaves the same
// address on a plain click: the knobs on the columns' three edges, the full-screen button in the thread's
// header, and the one on a sidebar row's hover card. The knobs were buttons until then, and ⌘-click did nothing.
//
// The card's button is reached with the pointer, which the card was closed to: it stands against its row, its
// arrow on the row's first line, and stays up while the pointer crosses to it, over other rows included.
//
// Real server, real router, a scripted worker, so nothing signs in:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_FULL_SCREEN_LINKS_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
// Each test dispatches its own threads and marks them done after.
const baseUrl = process.env.FRIZZ_FULL_SCREEN_LINKS_E2E_URL
const MOD = process.platform === "darwin" ? "Meta" : "Control"
const CARD = "[data-sidebar-hover-card]"

const HEADER = "[data-pane-thread] [data-pane-full-screen]"
const SIDEBAR_KNOB = "[data-pane-edge-toggle='left']"
const RAIL_KNOB = "[data-pane-edge-toggle='right']"
const PROJECTS_KNOB = "[data-project-rail-toggle]"

const ALL = { projects: true, sidebar: true, artifacts: true }

/** A stack with `count` scripted threads at rest, the first open beside the sidebar in the three columns. */
async function onBoard(count: number, drive: (on: Awaited<ReturnType<typeof tools>> & { slugs: string[]; project: string }) => Promise<void>) {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const slugs: string[] = []
  for (let i = 0; i < count; i++) {
    const { slug } = await api.mutate("dispatch", { prompt: `[script ending=needs paras=6] Check part ${i + 1}`, backend: "claude", model: "haiku", effort: "low" }) as { slug: string }
    slugs.push(slug)
  }
  let project = ""
  for (let i = 0; i < 160 && !project; i++) {
    const board = await api.query("board") as { projectSlug: string; threads: { id: string; runtime: string }[] }
    if (slugs.every((slug) => board.threads.find((t) => t.id === slug)?.runtime === "turn-idle")) project = board.projectSlug
    else await new Promise((r) => setTimeout(r, 250))
  }
  assert.ok(project, "the scripted threads came to rest")
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await drive({ ...(await tools(page)), slugs, project })
  } finally {
    await Promise.all(slugs.map((slug) => api.mutate("archiveThread", { slug })))
    await browser.close()
  }
}

async function tools(page: Page) {
  const browser = page.browser()
  // Three columns beside the labeled project rail: 1360 + 224.
  await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 })
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(String(e)))
  const address = (at: Page = page) => at.evaluate(() => `${location.pathname}${location.search}`)
  const columns = (at: Page = page) => at.evaluate(() => ({
    projects: document.querySelector('nav[aria-label="Projects"]') !== null,
    sidebar: document.querySelector("[data-pane-sidebar]") !== null,
    artifacts: document.querySelector("[data-focus-rail]") !== null,
  }))
  const settle = (ms = 500) => new Promise((r) => setTimeout(r, ms))
  const center = (selector: string) => page.$eval(selector, (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  /** ⌘-click `selector`: the address the tab it opens lands on, and the columns that tab stands. */
  const inNewTab = async (selector: string) => {
    const known = new Set(browser.targets())
    const at = await center(selector)
    await page.keyboard.down(MOD)
    await page.mouse.click(at.x, at.y)
    await page.keyboard.up(MOD)
    const target = await browser.waitForTarget((t) => t.type() === "page" && !known.has(t), { timeout: 10_000 })
    const tab = (await target.page())!
    await tab.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 })
    await tab.bringToFront()
    await tab.waitForSelector("[data-pane-thread] [data-thread-header]", { timeout: 30_000 })
    await settle()
    const landed = { address: await address(tab), columns: await columns(tab) }
    await tab.close()
    // A tab behind another draws no frames, which a click waits on.
    await page.bringToFront()
    return landed
  }
  /** The board at `address`, once its thread has drawn. */
  const visit = async (address: string, layout: "wide" | "folded" = "wide") => {
    await page.goto(`${baseUrl}${address}`, { waitUntil: "networkidle2" })
    await page.waitForSelector(`[data-pane-layout='${layout}'] [data-pane-thread] [data-thread-header]`, { timeout: 30_000 })
    await settle()
  }
  return { page, errors, address, columns, settle, center, inNewTab, visit }
}

test("a column's control opens the page its click leaves, in place or in a new tab", { skip: !baseUrl, timeout: 180_000 }, async () => {
  await onBoard(1, async ({ page, errors, address, columns, settle, center, inNewTab, visit, slugs, project }) => {
    await visit(`/project/${project}?thread=${slugs[0]}`)
    assert.deepEqual(await columns(), ALL)

    // EACH CONTROL, both ways: the new tab, then the click, land on the one address its href names.
    for (const [control, name, off] of [
      [HEADER, "the header's button", { projects: true, sidebar: false, artifacts: true }],
      [SIDEBAR_KNOB, "the sidebar's knob", { projects: true, sidebar: false, artifacts: true }],
      [RAIL_KNOB, "the artifacts' knob", { projects: true, sidebar: true, artifacts: false }],
      [PROJECTS_KNOB, "the project sidebar's knob", { projects: false, sidebar: true, artifacts: true }],
    ] as const) {
      for (const after of [off, ALL]) {
        const before = { address: await address(), columns: await columns() }
        const href = await page.$eval(control, (el) => el.getAttribute("href"))
        assert.notEqual(href, before.address, `${name}: a link to the other layout`)
        assert.deepEqual(await inNewTab(control), { address: href, columns: after }, `${name}: ⌘-click`)
        assert.deepEqual({ address: await address(), columns: await columns() }, before, `${name}: ⌘-click leaves this page as it was`)
        const at = await center(control)
        await page.mouse.click(at.x, at.y)
        await settle()
        assert.deepEqual({ address: await address(), columns: await columns() }, { address: href, columns: after }, `${name}: a click`)
      }
    }

    // THE HEADER'S BUTTON HOLDS STILL: the same place in the strip and the same glyph, lit in full screen.
    const button = () => page.$eval(HEADER, (el) => {
      const strip = document.querySelector("[data-pane-thread] [data-thread-header]")!.getBoundingClientRect()
      return { fromRight: Math.round(strip.right - el.getBoundingClientRect().right), glyph: el.innerHTML, color: getComputedStyle(el).color }
    })
    await page.mouse.move(900, 500)
    await settle(300)
    const beside = await button()
    await page.keyboard.down(MOD)
    await page.keyboard.press("Backslash")
    await page.keyboard.up(MOD)
    await page.waitForSelector("[data-pane-layout='folded']")
    await settle()
    const full = await button()
    assert.deepEqual({ fromRight: full.fromRight, glyph: full.glyph }, { fromRight: beside.fromRight, glyph: beside.glyph })
    assert.notEqual(full.color, beside.color, "lit while full screen")
    await page.click(HEADER)
    await page.waitForSelector("[data-pane-layout='wide']")
    assert.deepEqual(errors, [], "no page errors")
  })
})

test("a row's hover card points at its row, and its full-screen button can be reached", { skip: !baseUrl, timeout: 180_000 }, async () => {
  // Enough rows that the last one's card is lifted off the foot of a short window.
  await onBoard(6, async ({ page, errors, address, settle, center, inNewTab, visit, slugs, project }) => {
    const boardPath = `/project/${project}`
    const [opened, other] = slugs as [string, string]
    await visit(`${boardPath}?thread=${opened}`)

    // 1. IT STANDS AGAINST ITS ROW, its arrow on the row's first line.
    const row = (slug: string) => `[data-pane-sidebar] [data-sidebar-item="${slug}"]`
    const cardOf = () => page.$eval(CARD, (el) => el.getAttribute("data-sidebar-hover-card")).catch(() => null)
    const hover = async (selector: string) => {
      await page.$eval(selector, (el) => el.scrollIntoView({ block: "nearest" }))
      await settle(100)
      const at = await center(selector)
      await page.mouse.move(at.x - 40, at.y)
      await page.mouse.move(at.x, at.y)
      await page.waitForSelector(`${CARD} [data-hover-card-arrow]`, { timeout: 5000 })
      return at
    }
    const placed = (selector: string) => page.evaluate((selector, card) => {
      const row = document.querySelector(selector)!.getBoundingClientRect()
      const box = document.querySelector(card)!.getBoundingClientRect()
      const arrow = document.querySelector(`${card} [data-hover-card-arrow]`)!.getBoundingClientRect()
      return { tip: arrow.left - row.right, line: arrow.top + arrow.height / 2 - (row.top + 13.5), foot: innerHeight - box.bottom, lifted: row.top - box.top }
    }, selector, CARD)
    const door = `${CARD} [data-expand-thread]`

    await hover(row(other))
    const near = await placed(row(other))
    assert.ok(near.tip >= 0 && near.tip <= 5, `the arrow's tip is at the row: ${JSON.stringify(near)}`)
    assert.ok(Math.abs(near.line) <= 1, `…level with its first line: ${JSON.stringify(near)}`)

    // The pointer crosses to the card, which stays, and its row stays lit.
    const to = await center(door)
    await page.mouse.move(to.x, to.y, { steps: 12 })
    await settle()
    assert.equal(await cardOf(), other, "the card stays under the pointer")
    assert.equal(await page.$eval(row(other), (el) => getComputedStyle(el, "::after").opacity), "1", "its row stays lit")
    assert.deepEqual(await inNewTab(door), { address: `${boardPath}/thread/${other}`, columns: { projects: true, sidebar: false, artifacts: true } }, "⌘-click on the card's button")
    assert.equal(await address(), `${boardPath}?thread=${opened}`)

    // A click opens that thread full screen in place, with the caret in its prompt box, and Back undoes it.
    await page.mouse.move(900, 500)
    await page.waitForFunction((card) => document.querySelector(card) === null, { timeout: 5000 }, CARD)
    await hover(row(other))
    const again = await center(door)
    await page.mouse.move(again.x, again.y, { steps: 12 })
    await page.mouse.click(again.x, again.y)
    await page.waitForSelector(`[data-pane-layout='folded'] [data-thread-surface="${other}"]`, { timeout: 10_000 })
    await page.waitForFunction(() => document.activeElement?.closest("[data-thread-chat-footer]") != null, { timeout: 5000 })
    assert.equal(await address(), `${boardPath}/thread/${other}`)
    assert.equal(await cardOf(), null, "the card has done its work")
    await page.goBack()
    await page.waitForSelector(`[data-pane-layout='wide'] [data-thread-surface="${opened}"]`, { timeout: 10_000 })
    assert.equal(await address(), `${boardPath}?thread=${opened}`, "one step back to the thread and layout before it")

    // 2. A LIFTED CARD: near the window's foot the button is up and across, over other rows, and the card holds.
    const box = await page.$$eval("[data-pane-sidebar] [data-sidebar-item]", (rows) => {
      const last = rows.at(-1)!
      return { bottom: last.getBoundingClientRect().bottom, slug: last.getAttribute("data-sidebar-item")! }
    })
    // The sidebar is centered, so the window is cut to bring its last row near the foot rather than scrolled.
    await page.setViewport({ width: 1600, height: 420, deviceScaleFactor: 1 })
    await settle()
    await page.$eval(row(box.slug), (el) => el.scrollIntoView({ block: "end" }))
    await settle()
    const from = await hover(row(box.slug))
    const low = await placed(row(box.slug))
    assert.ok(low.lifted > 30, `the card is lifted: ${JSON.stringify(low)}`)
    assert.ok(Math.abs(low.line) <= 1, `…and the arrow stays with the row: ${JSON.stringify(low)}`)
    const up = await center(door)
    for (let i = 1; i <= 20; i++) {
      await page.mouse.move(from.x + ((up.x - from.x) * i) / 20, from.y + ((up.y - from.y) * i) / 20)
      await settle(16)
    }
    assert.equal(await cardOf(), box.slug, "the rows crossed on the way did not take the card")
    // Straight up the list is the next row's card at once.
    const back = await hover(row(box.slug))
    const above = await page.evaluate((x, y) => document.elementFromPoint(x, y)?.closest("[data-sidebar-item]")?.getAttribute("data-sidebar-item"), back.x, back.y - 27)
    assert.ok(above && above !== box.slug)
    await page.mouse.move(back.x, back.y - 27, { steps: 4 })
    await settle(100)
    assert.equal(await cardOf(), above)
    await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 })

    // 3. FULL SCREEN, the sidebar peeked in from the edge: the card's button is reachable there too.
    await visit(`${boardPath}/thread/${opened}`, "folded")
    const edge = await center("[data-pane-edge]")
    await page.mouse.move(edge.x + 60, 200)
    await page.mouse.move(edge.x, 200, { steps: 6 })
    await page.waitForSelector("[data-pane-sidebar-peek]")
    await settle(300)
    const peeked = `[data-pane-sidebar-peek] [data-sidebar-item="${other}"]`
    const inPeek = await center(peeked)
    await page.mouse.move(inPeek.x, inPeek.y, { steps: 6 })
    await page.waitForSelector(`${CARD} [data-hover-card-arrow]`, { timeout: 5000 })
    const onCard = await center(door)
    await page.mouse.move(onCard.x, onCard.y, { steps: 12 })
    await settle()
    assert.equal(await cardOf(), other)
    assert.ok(await page.$("[data-pane-sidebar-peek]"), "the peeked sidebar stays while the pointer is on its row's card")
    await page.mouse.move(1200, 800, { steps: 4 })
    await settle()
    assert.equal(await cardOf(), null)
    assert.equal(await page.$("[data-pane-sidebar-peek]"), null, "and goes with it")

    // 4. ALL PROJECTS keeps its own address, for the tab and the click alike.
    await page.goto(`${baseUrl}/console`, { waitUntil: "networkidle2" })
    const consoleRow = `[data-sidebar-item="${project}~${other}"]`
    await page.waitForSelector(consoleRow, { timeout: 15_000 })
    await settle()
    await hover(consoleRow)
    const href = await page.$eval(door, (el) => el.getAttribute("href"))
    assert.match(href!, new RegExp(`^/console/thread/${project}~${other}`.replace("~", "(~|%7E)")))
    const consoleDoor = await center(door)
    await page.mouse.move(consoleDoor.x, consoleDoor.y, { steps: 12 })
    await page.mouse.click(consoleDoor.x, consoleDoor.y)
    await page.waitForSelector("[data-pane-layout='folded'] [data-thread-header]", { timeout: 10_000 })
    await settle()
    assert.equal(await address(), href)
    assert.deepEqual(errors, [], "no page errors")
  })
})

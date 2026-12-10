import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import test from "node:test"

// COMMENTS ON AN EDIT'S LINES, END TO END (components/DiffBlock.tsx, components/TranscriptComments.tsx): the
// Edit card numbers its rows as the file does, a line number clicked and a second shift-clicked opens the
// comment card on the range, selected code takes the Comment button and ⌘I as prose does, the comments wait
// across a reload and on the thread's other surfaces (their cards and the fold around them open themselves),
// and the next send carries them, read back from the WORKER's own transcript. A sent comment's location then
// finds the edit it was written on again, though the agent's follow-up and another file's edit hold its rows.
//
// Real server, real broker, real delivery; the worker is the scripted one, whose `edit=3` writes three real
// Edit calls with the results Claude Code records (scripts/scripted-claude.mjs), so nothing signs in:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_DIFF_COMMENTS_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
// FRIZZ_DIFF_COMMENTS_E2E_SHOTS=<dir> also writes the screenshots a visual review reads.
const baseUrl = process.env.FRIZZ_DIFF_COMMENTS_E2E_URL
const shots = process.env.FRIZZ_DIFF_COMMENTS_E2E_SHOTS

type Page = import("puppeteer").Page
type Api = { query: (name: string, input?: unknown) => Promise<unknown>; mutate: (name: string, input?: unknown) => Promise<unknown>; waitForHealth: () => Promise<unknown> }

const RESOLVER_NUMBERS = ["39", "39", "40", "41", "42", "42", "43", "44"]

/** A scripted thread that edits three files and comes to rest, and the board it is on. */
async function editingThread(api: Api, script = "ending=done paras=2 edit=3 replyparas=1 think=200 replythink=200"): Promise<{ slug: string; boardUrl: string }> {
  await api.waitForHealth()
  const { slug } = await api.mutate("dispatch", { prompt: `[script ${script}] Cache the resolver`, backend: "claude", model: "haiku", effort: "low" }) as { slug: string }
  for (let i = 0; i < 160; i++) {
    const board = await api.query("board") as { projectSlug: string; threads: { id: string; runtime: string }[] }
    if (board.threads.find((t) => t.id === slug)?.runtime === "turn-idle") return { slug, boardUrl: `${baseUrl}/project/${board.projectSlug}` }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error("the scripted thread never came to rest")
}

async function preparePage(page: Page, errors: string[]): Promise<void> {
  await page.evaluateOnNewDocument(() => {
    // The blank page a viewport change reloads has no storage to read.
    try { localStorage.removeItem("frizz.threadPanePrototype.v1") } catch {}
  })
  page.on("pageerror", (e) => errors.push(String(e)))
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
  await page.setRequestInterception(true)
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/_frizz/control/status") {
      void r.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ protocol: 1, state: "ready", updateRestart: false }) })
    } else void r.continue()
  })
}

/** The edits' groups in a surface, in the order the page draws them. */
const editKeys = (page: Page, surface: string) => page.$$eval(`${surface} [data-diff-edit]`, (groups) => groups.map((g) => g.getAttribute("data-diff-edit")!))
const numbers = (page: Page, surface: string, key: string) =>
  page.$$eval(`${surface} [data-diff-edit="${key}"] [data-diff-row]`, (rows) => rows.map((r) => r.querySelector(".frizz-diff-gutter")?.textContent ?? ""))
const tinted = (page: Page, surface: string) =>
  page.$$eval(`${surface} [data-diff-row][data-comment]`, (rows) => rows.map((r) => `${r.closest("[data-diff-edit]")!.getAttribute("data-diff-order")}:${r.getAttribute("data-diff-row")}:${r.getAttribute("data-comment")}`))
/** The rows lit as the comment being written or showing: where the card stands. */
const active = async (page: Page, surface: string) => (await tinted(page, surface)).filter((row) => row.endsWith(":active"))
const pendingCount = (page: Page, surface: string) => page.$eval(`${surface} [data-pending-comments]`, (el) => Number(el.getAttribute("data-pending-comments"))).catch(() => 0)
const gutter = (surface: string, key: string, row: number) => `${surface} [data-diff-edit="${key}"] [data-diff-row="${row}"] [data-diff-gutter]`
const box = (page: Page, selector: string) => page.$eval(selector, (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })

/**
 * Scroll an element to the middle of its transcript with the wheel, as a reader does. A programmatic
 * scroll is not the reader's: a thread that has just come to rest still follows its latest message, and
 * takes the transcript back to the bottom on the next change.
 */
async function inView(page: Page, selector: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const at = await page.$eval(selector, (el) => {
      let scroller = el.parentElement
      while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
      const box = el.getBoundingClientRect()
      const frame = (scroller ?? document.documentElement).getBoundingClientRect()
      return { off: box.top + box.height / 2 - (frame.top + frame.height / 2), x: frame.left + frame.width / 2, y: frame.top + frame.height / 2, room: frame.height / 2 - box.height / 2 }
    })
    if (Math.abs(at.off) < Math.min(60, Math.max(0, at.room))) break
    await page.mouse.move(at.x, at.y)
    await page.mouse.wheel({ deltaY: Math.max(-200, Math.min(200, at.off)) })
    await new Promise((r) => setTimeout(r, 120))
  }
}

/** Open the fold of tool rows and every Edit card in it, as a reader does by hand. */
async function openEdits(page: Page, surface: string, groups = 4): Promise<void> {
  if (!await page.$(`${surface} .frizz-diff`)) {
    await page.click(`${surface} [data-tool-activity] button`)
    await page.waitForSelector(`${surface} .frizz-diff`, { timeout: 5000 })
    await unfolded(page, surface)
  }
  // One at a time: the next card slides down while the one above it unfolds, and a click aimed at it then misses.
  for (const chevron of await page.$$(`${surface} .frizz-diff-header button[aria-expanded="false"]`)) {
    await chevron.click()
    await unfolded(page, surface)
  }
  await page.waitForFunction((sel, n) => document.querySelectorAll(`${sel} [data-diff-edit]`).length >= n, { timeout: 5000 }, surface, groups)
  await unfolded(page, surface)
}

/** Until every disclosure under `scope` has finished opening or closing (ui/Fold): a row clicked while the
 *  body above it is still unfolding has moved by the time the click lands. */
async function unfolded(page: Page, scope: string): Promise<void> {
  await page.waitForFunction((sel) => !document.querySelector(`${sel} .fold:not([data-fold="static"])`), { timeout: 5000 }, scope)
}

test("a comment on an edit's lines waits on its rows, survives a reload and every surface, and the next send carries it", { skip: !baseUrl, timeout: 300_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`) as Api
  const { slug, boardUrl } = await editingThread(api)
  if (shots) mkdirSync(shots, { recursive: true })

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page: Page = await browser.newPage()
    // Wide enough for the pane's three columns beside the labeled project rail (on by default), where the card
    // is a note in the margin over the artifacts rail: the pane measures its 1360 beside the rail, 1360 + 224.
    await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 2 })
    const errors: string[] = []
    await preparePage(page, errors)
    const surface = `[data-thread-surface="${slug}"]`
    const shot = async (name: string, clip?: { x: number; y: number; width: number; height: number }) => {
      if (shots) await page.screenshot({ path: `${shots}/${name}.png`, ...(clip ? { clip, captureBeyondViewport: false } : {}) })
    }

    // 1. THE PANE. The card numbers its rows as the file does: the resolver edit started on line 39.
    await page.goto(`${boardUrl}?thread=${slug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector(`${surface} [data-tool-activity] button`, { timeout: 30_000 })
    await openEdits(page, surface)
    const [resolver, cache, multiA] = await editKeys(page, surface)
    assert.deepEqual(await numbers(page, surface, resolver), RESOLVER_NUMBERS, "the gutter shows the file's lines")
    assert.deepEqual(await numbers(page, surface, cache), ["12", "13", "14", "15", "16", "17"], "the patch alone placed the second edit")
    assert.deepEqual(await numbers(page, surface, multiA), ["", ""], "a MultiEdit, which cannot know its file lines, draws no number rather than the snippet's own count")
    await inView(page, `${surface} [data-diff-edit="${resolver}"]`)

    // Pointing at a row puts the comment glyph over its number.
    await page.hover(`${surface} [data-diff-edit="${resolver}"] [data-diff-row="3"] .frizz-diff-code`)
    const glyph = await page.$eval(gutter(surface, resolver, 3), (el) => ({
      glyph: getComputedStyle(el.querySelector(".frizz-diff-num-glyph")!).visibility,
      number: getComputedStyle(el.querySelector(".frizz-diff-num-text")!).visibility,
    }))
    assert.deepEqual(glyph, { glyph: "visible", number: "hidden" })
    const card = await box(page, `${surface} [data-diff-edit="${resolver}"]`)
    await shot("1-gutter-hover", { x: card.x - 10, y: card.y - 10, width: 320, height: card.height + 20 })

    // A click on line 41, then a shift-click on 43: one card on the four rows between.
    await page.click(gutter(surface, resolver, 3))
    await page.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    assert.deepEqual(await active(page, surface), ["0:3:active"], "the card opened on the row clicked")
    await page.keyboard.down("Shift")
    await page.click(gutter(surface, resolver, 6))
    await page.keyboard.up("Shift")
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [data-diff-row][data-comment="active"]`).length === 4, { timeout: 5000 }, surface)
    assert.equal(await page.evaluate(() => document.activeElement?.matches("[data-comment-editor] textarea") ?? false), true, "the editor takes the caret")
    assert.deepEqual(await tinted(page, surface), ["0:3:active", "0:4:active", "0:5:active", "0:6:active"], "the rows being written on are lit")
    await page.keyboard.type("Put the miss path on one line.")
    const editor = await box(page, "[data-comment-editor]")
    await shot("2-editor-margin", { x: card.x - 10, y: Math.min(card.y, editor.y) - 10, width: editor.x + editor.width + 20 - card.x, height: Math.max(card.height, editor.height) + 40 })
    assert.equal(await page.$eval("[data-comment-editor]", (el) => el.getAttribute("data-comment-placement")), "margin", "at 1600 the card is a note in the margin")
    const column = await page.$eval(surface, (el) => el.getBoundingClientRect().right)
    const firstRow = await box(page, `${surface} [data-diff-edit="${resolver}"] [data-diff-row="3"]`)
    assert.ok(editor.x > column && editor.y < firstRow.y + firstRow.height / 2 && editor.y + editor.height > firstRow.y, `the card stands in the margin on the first row's line: ${JSON.stringify(editor)} vs ${JSON.stringify(firstRow)}`)
    await page.keyboard.press("Enter")
    await page.waitForSelector("[data-comment-editor]", { hidden: true, timeout: 5000 })
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-pending-comments="1"]`), { timeout: 5000 }, surface)
    assert.deepEqual(await tinted(page, surface), ["0:3:soft", "0:4:soft", "0:5:soft", "0:6:soft"], "the comment waits as a tint over its rows")

    // Pointing at a commented row shows its card; the pointer leaves, and it goes.
    await inView(page, `${surface} [data-diff-edit="${resolver}"]`)
    const pointAt = await box(page, `${surface} [data-diff-edit="${resolver}"] [data-diff-row="4"]`)
    await page.mouse.move(pointAt.x + 200, pointAt.y + pointAt.height / 2)
    await page.waitForSelector("[data-comment-popover]", { visible: true, timeout: 5000 })
    assert.equal(await page.$eval("[data-comment-popover] textarea", (el) => (el as HTMLTextAreaElement).value), "Put the miss path on one line.")
    assert.deepEqual((await tinted(page, surface)).slice(0, 1), ["0:3:active"], "the rows of the comment showing light up")
    await page.mouse.move(5, 450)
    await page.waitForSelector("[data-comment-popover]", { hidden: true, timeout: 5000 })

    // 2. SELECTED CODE takes the Comment button, as prose does: the line the second edit added.
    await inView(page, `${surface} [data-diff-edit="${cache}"]`)
    const code = await page.$eval(`${surface} [data-diff-edit="${cache}"] [data-diff-row="2"] .frizz-diff-code`, (el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const rects = [...range.getClientRects()]
      return { from: { x: rects[0].left + 2, y: rects[0].top + rects[0].height / 2 }, to: { x: rects[rects.length - 1].right - 2, y: rects[rects.length - 1].top + rects[rects.length - 1].height / 2 } }
    })
    await page.mouse.move(code.from.x, code.from.y)
    await page.mouse.down()
    await page.mouse.move(code.to.x, code.to.y, { steps: 6 })
    await page.mouse.up()
    await page.waitForSelector("[data-comment-button]", { visible: true, timeout: 5000 })
    await page.click("[data-comment-button] button")
    await page.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    assert.deepEqual(await active(page, surface), ["1:2:active"], "the card stands on the one row the selection took")
    await page.keyboard.type("Say when the cache is dropped.")
    await page.keyboard.press("Enter")
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-pending-comments="2"]`), { timeout: 5000 }, surface)

    // …and ⌘I, on the MultiEdit's added line, whose file lines nobody knows.
    await page.$eval(`${surface} [data-diff-edit="${multiA}"] [data-diff-row="1"] .frizz-diff-code`, (el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(range)
    })
    await page.waitForSelector("[data-comment-button]", { visible: true, timeout: 5000 })
    await page.keyboard.down("Meta")
    await page.keyboard.press("KeyI")
    await page.keyboard.up("Meta")
    await page.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    await page.keyboard.type("Export it from the package root too.")
    await page.keyboard.press("Enter")
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-pending-comments="3"]`), { timeout: 5000 }, surface)
    const all = ["0:3:soft", "0:4:soft", "0:5:soft", "0:6:soft", "1:2:soft", "2:1:soft"]
    assert.deepEqual(await tinted(page, surface), all)
    await shot("3-pane")

    // 3. A RELOAD keeps them: the fold and the cards holding comments open themselves, rows tinted.
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-pending-comments="3"]`), { timeout: 15_000 }, surface)
    await page.waitForFunction((sel, n) => document.querySelectorAll(`${sel} [data-diff-row][data-comment]`).length === n, { timeout: 10_000 }, surface, all.length)
    assert.deepEqual(await tinted(page, surface), all, "every commented row is drawn again after a reload")

    // …and so does the full-screen page,
    await page.goto(`${boardUrl}/thread/${slug}`, { waitUntil: "networkidle2" })
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-pending-comments="3"]`), { timeout: 15_000 }, surface)
    await page.waitForFunction((sel, n) => document.querySelectorAll(`${sel} [data-diff-row][data-comment]`).length === n, { timeout: 10_000 }, surface, all.length)
    // where a line number takes a comment as in the pane: one more, then gone again with Cancel.
    // Scrolled there with the wheel first: the page still follows its latest message, so the click's own
    // scroll is undone by the next change and the click lands on another card's row.
    await inView(page, gutter(surface, resolver, 0))
    await page.click(gutter(surface, resolver, 0))
    await page.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    assert.deepEqual(await active(page, surface), ["0:0:active"])
    await page.keyboard.press("Escape")
    await page.waitForSelector("[data-comment-editor]", { hidden: true, timeout: 5000 })
    assert.equal(await pendingCount(page, surface), 3, "Esc added nothing")
    // From the keyboard: ⇧↓ twice from line 39 picks three rows, lit as it goes, and Enter (the number's own
    // click) opens one card on them.
    await page.focus(gutter(surface, resolver, 0))
    await page.keyboard.down("Shift")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.up("Shift")
    assert.deepEqual((await tinted(page, surface)).slice(0, 3), ["0:0:active", "0:1:active", "0:2:active"], "the picked rows are lit")
    assert.equal(await page.evaluate(() => document.activeElement?.closest("[data-diff-row]")?.getAttribute("data-diff-row")), "2", "the focus walked down the numbers")
    await page.keyboard.press("Enter")
    await page.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    assert.deepEqual(await active(page, surface), ["0:0:active", "0:1:active", "0:2:active"])
    await page.keyboard.press("Escape")
    await page.waitForSelector("[data-comment-editor]", { hidden: true, timeout: 5000 })
    assert.equal(await pendingCount(page, surface), 3, "Esc added nothing")

    // …and the drawer, where a desktop thread still opens over a status list. It runs to the window's
    // edge, so there the card opens under the rows.
    const drawer = `.frizz-sheet-panel [data-thread-surface="${slug}"]`
    await page.goto(`${boardUrl}/status/active?thread=${slug}`, { waitUntil: "networkidle2" })
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-pending-comments="3"]`), { timeout: 15_000 }, drawer)
    await page.waitForFunction((sel, n) => document.querySelectorAll(`${sel} [data-diff-row][data-comment]`).length === n, { timeout: 10_000 }, drawer, all.length)
    await inView(page, `${drawer} [data-diff-edit="${resolver}"]`)
    const inDrawer = await box(page, `${drawer} [data-diff-edit="${resolver}"] [data-diff-row="4"]`)
    await page.mouse.move(inDrawer.x + 200, inDrawer.y + inDrawer.height / 2)
    await page.waitForSelector("[data-comment-popover]", { visible: true, timeout: 5000 })
    const below = await page.$eval("[data-comment-popover]", (el) => ({ y: el.getBoundingClientRect().y, placement: el.getAttribute("data-comment-placement") }))
    assert.equal(below.placement, "below")
    const lastRow = await box(page, `${drawer} [data-diff-edit="${resolver}"] [data-diff-row="6"]`)
    assert.ok(below.y >= lastRow.y + lastRow.height, `under the rows: ${below.y} vs ${lastRow.y + lastRow.height}`)
    const drawerCard = await box(page, `${drawer} [data-diff-edit="${resolver}"]`)
    const popover = await box(page, "[data-comment-popover]")
    await shot("4-drawer-below", { x: drawerCard.x - 10, y: drawerCard.y - 10, width: Math.max(drawerCard.width, popover.width) + 20, height: popover.y + popover.height + 10 - drawerCard.y })
    await page.mouse.move(5, 450)
    await page.waitForSelector("[data-comment-popover]", { hidden: true, timeout: 5000 })

    // 4. BACK IN THE PANE, with the cards closed by hand: ↓ opens them again and shows the first comment.
    await page.goto(`${boardUrl}?thread=${slug}`, { waitUntil: "networkidle2" })
    await page.waitForFunction((sel, n) => document.querySelectorAll(`${sel} [data-diff-row][data-comment]`).length === n, { timeout: 10_000 }, surface, all.length)
    await page.click(`${surface} [data-tool-activity] button`)
    await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-diff-edit]`), { timeout: 5000 }, surface)
    await page.click(`${surface} [data-pending-comments] button[aria-label="Next comment"]`)
    await page.waitForSelector("[data-comment-popover]", { visible: true, timeout: 5000 })
    assert.equal(await page.$eval("[data-comment-popover] textarea", (el) => (el as HTMLTextAreaElement).value), "Put the miss path on one line.", "the first in transcript order is the first edit's")
    assert.ok(await page.$(`${surface} [data-diff-edit="${resolver}"] [data-diff-row="3"][data-comment="active"]`), "its rows are drawn again, and lit")
    await page.keyboard.press("Escape")
    await page.waitForSelector("[data-comment-popover]", { hidden: true, timeout: 5000 })

    // 5. THE SEND carries all three under the typed words, in transcript order, each under its location.
    const composer = `${surface} [data-composer-box] textarea`
    await page.click(composer)
    await page.keyboard.type("Three things before you call it done:")
    await page.keyboard.press("Enter")
    await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-pending-comments]`), { timeout: 10_000 }, surface)
    assert.deepEqual(await tinted(page, surface), [], "a sent comment leaves no tint")
    await page.waitForSelector(`${surface} [data-sent-comments="3"]`, { timeout: 15_000 })
    const wire = await waitForWorkerMessage(api, slug, "Three things before you call it done:")
    assert.equal(
      wire,
      [
        "Three things before you call it done:",
        "",
        "Comments on your earlier messages (3), each under the passage it is about:",
        "",
        "> Your edit to src/resolver.ts, lines 41-43:",
        "",
        "```diff",
        "   const key = projectId",
        "-  return lookup(key)",
        "+  const hit = cache.get(key)",
        "+  return hit ?? lookup(key)",
        "```",
        "",
        "Put the miss path on one line.",
        "",
        "> Your edit to src/cache.ts, line 14:",
        "",
        "```diff",
        "+/** Drop one project, so the next resolve reads it again. */",
        "```",
        "",
        "Say when the cache is dropped.",
        "",
        "> Your edit to src/index.ts:",
        "",
        "```diff",
        "+export { resolve, forget }",
        "```",
        "",
        "Export it from the package root too.",
      ].join("\n"),
      "the worker read the note, then each comment under its location and its lines, in transcript order",
    )
    const bubble = await page.$eval(`${surface} [data-sent-comments="3"]`, (el) => { el.scrollIntoView({ block: "center" }); const r = el.closest("[data-frizz-msg]")!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })
    assert.deepEqual(
      await page.$$eval(`${surface} [data-sent-comments] [data-sent-anchor]`, (els) => els.map((el) => el.textContent)),
      ["Your edit to src/resolver.ts, lines 41-43", "Your edit to src/cache.ts, line 14", "Your edit to src/index.ts"],
    )
    await shot("5-sent-bubble", { x: bubble.x - 20, y: bubble.y - 20, width: bubble.width + 40, height: bubble.height + 40 })

    // A location in the bubble finds its rows again, opening their card, and lights them.
    await page.click(`${surface} [data-sent-comments] button`)
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [data-diff-row][data-comment-flash]`).length === 4, { timeout: 5000 }, surface)
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
  }
})

// A PHONE (390px): a tapped line number opens the card, and so does the Comment button over a touch
// selection of code (the browser's own long press and handles make it; see transcriptSelectionTouch.e2e).
test("on a phone, a tapped line number and a touch selection of code each take a comment", { skip: !baseUrl, timeout: 240_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`) as Api
  const { slug, boardUrl } = await editingThread(api)
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page: Page = await browser.newPage()
    const errors: string[] = []
    await preparePage(page, errors)
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
    await page.goto(`${boardUrl}?thread=${slug}`, { waitUntil: "networkidle2" })
    const surface = `[data-thread-surface="${slug}"]`
    await page.waitForSelector(`${surface} [data-tool-activity] button`, { visible: true, timeout: 30_000 })
    const cdp = await page.createCDPSession()
    const tap = async (selector: string) => {
      const at = await page.$eval(selector, (el) => { el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
      await new Promise((r) => setTimeout(r, 150))
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] })
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    }
    // A sheet slides in: a tap before it lands misses its box.
    const settled = (selector: string) => page.waitForFunction((sel) => {
      const el = document.querySelector(sel)
      return el !== null && el.getAnimations({ subtree: true }).length === 0
    }, { timeout: 5000 }, selector)
    await tap(`${surface} [data-tool-activity] button`)
    await page.waitForSelector(`${surface} .frizz-diff`, { timeout: 5000 })
    await unfolded(page, surface)
    await tap(`${surface} .frizz-diff-header button[aria-expanded="false"]`)
    await page.waitForSelector(`${surface} [data-diff-edit]`, { timeout: 5000 })
    await unfolded(page, surface)
    const [resolver] = await editKeys(page, surface)
    assert.deepEqual(await numbers(page, surface, resolver), RESOLVER_NUMBERS)

    // A tapped number opens the phone's comment sheet on its row, the row lit under it, the location and the
    // row itself quoted at its top.
    await tap(gutter(surface, resolver, 5))
    await page.waitForSelector("[data-comment-sheet] textarea", { visible: true, timeout: 5000 })
    assert.deepEqual(await active(page, surface), ["0:5:active"])
    assert.equal(await page.$eval("[data-comment-sheet-quote]", (el) => el.textContent), "Your edit to src/resolver.ts, line 42+  const hit = cache.get(key)")
    await settled("[data-comment-sheet]")
    await tap("[data-comment-sheet] textarea")
    await page.keyboard.type("Name the hit.")
    if (shots) await page.screenshot({ path: `${shots}/6-phone-sheet.png` })
    await tap("[data-comment-save]")
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-pending-comments="1"]`), { timeout: 5000 }, surface)
    await page.waitForSelector("[data-comment-sheet]", { hidden: true, timeout: 5000 })
    assert.deepEqual(await tinted(page, surface), ["0:5:soft"])

    // A touch selection of code (as a long press and the handles leave it) shows the Comment bar; a tap on it
    // opens the sheet on the rows it took.
    await page.$eval(`${surface} [data-diff-edit="${resolver}"] [data-diff-row="2"] .frizz-diff-code`, (el) => {
      const end = el.closest("[data-diff-edit]")!.querySelector('[data-diff-row="3"] .frizz-diff-code')!
      const range = document.createRange()
      range.setStart(el.firstChild!, 0)
      range.setEnd(end, end.childNodes.length)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(range)
    })
    await page.waitForSelector("[data-comment-selection]", { visible: true, timeout: 5000 })
    await tap("[data-comment-selection]")
    await page.waitForSelector("[data-comment-sheet] textarea", { visible: true, timeout: 5000 })
    assert.deepEqual(await active(page, surface), ["0:2:active", "0:3:active"])
    await settled("[data-comment-sheet]")
    await tap("[data-comment-sheet] textarea")
    await page.keyboard.type("Why keep the key?")
    await tap("[data-comment-save]")
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-pending-comments="2"]`), { timeout: 5000 }, surface)
    await page.waitForSelector("[data-comment-sheet]", { hidden: true, timeout: 5000 })
    assert.deepEqual(await tinted(page, surface), ["0:2:soft", "0:3:soft", "0:5:soft"])
    if (shots) await page.screenshot({ path: `${shots}/7-phone-tinted.png` })

    // The pending list names each by its location; a row opens that comment's sheet, and its bin deletes it.
    await tap(`${surface} [data-pending-comments]`)
    await page.waitForSelector("[data-pending-comments-sheet] [data-pending-comment]", { visible: true, timeout: 5000 })
    assert.deepEqual(
      await page.$$eval("[data-pending-comments-sheet] [data-pending-comment]", (rows) => rows.map((row) => row.textContent)),
      ["Your edit to src/resolver.ts, lines 40-41Why keep the key?", "Your edit to src/resolver.ts, line 42Name the hit."],
    )
    if (shots) await page.screenshot({ path: `${shots}/8-phone-pending-list.png` })
    await settled("[data-pending-comments-sheet]")
    await tap("[data-pending-comments-sheet] [data-pending-comment]")
    await page.waitForSelector("[data-comment-sheet] textarea", { visible: true, timeout: 5000 })
    assert.equal(await page.$eval("[data-comment-sheet] textarea", (el) => (el as HTMLTextAreaElement).value), "Why keep the key?")
    assert.deepEqual(await active(page, surface), ["0:2:active", "0:3:active"], "the rows of the comment opened are lit")
    await settled("[data-comment-sheet]")
    await tap("[data-comment-delete]")
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-pending-comments="1"]`), { timeout: 5000 }, surface)
    await page.waitForSelector("[data-comment-sheet]", { hidden: true, timeout: 5000 })
    assert.deepEqual(await tinted(page, surface), ["0:5:soft"])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// "SHOW THESE LINES" FINDS THE EDIT THE COMMENT WAS WRITTEN ON (lib/transcriptComments.ts `sentCommentEdit`).
// The wire names no edit, and the same rows stand in others: here the agent's follow-up keeps the rows of the
// first comment (at the same line numbers), and the cache edit, after the resolver's in the same message,
// closes on a `}` as the second comment's rows do. A location lights the rows of the edit before the send, in
// the file it names, and opens that edit's card alone.
test("a sent comment's location lights the edit it was written on, not the agent's follow-up or another file's", { skip: !baseUrl, timeout: 240_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`) as Api
  const { slug, boardUrl } = await editingThread(api, "ending=done paras=1 edit=2 replyedit=1 replyparas=1 think=200 replythink=200")
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page: Page = await browser.newPage()
    // Wide enough for the pane's three columns beside the labeled project rail (on by default), where the card
    // is a note in the margin over the artifacts rail: the pane measures its 1360 beside the rail, 1360 + 224.
    await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 2 })
    const errors: string[] = []
    await preparePage(page, errors)
    const surface = `[data-thread-surface="${slug}"]`
    await page.goto(`${boardUrl}?thread=${slug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector(`${surface} [data-tool-activity] button`, { timeout: 30_000 })
    await openEdits(page, surface, 2)
    const [resolver] = await editKeys(page, surface)
    const written = await page.$eval(`${surface} [data-diff-edit="${resolver}"]`, (g) => g.closest("[data-frizz-msg]")!.getAttribute("data-frizz-msg")!)
    const first = `${surface} [data-frizz-msg="${written}"]`

    // One comment on two rows the follow-up will keep, lines 40-41, and one on the edit's closing `}`.
    await inView(page, `${surface} [data-diff-edit="${resolver}"]`)
    await page.click(gutter(surface, resolver, 2))
    await page.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    await page.keyboard.down("Shift")
    await page.click(gutter(surface, resolver, 3))
    await page.keyboard.up("Shift")
    await page.waitForFunction((group) => [...document.querySelectorAll(`${group} [data-diff-row][data-comment="active"]`)].map((r) => r.getAttribute("data-diff-row")).join() === "2,3", { timeout: 5000 }, `${surface} [data-diff-edit="${resolver}"]`)
    await page.keyboard.type("Keep the signature.")
    await page.keyboard.press("Enter")
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-pending-comments="1"]`), { timeout: 5000 }, surface)
    await page.click(gutter(surface, resolver, 7))
    await page.waitForFunction((group) => [...document.querySelectorAll(`${group} [data-diff-row][data-comment="active"]`)].map((r) => r.getAttribute("data-diff-row")).join() === "7", { timeout: 5000 }, `${surface} [data-diff-edit="${resolver}"]`)
    await page.keyboard.type("Close it here.")
    await page.keyboard.press("Enter")
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-pending-comments="2"]`), { timeout: 5000 }, surface)

    // The send, then the agent's follow-up to the same lines, after it.
    await page.click(`${surface} [data-composer-box] textarea`)
    await page.keyboard.type("Two things:")
    await page.keyboard.press("Enter")
    await page.waitForSelector(`${surface} [data-sent-comments="2"]`, { timeout: 15_000 })
    const replyHandle = await page.waitForFunction((sel) => {
      const sent = document.querySelector(`${sel} [data-sent-comments]`)!.closest("[data-frizz-msg]")!
      const later = [...document.querySelectorAll(`${sel} [data-commentable]`)].find((m) => sent.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING && m.querySelector("[data-tool-activity]"))
      return later?.getAttribute("data-frizz-msg") ?? false
    }, { timeout: 30_000 }, surface)
    const reply = await replyHandle.jsonValue() as string
    await cameToRest(api, slug)
    const followUp = `${surface} [data-frizz-msg="${reply}"]`
    assert.equal(await page.$(`${followUp} [data-diff-edit]`), null, "the follow-up's card is closed")
    // The first message's cards closed by hand too, so a location has to open its own.
    await page.click(`${first} [data-tool-activity] button`)
    await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-diff-edit]`), { timeout: 5000 }, first)

    /** Click a location in the bubble: the rows it lights, each as its message, its edit and its row. */
    const show = async (index: number): Promise<string[]> => {
      await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-comment-flash]`), { timeout: 5000 }, surface)
      const links = await page.$$(`${surface} [data-sent-comments] button`)
      await links[index].click()
      const lit = await page.waitForFunction((sel) => {
        const rows = [...document.querySelectorAll(`${sel} [data-diff-row][data-comment-flash]`)]
        return rows.length > 0 && rows.map((r) => `${r.closest("[data-frizz-msg]")!.getAttribute("data-frizz-msg")} ${r.closest("[data-diff-edit]")!.getAttribute("data-diff-edit")} ${r.getAttribute("data-diff-row")}`)
      }, { timeout: 5000 }, surface)
      return await lit.jsonValue() as string[]
    }

    assert.deepEqual(await show(0), [`${written} ${resolver} 2`, `${written} ${resolver} 3`], "the rows the comment was written on, not the follow-up's")
    assert.equal(await page.$(`${followUp} [data-diff-edit]`), null, "the follow-up's card stays closed")
    assert.deepEqual(await editKeys(page, first), [resolver], "the one card that opened is the edit the comment was written on")

    // With every one of those rows drawn as well: the follow-up's, opened by hand, and the cache edit's `}`.
    await inView(page, `${followUp} [data-tool-activity] button`)
    await page.click(`${followUp} [data-tool-activity] button`)
    await page.waitForSelector(`${followUp} .frizz-diff-header button[aria-expanded="false"]`, { timeout: 5000 })
    await unfolded(page, followUp)
    await page.click(`${followUp} .frizz-diff-header button[aria-expanded="false"]`)
    await page.waitForSelector(`${followUp} [data-diff-edit] [data-diff-row]`, { timeout: 5000 })
    const followUpRows = await page.$$eval(`${followUp} [data-diff-row] .frizz-diff-code`, (rows) => rows.map((r) => r.textContent))
    // (Its first row, four unchanged lines above the change, is folded away.)
    assert.deepEqual([followUpRows[0], followUpRows[1], followUpRows.at(-1)], ["export function resolve(projectId: string) {", "  const key = projectId", "}"], "the follow-up holds both comments' rows")
    await openEdits(page, first, 2)
    assert.deepEqual(await show(0), [`${written} ${resolver} 2`, `${written} ${resolver} 3`])
    assert.deepEqual(await show(1), [`${written} ${resolver} 7`], "its own `}`, not the cache edit's after it, nor the follow-up's")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
  }
})

/** Once a thread's turn has run and it rests again. */
async function cameToRest(api: Api, slug: string): Promise<void> {
  for (let i = 0; i < 160; i++) {
    const board = await api.query("board") as { threads: { id: string; runtime: string }[] }
    if (board.threads.find((t) => t.id === slug)?.runtime === "turn-idle") return
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error("the scripted thread never came to rest")
}

/** The text of the user message the worker's transcript holds, once the send has reached it. */
async function waitForWorkerMessage(api: Api, slug: string, opening: string): Promise<string> {
  for (let i = 0; i < 80; i++) {
    const page = await api.query("threadTranscript", { slug }) as { messages: { role: string; text?: string }[] }
    const found = page.messages.find((m) => m.role === "user" && m.text?.startsWith(opening))
    if (found?.text) return found.text
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error("the send never reached the worker's transcript")
}

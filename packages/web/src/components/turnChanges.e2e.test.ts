import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import test from "node:test"

// WHAT A TURN CHANGED, END TO END (lib/turnChanges, ChatView TurnChangesRow): a settled turn that edited two
// files across two tool runs, one file in both, draws one `Edited 2 files` row under its sign-off, which
// opens onto one Edit card per file, the twice-edited file's card holding both edits. A comment on a line
// there is the very record a comment on the same line of the original card is (its message, its edit key,
// its place), and it tints the original's rows. The row is drawn on every surface: the pane, the
// full-screen page, the drawer, and the phone.
//
// Real server, real broker; the worker is the scripted one, whose `edit=2 editagain=1` edits
// `src/resolver.ts` and `src/cache.ts`, says a line, then edits `src/resolver.ts` again
// (scripts/scripted-claude.mjs), so nothing signs in:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_TURN_CHANGES_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
// FRIZZ_TURN_CHANGES_E2E_SHOTS=<dir> also writes the screenshots a visual review reads.
const baseUrl = process.env.FRIZZ_TURN_CHANGES_E2E_URL
const shots = process.env.FRIZZ_TURN_CHANGES_E2E_SHOTS

type Page = import("puppeteer").Page
type Api = { query: (name: string, input?: unknown) => Promise<unknown>; mutate: (name: string, input?: unknown) => Promise<unknown>; waitForHealth: () => Promise<unknown> }
type Box = { x: number; y: number; width: number; height: number }
type Stored = { id: string; sourceId: string; start: number; end: number; quote: string; text: string; diff?: { editKey: string; file: string; order?: number; at?: number; lines: unknown[] } }

async function editingThread(api: Api, knobs = ""): Promise<{ slug: string; boardUrl: string }> {
  await api.waitForHealth()
  const { slug } = await api.mutate("dispatch", { prompt: `[script ending=done paras=2 edit=2 editagain=1 think=200 replythink=200 replyparas=1${knobs}] Cache the resolver`, backend: "claude", model: "haiku", effort: "low" }) as { slug: string }
  for (let i = 0; i < 160; i++) {
    const board = await api.query("board") as { projectSlug: string; threads: { id: string; runtime: string }[] }
    if (board.threads.find((t) => t.id === slug)?.runtime === "turn-idle") return { slug, boardUrl: `${baseUrl}/project/${board.projectSlug}` }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error("the scripted thread never came to rest")
}

async function preparePage(page: Page, errors: string[]): Promise<void> {
  await page.evaluateOnNewDocument(() => {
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

const box = (page: Page, selector: string): Promise<Box> => page.$eval(selector, (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })
/** The edits' groups under a selector, as `key@message`, in page order. */
const groups = (page: Page, scope: string) => page.$$eval(`${scope} [data-diff-edit]`, (els) => els.map((g) => `${g.getAttribute("data-diff-edit")}@${g.getAttribute("data-diff-msg")}`))
/** The thread's pending comments, as the draft store holds them. */
const stored = (page: Page) => page.evaluate(() => {
  const entries = (JSON.parse(localStorage.getItem("frizz-drafts:v1") ?? "{}") as { entries?: Record<string, { value: string }> }).entries ?? {}
  const key = Object.keys(entries).find((k) => k.startsWith("comments:"))
  return key ? JSON.parse(entries[key].value) as unknown[] : []
}) as Promise<Stored[]>

/** Wheel an element to the middle of its transcript, as a reader does (a thread at rest still follows its tail). */
/** Until every disclosure under `scope` has finished opening or closing (ui/Fold): a row clicked while the
 *  body above it is still unfolding has moved by the time the click lands. */
async function unfolded(page: Page, scope: string): Promise<void> {
  await page.waitForFunction((sel) => !document.querySelector(`${sel} .fold:not([data-fold="static"])`), { timeout: 5000 }, scope)
}

async function inView(page: Page, selector: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const at = await page.$eval(selector, (el) => {
      let scroller = el.parentElement
      while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
      const b = el.getBoundingClientRect()
      const frame = (scroller ?? document.documentElement).getBoundingClientRect()
      return { off: b.top + b.height / 2 - (frame.top + frame.height / 2), x: frame.left + frame.width / 2, y: frame.top + frame.height / 2, room: frame.height / 2 - b.height / 2 }
    })
    if (Math.abs(at.off) < Math.min(60, Math.max(0, at.room))) break
    await page.mouse.move(at.x, at.y)
    await page.mouse.wheel({ deltaY: Math.max(-200, Math.min(200, at.off)) })
    await new Promise((r) => setTimeout(r, 120))
  }
}

test("a settled turn's changed files: one row, one card per file, and a comment there is the original card's", { skip: !baseUrl, timeout: 300_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`) as Api
  const { slug, boardUrl } = await editingThread(api)
  if (shots) mkdirSync(shots, { recursive: true })
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page: Page = await browser.newPage()
    await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 2 })
    const errors: string[] = []
    await preparePage(page, errors)
    const surface = `[data-thread-surface="${slug}"]`
    const row = `${surface} [data-turn-changes]`
    // The row and the sign-off above it, at the column's width.
    const shot = async (name: string, extra = 0) => {
      if (!shots) return
      // The chevron turns on a transition: shot halfway, it reads as a glyph out of place.
      await new Promise((r) => setTimeout(r, 400))
      const r = await box(page, row)
      const column = await box(page, `${surface} [data-virtualized-transcript]`)
      const top = Math.max(0, r.y - 150)
      await page.screenshot({ path: `${shots}/turn-changes-${name}.png`, clip: { x: column.x, y: top, width: column.width, height: Math.min(900 - top, r.y + r.height - top + 16 + extra) }, captureBeyondViewport: false })
    }

    // 1. THE PANE. One row under the sign-off, shut.
    await page.goto(`${boardUrl}?thread=${slug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector(row, { timeout: 30_000 })
    const toggle = `${row} > button`
    assert.equal(await page.$eval(`${row} [data-turn-changes-label]`, (el) => el.textContent), "Edited 2 files")
    assert.equal(await page.$eval(toggle, (el) => el.getAttribute("aria-expanded")), "false")
    assert.equal(await page.$(`${row} .frizz-diff`), null, "shut, it draws no cards")
    // The second run, the one that edited the resolver again, is behind the stretch's fold.
    assert.ok(await page.$(`${surface} [data-wake-divider="stretch-fold"]`), "the second run is folded")
    await inView(page, row)
    await shot("desktop-collapsed")

    // 2. OPEN: one card per file, in the order the turn first touched them, each shut.
    await page.click(toggle)
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} .frizz-diff`).length === 2, { timeout: 5000 }, row)
    await unfolded(page, row)
    const files = await page.$$eval(`${row} .frizz-diff-file button`, (els) => els.map((el) => el.getAttribute("title") ?? ""))
    assert.deepEqual(files.map((f) => f.replace(/^.*\/(src\/)/, "$1")), ["src/resolver.ts", "src/cache.ts"])
    assert.equal(await page.$$eval(`${row} [data-diff-edit]`, (els) => els.length), 0, "every card starts shut")
    await shot("desktop-expanded")

    // 3. The resolver's card holds BOTH its edits, from the two runs' two messages.
    await page.click(`${row} .frizz-diff-header button[aria-expanded="false"]`)
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [data-diff-edit]`).length === 2, { timeout: 5000 }, row)
    const [first, again] = await groups(page, row)
    assert.notEqual(first.split("@")[1], again.split("@")[1], "each edit is scoped to its own message")

    // A comment on the follow-up's `load` line, written in the list.
    const [againKey, againMsg] = again.split("@")
    const inList = `${row} [data-diff-edit="${againKey}"] [data-diff-row="4"] [data-diff-gutter]`
    await inView(page, inList)
    await page.click(inList)
    await page.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    await page.keyboard.type("Say why a miss loads.")
    if (shots) {
      const card = await box(page, `${row} .frizz-diff`)
      const editor = await box(page, "[data-comment-editor]")
      const x = card.x - 12
      await page.screenshot({ path: `${shots}/turn-changes-desktop-comment.png`, clip: { x, y: Math.min(card.y, editor.y) - 40, width: editor.x + editor.width + 12 - x, height: Math.max(card.y + card.height, editor.y + editor.height) - Math.min(card.y, editor.y) + 52 }, captureBeyondViewport: false })
    }
    await page.keyboard.press("Enter")
    await page.waitForSelector("[data-comment-editor]", { hidden: true, timeout: 5000 })
    const [written] = await stored(page)
    assert.equal(written.sourceId, againMsg)
    assert.equal(written.diff?.editKey, againKey)

    // 4. THE ORIGINAL CARD. Opening the fold draws the second run, whose digest and card open themselves for the
    // pending comment, its rows tinted: the comment names that card's message and edit.
    await page.click(`${surface} [data-wake-divider="stretch-fold"]`)
    const original = `${surface} [data-diff-edit="${againKey}"][data-diff-msg="${againMsg}"]:not([data-turn-changes] *)`
    await page.waitForSelector(`${original} [data-diff-row="4"][data-comment]`, { timeout: 5000 })
    await unfolded(page, surface)
    // The same line, commented on the original card: the same record but for its words.
    const onOriginal = `${original} [data-diff-row="4"] [data-diff-gutter]`
    await inView(page, onOriginal)
    await page.click(onOriginal)
    await page.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    await page.keyboard.type("The same line, from its own card.")
    await page.keyboard.press("Enter")
    let both: Stored[] = []
    for (let i = 0; i < 50 && both.length < 2; i++) {
      both = await stored(page)
      if (both.length < 2) await new Promise((r) => setTimeout(r, 100))
    }
    assert.equal(both.length, 2)
    const strip = ({ id: _id, text: _text, ...rest }: Stored) => rest
    assert.deepEqual(strip(both.find((c) => c.text.includes("own card"))!), strip(both.find((c) => c.text.includes("miss loads"))!), "a comment in the list is the original card's record")

    // …and every edit of both runs, the first run's two among them, is keyed in the list as its own card is.
    const runs = `${surface} [data-tool-activity]`
    // Opened by the DOM's own click: the transcript is still settling the rows the fold put in, and a
    // pointer aimed by a box read a moment earlier lands on another card's header.
    const openAll = (sel: string) => page.$$eval(sel, (els) => els.forEach((el) => (el as HTMLElement).click()))
    await openAll(`${row} .frizz-diff-header button[aria-expanded="false"]`)
    await openAll(`${runs} > button[aria-expanded="false"]`)
    await page.waitForSelector(`${runs} .frizz-diff`, { timeout: 5000 })
    await openAll(`${runs} .frizz-diff-header button[aria-expanded="false"]`)
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [data-diff-edit]`).length === 3, { timeout: 5000 }, runs)
    const listed = await groups(page, row)
    assert.equal(listed.length, 3)
    assert.deepEqual((await groups(page, runs)).sort(), listed.slice().sort(), "the same keys and messages in the list as on the cards in the runs")

    // 5. Every surface draws the row: the full-screen page and the drawer.
    for (const [url, scope] of [[`${boardUrl}/thread/${slug}`, surface], [`${boardUrl}/status/active?thread=${slug}`, `.frizz-sheet-panel ${surface}`]] as const) {
      await page.goto(url, { waitUntil: "networkidle2" })
      await page.waitForSelector(`${scope} [data-turn-changes]`, { timeout: 15_000 })
      assert.equal(await page.$eval(`${scope} [data-turn-changes-label]`, (el) => el.textContent), "Edited 2 files", url)
    }
    assert.deepEqual(errors, [])
  } catch (error) {
    // What the page showed when it failed, for whoever reads the run.
    if (shots) for (const [i, p] of (await browser.pages()).entries()) await p.screenshot({ path: `${shots}/turn-changes-failed-${process.pid}-${i}.png` }).catch(() => {})
    throw error
  } finally {
    await browser.close()
  }
})

test("an edit after prose in its message: a comment in the list stands where one on its card does", { skip: !baseUrl, timeout: 300_000 }, async () => {
  // Pullfrog on #263. `againone=1` makes the line of prose and the follow-up edit one message, so the edit's
  // card stands after prose in its own message. The card in the message measures that prose on the page
  // (DiffAnchor.at); the list measures it from the words (lib/turnChanges leadOffset). Before, the list wrote
  // no `at`, and its comment was sent after every comment on the message's prose.
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`) as Api
  const { slug, boardUrl } = await editingThread(api, " againone=1")
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page: Page = await browser.newPage()
    await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 2 })
    const errors: string[] = []
    await preparePage(page, errors)
    const surface = `[data-thread-surface="${slug}"]`
    const row = `${surface} [data-turn-changes]`
    await page.goto(`${boardUrl}?thread=${slug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector(row, { timeout: 30_000 })
    await page.click(`${row} > button`)
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} .frizz-diff`).length === 2, { timeout: 5000 }, row)
    await unfolded(page, row)
    await page.click(`${row} .frizz-diff-header button[aria-expanded="false"]`)
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [data-diff-edit]`).length === 2, { timeout: 5000 }, row)
    await unfolded(page, row)
    const [, again] = await groups(page, row)
    const [againKey, againMsg] = again.split("@")
    // The list's copy is told where its edit stands, from the words before it.
    assert.ok(Number(await page.$eval(`${row} [data-diff-edit="${againKey}"]`, (el) => el.getAttribute("data-diff-at"))) > 0, "the list's copy knows the prose before it")

    const inList = `${row} [data-diff-edit="${againKey}"] [data-diff-row="4"] [data-diff-gutter]`
    await inView(page, inList)
    await page.click(inList)
    await page.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    await page.keyboard.type("Say why a miss loads.")
    await page.keyboard.press("Enter")
    await page.waitForSelector("[data-comment-editor]", { hidden: true, timeout: 5000 })

    // The card in its message opens itself for the pending comment; the same line, commented there.
    const original = `${surface} [data-diff-edit="${againKey}"][data-diff-msg="${againMsg}"]:not([data-turn-changes] *)`
    await page.waitForSelector(`${original} [data-diff-row="4"][data-comment]`, { timeout: 5000 })
    await unfolded(page, surface)
    const onOriginal = `${original} [data-diff-row="4"] [data-diff-gutter]`
    await inView(page, onOriginal)
    await page.click(onOriginal)
    await page.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    await page.keyboard.type("The same line, from its own card.")
    await page.keyboard.press("Enter")
    let both: Stored[] = []
    for (let i = 0; i < 50 && both.length < 2; i++) {
      both = await stored(page)
      if (both.length < 2) await new Promise((r) => setTimeout(r, 100))
    }
    assert.equal(both.length, 2)
    const strip = ({ id: _id, text: _text, ...rest }: Stored) => rest
    const fromCard = strip(both.find((c) => c.text.includes("own card"))!)
    const fromList = strip(both.find((c) => c.text.includes("miss loads"))!)
    assert.ok((fromCard.diff?.at ?? 0) > 0, `the card measured the prose before it: ${JSON.stringify(fromCard.diff)}`)
    assert.deepEqual(fromList, fromCard, "the list's comment is the card's record, down to where the edit stands")
    assert.deepEqual(errors, [])
  } catch (error) {
    if (shots) for (const [i, p] of (await browser.pages()).entries()) await p.screenshot({ path: `${shots}/turn-changes-failed-${process.pid}-${i}.png` }).catch(() => {})
    throw error
  } finally {
    await browser.close()
  }
})

test("on a phone, the row opens onto the files and a tapped line takes a comment", { skip: !baseUrl, timeout: 240_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`) as Api
  const { slug, boardUrl } = await editingThread(api)
  if (shots) mkdirSync(shots, { recursive: true })
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page: Page = await browser.newPage()
    const errors: string[] = []
    await preparePage(page, errors)
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
    await page.goto(`${boardUrl}?thread=${slug}`, { waitUntil: "networkidle2" })
    const surface = `[data-thread-surface="${slug}"]`
    const row = `${surface} [data-turn-changes]`
    await page.waitForSelector(row, { visible: true, timeout: 30_000 })
    const cdp = await page.createCDPSession()
    const touch = async (at: { x: number; y: number }) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] })
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    }
    // Where an element can be touched, once the transcript has let it be scrolled there: a thread at rest
    // opens on the human's message and holds the scroller there for a moment (lib/openLanding).
    const reach = async (selector: string) => {
      for (let i = 0; i < 10; i++) {
        await page.$eval(selector, (el) => el.scrollIntoView({ block: "center" }))
        await new Promise((r) => setTimeout(r, 250))
        const at = await page.$eval(selector, (el) => {
          const r = el.getBoundingClientRect()
          const p = { x: r.x + Math.min(r.width / 2, 40), y: r.y + Math.min(r.height / 2, 10) }
          return { ...p, hit: el.contains(document.elementFromPoint(p.x, p.y)) }
        })
        if (at.hit) return at
      }
      throw new Error(`${selector} cannot be touched`)
    }
    const tap = async (selector: string) => touch(await reach(selector))
    const shot = async (name: string, below = 16) => {
      if (!shots) return
      await reach(row)
      const r = await box(page, row)
      const top = Math.max(0, r.y - 150)
      await page.screenshot({ path: `${shots}/turn-changes-phone-${name}.png`, clip: { x: 0, y: top, width: 390, height: Math.min(844 - top, r.y + r.height - top + below) }, captureBeyondViewport: false })
    }
    await shot("collapsed")
    await tap(`${row} > button`)
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} .frizz-diff`).length === 2, { timeout: 5000 }, row)
    await unfolded(page, row)
    await shot("expanded")
    await tap(`${row} .frizz-diff-header button[aria-expanded="false"]`)
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [data-diff-edit]`).length === 2, { timeout: 5000 }, row)
    await unfolded(page, row)
    const [, again] = await groups(page, row)
    const [againKey, againMsg] = again.split("@")
    await tap(`${row} [data-diff-edit="${againKey}"] [data-diff-row="4"] [data-diff-gutter]`)
    await page.waitForSelector("[data-comment-sheet] textarea", { visible: true, timeout: 5000 })
    await page.waitForFunction(() => { const el = document.querySelector("[data-comment-sheet]"); return el !== null && el.getAnimations({ subtree: true }).length === 0 }, { timeout: 5000 })
    await tap("[data-comment-sheet] textarea")
    await page.keyboard.type("Say why a miss loads.")
    if (shots) await page.screenshot({ path: `${shots}/turn-changes-phone-comment.png` })
    await tap("[data-comment-save]")
    await page.waitForSelector("[data-comment-sheet]", { hidden: true, timeout: 5000 })
    const [written] = await stored(page)
    assert.equal(written.sourceId, againMsg)
    assert.equal(written.diff?.editKey, againKey)
    assert.deepEqual(errors, [])
  } catch (error) {
    // What the page showed when it failed, for whoever reads the run.
    if (shots) for (const [i, p] of (await browser.pages()).entries()) await p.screenshot({ path: `${shots}/turn-changes-failed-${process.pid}-${i}.png` }).catch(() => {})
    throw error
  } finally {
    await browser.close()
  }
})

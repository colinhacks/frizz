import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import test from "node:test"

// NOTHING FOLDS UNDER THE READER'S EYE (ChatView, 2026-12-09). A steer sent from the tail of a live thread
// types past the stretch the reader is watching, and lib/stretchFolds folds a stretch the human typed past.
// Until this, the work on screen collapsed into a hairline above the steer the moment it was delivered. Now
// the rows that were in view stay drawn while the transcript is mounted, and a reload folds them, as a cold
// read should.
//
// Real server, real broker; the worker is the scripted one (scripts/scripted-claude.mjs), narrating a
// paragraph before each of its slow Bash calls, so the steer lands mid-turn at a tool boundary:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_FOLD_UNDER_READER_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
// FRIZZ_FOLD_UNDER_READER_E2E_SHOTS=<dir> also writes the moment after the steer lands.
const baseUrl = process.env.FRIZZ_FOLD_UNDER_READER_E2E_URL
const shots = process.env.FRIZZ_FOLD_UNDER_READER_E2E_SHOTS

type Page = import("puppeteer").Page
type Api = { query: (name: string, input?: unknown) => Promise<unknown>; mutate: (name: string, input?: unknown) => Promise<unknown>; waitForHealth: () => Promise<unknown> }

const STEER = "Also keep the old cache key working."

async function runningThread(api: Api): Promise<{ slug: string; boardUrl: string }> {
  await api.waitForHealth()
  const { slug } = await api.mutate("dispatch", { prompt: "[script ending=done paras=1 tools=14 toolms=2500 narrate=1 think=200 replythink=200 replyparas=1] Tidy the resolver", backend: "claude", model: "haiku", effort: "low" }) as { slug: string }
  const board = await api.query("board") as { projectSlug: string }
  return { slug, boardUrl: `${baseUrl}/project/${board.projectSlug}` }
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

/** The worker's message rows inside the transcript's view, by row key, and the steer's row once delivered. */
function readView(surface: string, steer: string) {
  const rows = Array.from(document.querySelectorAll<HTMLElement>(`${surface} [data-transcript-row-key]`))
  let scroller = rows[0]?.parentElement ?? null
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
  const view = scroller?.getBoundingClientRect()
  const message = (row: HTMLElement) => row.dataset.transcriptSourceId !== undefined && !row.dataset.transcriptRowKey!.startsWith("queued:")
  const inView = view ? rows.filter((row) => { const b = row.getBoundingClientRect(); return message(row) && b.height > 0 && b.bottom > view.top && b.top < view.bottom }) : []
  return {
    inView: inView.filter((row) => !row.innerText.includes(steer)).map((row) => row.dataset.transcriptRowKey!),
    mounted: rows.map((row) => row.dataset.transcriptRowKey!),
    delivered: rows.some((row) => message(row) && row.innerText.includes(steer)),
    folds: document.querySelectorAll(`${surface} [data-wake-divider="stretch-fold"]`).length,
  }
}

for (const surfaceCase of [
  { name: "desktop pane", viewport: { width: 1400, height: 760, deviceScaleFactor: 2 }, composer: (surface: string) => `${surface} [data-composer-box] textarea` },
  { name: "phone", viewport: { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true }, composer: () => "[data-phone-composer=bar] textarea" },
] as const) test(`${surfaceCase.name}: a steer from the tail of a live thread leaves the work on screen drawn, and a reload folds it`, { skip: !baseUrl, timeout: 180_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`) as Api
  const { slug, boardUrl } = await runningThread(api)
  if (shots) mkdirSync(shots, { recursive: true })
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page: Page = await browser.newPage()
    await page.setViewport(surfaceCase.viewport)
    const errors: string[] = []
    await preparePage(page, errors)
    const surface = `[data-thread-surface="${slug}"]`
    const view = () => page.evaluate(readView, surface, STEER)

    await page.goto(`${boardUrl}?thread=${slug}`, { waitUntil: "domcontentloaded" })
    // Enough of the worker's narration to overflow the pane, so some of the stretch is above the view.
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [data-transcript-source-id]`).length >= 12, { timeout: 60_000 }, surface)
    const before = await view()
    assert.equal(before.folds, 0, "the live stretch folds nothing")
    assert.ok(before.inView.length >= 3, `the reader has the work in view (${before.inView.length} rows)`)

    // The steer, through the prompt box, while a Bash call runs: it is handed over at the next tool boundary.
    await page.click(surfaceCase.composer(surface))
    await page.keyboard.type(STEER)
    // The phone's Return is a newline: its ↑ sends.
    if (surfaceCase.name === "phone") await page.tap("[data-phone-composer=bar] [data-phone-send]")
    else await page.keyboard.press("Enter")
    const seen = (await view()).inView
    await page.waitForFunction((sel, steer) => Array.from(document.querySelectorAll<HTMLElement>(`${sel} [data-transcript-row-key]`))
      .some((row) => row.dataset.transcriptSourceId !== undefined && !row.dataset.transcriptRowKey!.startsWith("queued:") && row.innerText.includes(steer)), { timeout: 20_000 }, surface, STEER)
    await new Promise((r) => setTimeout(r, 800))
    if (shots) await shotColumn(page, surface, `${shots}/after-steer-${surfaceCase.viewport.width}.png`)

    // Every row the reader had in view is still drawn.
    const after = await view()
    const gone = seen.filter((key) => !after.mounted.includes(key))
    assert.deepEqual(gone, [], "no row the reader was looking at folded away")
    // The rows above the view, which nobody was looking at, did fold.
    assert.ok(after.folds >= 1 || (await foldAbove(page, surface)), "the stretch's rows off screen folded behind a hairline")

    // A reload is a cold read: the typed-past stretch folds whole, behind its lead.
    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForFunction((sel, steer) => Array.from(document.querySelectorAll<HTMLElement>(`${sel} [data-transcript-row-key]`))
      .some((row) => row.innerText.includes(steer)), { timeout: 20_000 }, surface, STEER)
    await new Promise((r) => setTimeout(r, 800))
    const cold = await view()
    assert.ok(cold.folds >= 1, "the reload folds the typed-past stretch")
    assert.ok(seen.filter((key) => !cold.mounted.includes(key)).length >= seen.length - 1, "the rows held while mounted fold on the reload (all but the lead)")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

/** Scroll the transcript to its top and say whether a stretch hairline is drawn there. */
async function foldAbove(page: Page, surface: string): Promise<boolean> {
  for (let i = 0; i < 30; i++) {
    const found = await page.evaluate((sel) => {
      const row = document.querySelector<HTMLElement>(`${sel} [data-transcript-row-key]`)
      let scroller = row?.parentElement ?? null
      while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
      if (scroller) scroller.scrollTop = Math.max(0, scroller.scrollTop - 400)
      return document.querySelectorAll(`${sel} [data-wake-divider="stretch-fold"]`).length > 0
    }, surface)
    if (found) return true
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

async function shotColumn(page: Page, surface: string, path: string): Promise<void> {
  const column = await page.$eval(`${surface} [data-virtualized-transcript]`, (el) => {
    let scroller = el.parentElement
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
    const c = el.getBoundingClientRect()
    const s = (scroller ?? el).getBoundingClientRect()
    return { x: c.x, y: Math.max(0, s.y), width: c.width, height: Math.min(window.innerHeight, s.bottom) - Math.max(0, s.y) }
  })
  await page.screenshot({ path, clip: column, captureBeyondViewport: false })
}

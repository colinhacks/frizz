import assert from "node:assert/strict"
import test from "node:test"

// THE ARROW KEYS ON A REAL BOARD (lib/arrowNav.ts): projects · sidebar · thread as three columns. ↑ and ↓ walk
// the sidebar and open each row in the pane, → puts the caret in the thread's prompt box, Escape there lands
// back on the row, ← goes on to the project rail, and → on another project lands in that board's sidebar.
// Full screen, ← slides the sidebar in over the thread; with the rail hidden it opens the project menu.
// lib/arrowNav.test.ts holds the model's table; this drives the page that carries it out.
//
// Point it at a board URL on an isolated adhoc stack with two projects and a queue:
//   nub scripts/adhoc-stack.mjs --port=47735 --project=<repo a> --also-project=<repo b> > stack.log 2>&1
//   nub scripts/seed-console-bands.mjs --home=<home> --project=<a id>=<a dir> --project=<b id>=<b dir> --done=3,2
//   FRIZZ_ARROW_NAV_E2E_URL=http://127.0.0.1:47735/project/<a> nub run test packages/web/src/components/arrowNav.e2e.test.ts
const boardUrl = process.env.FRIZZ_ARROW_NAV_E2E_URL?.replace(/\/$/, "")

type Where = { column: string | null; tag: string | undefined; row: string | null; pane: string | null; search: string; path: string; menu: boolean; peek: boolean }

test("the arrows walk the projects, the sidebar and the thread", { skip: !boardUrl, timeout: 240_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 1440, height: 900 })
    const where = (): Promise<Where> => page.evaluate(() => {
      const active = document.activeElement
      return {
        column: active?.closest("[data-arrow-column]")?.getAttribute("data-arrow-column") ?? null,
        tag: active?.tagName,
        row: active?.closest("[data-sidebar-item]")?.getAttribute("data-sidebar-item") ?? null,
        pane: new URLSearchParams(location.search).get("thread") ?? location.pathname.match(/\/thread\/([^/?]+)/)?.[1] ?? null,
        search: location.search,
        path: location.pathname,
        menu: document.querySelector("[data-project-menu]") !== null,
        peek: document.querySelector("[data-pane-sidebar-peek]") !== null,
      }
    })
    // Each key, then the page settled into what it did: a wait on the outcome, never a fixed sleep.
    const press = async (key: Parameters<typeof page.keyboard.press>[0], until: (w: Where) => boolean, label: string) => {
      await page.keyboard.press(key)
      const deadline = Date.now() + 8_000
      let now = await where()
      while (!until(now) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        now = await where()
      }
      assert.ok(until(now), `${label}: ${JSON.stringify(now)}`)
      return now
    }
    const rows = () => page.evaluate(() => [...document.querySelectorAll('[data-arrow-nav="threads"]')].map((el) => el.closest("[data-sidebar-item]")?.getAttribute("data-sidebar-item")))

    await page.goto(boardUrl!, { waitUntil: "networkidle2" })
    await page.waitForSelector('[data-arrow-nav="threads"]', { timeout: 15_000 })
    const [first, second] = await rows()
    assert.ok(first && second, "the board has two rows")
    const history0 = await page.evaluate(() => history.length)

    // ↓ from the page at rest lands on the first row and opens it; ↓ again walks on, taking over its entry.
    await press("ArrowDown", (w) => w.row === first && w.pane === first, "↓ from rest")
    await press("ArrowDown", (w) => w.row === second && w.pane === second, "↓ to the second row")
    assert.equal(await page.evaluate(() => history.length), history0 + 1, "the walk is one history entry, not one a row")
    // Past the open bands' rows, a folded band's header is the stop; → unfolds it and ↓ goes on into its rows.
    let fold: string | null = null
    for (let i = 0; i < 30 && fold === null; i++) {
      await page.keyboard.press("ArrowDown")
      fold = await page.evaluate(() => document.activeElement?.closest("[data-arrow-fold]")?.getAttribute("data-band-header") ?? null)
    }
    assert.ok(fold, "↓ reaches a folded band's header")
    await press("ArrowRight", (w) => w.tag === "BUTTON", "→ unfolds the band")
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-expanded")), "true")
    const inBand = await press("ArrowDown", (w) => w.row !== null, "↓ into the unfolded band")
    assert.equal(inBand.pane, inBand.row, "its first row opens")
    // Back to the top: ↑ from the first row is the new-thread box, and ↓ in it, empty, is the first row again.
    await page.evaluate((slug) => (document.querySelector(`[data-sidebar-item="${slug}"] [data-arrow-nav]`) as HTMLElement).focus(), first)
    await press("ArrowUp", (w) => w.column === "threads" && w.tag === "TEXTAREA", "↑ to the new-thread box")
    await press("ArrowDown", (w) => w.row === first, "↓ out of the empty box")

    // → puts the caret in the thread's box, ← at index 0 and Escape land back on its row, ↑ in the empty box is the transcript.
    await press("ArrowRight", (w) => w.column === "thread" && w.tag === "TEXTAREA", "→ into the thread")
    await press("ArrowLeft", (w) => w.row === first, "← from the empty box returns to the row")
    await press("ArrowRight", (w) => w.column === "thread" && w.tag === "TEXTAREA", "→ back into the box")
    await page.keyboard.type("ab")
    await press("ArrowLeft", (w) => w.column === "thread" && w.tag === "TEXTAREA", "← inside a draft moves the caret")
    await page.keyboard.press("ArrowLeft")
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLTextAreaElement).selectionStart), 0)
    await press("ArrowLeft", (w) => w.row === first, "← at index 0 of a draft returns to the row")
    await press("ArrowRight", (w) => w.column === "thread" && w.tag === "TEXTAREA", "→ again")
    await page.keyboard.press("Delete")
    await page.keyboard.press("Delete")
    await press("Escape", (w) => w.row === first, "Esc back to the row")
    await press("ArrowRight", (w) => w.column === "thread" && w.tag === "TEXTAREA", "→ again for transcript")
    await press("ArrowUp", (w) => w.column === "thread" && w.tag === "DIV", "↑ from the empty box to the transcript")
    await press("ArrowLeft", (w) => w.row === first, "← from the transcript")

    // ← on to the rail, ↑ to the other project, → into its board, landing on its first row.
    const rail = await press("ArrowLeft", (w) => w.column === "projects", "← to the rail")
    const before = rail.path
    await press("ArrowUp", (w) => w.column === "projects", "↑ in the rail")
    assert.equal((await where()).path, before, "walking the rail opens no board")
    const landed = await press("ArrowRight", (w) => w.path !== before && w.column === "threads" && w.row !== null, "→ into another project")
    assert.equal(landed.pane, landed.row, "the row it lands on is open")

    // Full screen: ← slides the sidebar in, on the open row, and → takes the caret back into the thread.
    await page.goto(`${boardUrl}?thread=${encodeURIComponent(first)}`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-thread-chat-footer] textarea", { timeout: 15_000 })
    await press("ArrowRight", (w) => w.tag === "TEXTAREA", "→ into the box")
    await page.keyboard.down("Meta")
    await page.keyboard.press("Backslash")
    await page.keyboard.up("Meta")
    await page.waitForSelector('[data-pane-layout="folded"]')
    await press("ArrowUp", (w) => w.column === "thread" && w.tag === "DIV", "↑ to the transcript, full screen")
    await press("ArrowLeft", (w) => w.peek && w.row === first, "← slides the sidebar in")
    await press("ArrowRight", (w) => !w.peek && w.tag === "TEXTAREA", "→ back in, the sidebar away")

    // With the Questions row enabled:
    // 1) Rapidly tapping ↓ past Questions must land on the thread, never letting /questions overwrite it late.
    // 2) Clicking the transcript body of a non-first thread (or one whose band is folded) and hitting ←
    //    highlights THAT thread instead of jumping to Questions at the top.
    await page.evaluate(() => localStorage.setItem("frizz.prefs.v1", JSON.stringify({ questionsRow: true })))
    await page.goto(boardUrl!, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-questions-row]", { timeout: 15_000 })
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("ArrowDown")
    await new Promise((r) => setTimeout(r, 300))
    const afterRapid = await where()
    assert.equal(afterRapid.row, second, `rapid ↓ past Questions focuses second row: ${JSON.stringify(afterRapid)}`)
    assert.equal(afterRapid.pane, second, `rapid ↓ past Questions keeps second thread open: ${JSON.stringify(afterRapid)}`)
    await page.waitForSelector("[data-drawer-transcript-scroll]", { timeout: 15_000 })
    const pt = await page.$eval("[data-drawer-transcript-scroll]", (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x + 60, y: r.y + 60 }
    })
    await page.mouse.click(pt.x, pt.y)
    await press("ArrowLeft", (w) => w.row === second && w.pane === second, "← from clicked transcript lands on its own row")
    // Fold a band that holds an open thread, click the transcript, and hit ←: the band unfolds onto that thread.
    const hiddenSlug = await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-band-header="snoozed"], [data-band-header="done"]')
      if (!btn) return null
      if (btn.getAttribute("aria-expanded") === "false") btn.click()
      return btn.getAttribute("data-band-header")
    })
    if (hiddenSlug) {
      await page.waitForSelector(`[data-band-header="${hiddenSlug}"][aria-expanded="true"]`, { timeout: 5_000 })
      const foldedThread = await page.evaluate((band) => {
        const header = document.querySelector(`[data-band-header="${band}"]`)!
        const row = header.parentElement?.querySelector("[data-sidebar-item]")?.getAttribute("data-sidebar-item") ?? null
        ;(header as HTMLButtonElement).click()
        return row
      }, hiddenSlug)
      if (foldedThread) {
        await page.goto(`${boardUrl}?thread=${encodeURIComponent(foldedThread)}`, { waitUntil: "networkidle2" })
        await page.waitForSelector("[data-drawer-transcript-scroll]", { timeout: 15_000 })
        await page.mouse.click(pt.x, pt.y)
        await press("ArrowLeft", (w) => w.row === foldedThread && w.pane === foldedThread, "← from a folded band's thread unfolds it and lands on its row")
      }
    }

    // With the rail hidden, ← from the sidebar opens the project menu instead.
    await page.evaluate(() => localStorage.removeItem("frizz.prefs.v1"))
    await page.goto(`${boardUrl}?thread=${encodeURIComponent(first)}&projects=hidden`, { waitUntil: "networkidle2" })
    await page.waitForSelector('[data-arrow-nav="threads"]', { timeout: 15_000 })
    await press("ArrowLeft", (w) => w.row === first, "← from rest")
    await press("ArrowLeft", (w) => w.menu, "← opens the project menu")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

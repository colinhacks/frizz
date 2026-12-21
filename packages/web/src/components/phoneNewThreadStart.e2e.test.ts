import assert from "node:assert/strict"
import test from "node:test"

// STARTING A NEW THREAD ON A PHONE IS OPTIMISTIC AND RETURNS TO WHERE + WAS PRESSED.
//
// Driven against a real stack with a scripted Claude worker and a deliberate 1200ms dispatch RPC delay:
//   1. Tapping Start closes the new-thread page immediately (without waiting for /rpc/dispatch), bringing
//      the user back to the exact tab they pressed + from (Queue, Running, Snoozed).
//   2. While /rpc/dispatch is still in flight, the toast says "Starting thread…", the Running tab badge
//      bumps optimistically, and the Running tab renders a MobileStartingRow matching the real row.
//   3. When /rpc/dispatch resolves, the phone stays on the original tab (does NOT auto-open the thread)
//      and shows the "Thread started  Open" toast.
//   4. Tapping anywhere on the toast pill (including the "Thread started" text side) opens the new thread
//      immediately on the sent words.
//
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<throwaway-repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_PHONE_NEW_THREAD_START_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
const baseUrl = process.env.FRIZZ_PHONE_NEW_THREAD_START_E2E_URL

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

test("mobile Start closes immediately, stays on the original screen, shows optimistic Running row, and opens on toast tap", {
  skip: !baseUrl,
  timeout: 120_000,
}, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const board = (await api.query("board")) as { projectSlug: string }

  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(15_000)
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })

    // Hold /rpc/dispatch for 1200ms so optimistic close vs server reply are unambiguously separated.
    await page.setRequestInterception(true)
    let dispatchFinishedAt = 0
    page.on("request", async (req) => {
      if (req.method() === "POST" && req.url().includes("/rpc/dispatch")) await wait(1200)
      try { await req.continue() } catch {}
    })
    page.on("response", (res) => {
      if (res.request().method() === "POST" && res.url().includes("/rpc/dispatch")) dispatchFinishedAt = Date.now()
    })

    await page.goto(`${baseUrl}/project/${board.projectSlug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-new-thread]")

    const openComposerAndStart = async (prompt: string) => {
      await page.tap("[data-mobile-new-thread]")
      await page.waitForFunction(() => {
        const el = document.querySelector("[data-phone-new-thread] textarea")
        const dialog = el?.closest("[role=dialog]")
        return dialog && Math.round(dialog.getBoundingClientRect().top) === 0 && dialog.getAnimations({ subtree: false }).length === 0
      })
      await page.type("[data-phone-new-thread] textarea", prompt)
      dispatchFinishedAt = 0
      const startedAt = Date.now()
      await page.tap("[data-phone-start]")
      await page.waitForFunction(() => !document.querySelector("[data-phone-new-thread]"), { timeout: 2_000 })
      const closedAt = Date.now()
      return { startedAt, closedAt }
    }

    // 1. Start from Queue: closes immediately while dispatch is still in flight, stays on Queue, toast opens thread.
    const q = await openComposerAndStart("[script startms=1200 think=1200 ending=done paras=1] First phone task")
    assert.ok(q.closedAt - q.startedAt < 900, `new-thread page closed optimistically (${q.closedAt - q.startedAt}ms)`)
    assert.equal(dispatchFinishedAt, 0, "new-thread page finished closing BEFORE /rpc/dispatch returned")
    assert.equal(await page.$eval("[data-mobile-tab='queue']", (el) => el.getAttribute("aria-current")), "page", "returned to Queue tab")
    assert.equal(await page.$eval("[data-mobile-tab='running']", (el) => el.getAttribute("aria-label")), "Running, 1", "Running badge bumped optimistically")
    assert.match(await page.$eval("[data-toast]", (el) => el.textContent ?? ""), /Starting thread/)

    await page.waitForSelector("[data-toast-link]", { timeout: 10_000 })
    assert.ok(dispatchFinishedAt > 0, "toast link arrived after dispatch answered")
    assert.equal(await page.$("[data-thread-surface]"), null, "did not auto-open the new thread on mobile")
    assert.equal(await page.$eval("[data-mobile-tab='queue']", (el) => el.getAttribute("aria-current")), "page", "still on Queue tab")

    // Tap the LEFT ("Thread started") half of the toast pill — whole pill opens the thread.
    const pillLeft = await page.$eval("[data-toast]", (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x + 24, y: r.y + r.height / 2 }
    })
    await page.touchscreen.tap(pillLeft.x, pillLeft.y)
    await page.waitForSelector("[data-thread-surface]", { timeout: 5_000 })
    await page.waitForFunction(() => (document.querySelector("[data-thread-surface]")?.textContent ?? "").includes("First phone task"), { timeout: 5_000 })

    // Close thread back to board, switch to Running tab, and start a second thread from Running.
    await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
    await page.waitForFunction(() => !document.querySelector("[data-mobile-thread-back]")?.closest("[role='dialog']")?.getAnimations().some((a) => a.playState === "running"))
    await page.tap("[data-mobile-thread-back]")
    await page.waitForFunction(() => !document.querySelector("[data-thread-surface]"))
    await page.tap("[data-mobile-tab='running']")
    await page.waitForFunction(() => document.querySelector("[data-mobile-tab='running']")?.getAttribute("aria-current") === "page")

    const r = await openComposerAndStart("[script startms=1000 think=1000 ending=done paras=1] Second phone task")
    assert.ok(r.closedAt - r.startedAt < 900, `closed optimistically from Running (${r.closedAt - r.startedAt}ms)`)
    assert.equal(dispatchFinishedAt, 0, "closed before /rpc/dispatch returned on Running")
    assert.equal(await page.$eval("[data-mobile-tab='running']", (el) => el.getAttribute("aria-current")), "page", "returned to Running tab")
    assert.ok(await page.$("[data-mobile-starting-row]"), "MobileStartingRow renders optimistically on Running tab")

    await page.waitForSelector("[data-toast-link]", { timeout: 10_000 })
    await page.waitForFunction(() => !document.querySelector("[data-mobile-starting-row]"), { timeout: 5_000 })
    assert.equal(await page.$("[data-thread-surface]"), null, "stayed on Running tab after dispatch answered")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

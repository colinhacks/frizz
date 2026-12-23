import assert from "node:assert/strict"
import test from "node:test"
import type { CDPSession, Page } from "puppeteer"

// A SHEET ON A DESKTOP LEAVES THE PAGE UNDER IT ALONE (App.tsx's page lock).
//
// While any overlay is open the page must not scroll. Until 2026-11-10 every device locked it by pinning
// `body{position:fixed; top:-y}`, which re-laid-out the whole board and moved all of it into one new
// fixed-position compositor layer the instant Settings or a sheet opened. The maintainer saw the board
// under an open drawer go to plain background where the sidebar and the thread had been, and come back
// only when the drawer closed (2026-11-10). A desktop now locks with `overflow: hidden` on the body, which
// moves nothing; the phone keeps the pin, which iOS needs. This pins all three: the one-window pane board
// under Settings, a SCROLLED page under a thread sheet (in the DOM, on the compositor, and against the
// wheel), and the phone's pin as the control.
//
// Opt-in: it drives a real Frizz and Chrome. Against a disposable stack (the frizz-stack skill), with any
// thread on the board:
//
//   nub scripts/adhoc-stack.mjs --port=47731 --project=/abs/throwaway-repo \
//     --claude-bin=$PWD/scripts/scripted-claude.mjs > /tmp/stack.log 2>&1      # background
//   (dispatch one thread, e.g. "[script ending=question paras=6] Page lock", through scripts/lib/rpc-client.mjs)
//   FRIZZ_PAGE_LOCK_E2E_URL=http://127.0.0.1:47731/project/<slug> FRIZZ_PAGE_LOCK_E2E_SLUG=<thread slug> \
//     nub run test packages/web/src/components/pageLockUnderSheets.e2e.test.ts
const baseUrl = process.env.FRIZZ_PAGE_LOCK_E2E_URL
const slug = process.env.FRIZZ_PAGE_LOCK_E2E_SLUG

// adhoc-stack runs without the launcher supervisor; only its status probe is answered here.
async function stubSupervisorStatus(page: Page): Promise<void> {
  await page.setRequestInterception(true)
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/_frizz/control/status") {
      void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ protocol: 1, state: "ready", updateRestart: false }) })
    } else void request.continue()
  })
}

function bodyLock(page: Page): Promise<{ inline: string; computed: string; top: string; overflow: string; scrollY: number }> {
  return page.evaluate(() => ({
    inline: document.body.style.position,
    computed: getComputedStyle(document.body).position,
    top: document.body.style.top,
    overflow: document.body.style.overflow,
    scrollY: window.scrollY,
  }))
}

// Why the compositor put the element under `selector` on a layer of its own, read from the DevTools
// LayerTree: the board's pane column scrolls with the root on a page at rest, and the body pin turned it
// into `FixedPosition`. Empty when the element paints into an ancestor's layer.
async function compositingReasons(page: Page, cdp: CDPSession, selector: string): Promise<string[]> {
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 })
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector })
  assert.ok(nodeId, `${selector} is on the page`)
  const { node } = await cdp.send("DOM.describeNode", { nodeId })
  // A fresh tree: LayerTree reports the whole tree on every change, and the last report is the current one.
  let layers: { layerId: string; backendNodeId?: number }[] = []
  const onChange = (event: { layers?: typeof layers }) => { if (event.layers) layers = event.layers }
  cdp.on("LayerTree.layerTreeDidChange", onChange)
  await cdp.send("LayerTree.disable").catch(() => {})
  await cdp.send("LayerTree.enable")
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await new Promise((resolve) => setTimeout(resolve, 300))
  cdp.off("LayerTree.layerTreeDidChange", onChange)
  const layer = layers.find((l) => l.backendNodeId === node.backendNodeId)
  if (!layer) return []
  const { compositingReasonIds = [] } = await cdp.send("LayerTree.compositingReasons", { layerId: layer.layerId })
  return compositingReasonIds
}

test("a sheet on a desktop locks the page without moving it, scrolled or not; the phone still pins", {
  skip: !baseUrl || !slug,
  timeout: 120_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await stubSupervisorStatus(page)
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 1440, height: 900 })
    const cdp = await page.createCDPSession()
    await cdp.send("DOM.enable")

    // THE DESKTOP BOARD: the thread in its pane, one window tall, under Settings.
    await page.goto(`${baseUrl}?thread=${slug}`, { waitUntil: "domcontentloaded" })
    await page.waitForSelector("[data-pane-thread] [data-thread-surface]")
    const paneBefore = await page.$eval("[data-pane-thread]", (el) => el.getBoundingClientRect().toJSON())
    const reasonsBefore = await compositingReasons(page, cdp, "[data-pane-thread]")
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight), true, "the pane board is one window tall")

    await page.click('button[aria-label="Settings"]')
    await page.waitForSelector("[data-modal-surface]")
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.deepEqual(await bodyLock(page), { inline: "", computed: "static", top: "", overflow: "hidden", scrollY: 0 }, "Settings locked the page without pinning the body")
    assert.deepEqual(await page.$eval("[data-pane-thread]", (el) => el.getBoundingClientRect().toJSON()), paneBefore, "the pane did not move")
    const reasonsUnder = await compositingReasons(page, cdp, "[data-pane-thread]")
    assert.ok(!reasonsUnder.includes("FixedPosition"), `the pane stayed off the fixed-position path (was ${reasonsBefore.join(",")}, now ${reasonsUnder.join(",")})`)
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector("[data-modal-surface]") && document.body.style.overflow === "")

    // A SCROLLED PAGE UNDER A THREAD SHEET — the maintainer's case: a status list made taller than the
    // window, scrolled 600px, then the thread opened over it. Nothing under the sheet moves, nothing joins
    // the fixed-position path, the wheel does not scroll it, and closing leaves it where it was.
    await page.goto(`${baseUrl}/status/active`, { waitUntil: "domcontentloaded" })
    await page.waitForSelector("#workpane aside, aside")
    await page.evaluate(() => {
      const spacer = document.createElement("div")
      spacer.style.height = "2400px"
      spacer.dataset.pageLockSpacer = ""
      document.getElementById("workpane")?.append(spacer)
    })
    await page.evaluate(() => window.scrollTo(0, 600))
    await page.waitForFunction(() => window.scrollY === 600)
    const under = () => page.evaluate(() => ({
      sidebar: document.querySelector("aside")!.getBoundingClientRect().toJSON(),
      workpane: document.getElementById("workpane")!.getBoundingClientRect().toJSON(),
    }))
    const before = await under()
    const sidebarReasonsBefore = await compositingReasons(page, cdp, "aside")
    // Opened the way the app opens it, by the URL the router writes.
    await page.evaluate((thread) => {
      history.pushState(null, "", `${location.pathname}?thread=${thread}`)
      dispatchEvent(new PopStateEvent("popstate"))
    }, slug!)
    await page.waitForSelector(".frizz-sheet-panel [data-thread-surface]")
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.deepEqual(await bodyLock(page), { inline: "", computed: "static", top: "", overflow: "hidden", scrollY: 600 }, "the page holds its offset without a pin")
    assert.deepEqual(await under(), before, "the sidebar and the list did not move under the sheet")
    const sidebarReasonsUnder = await compositingReasons(page, cdp, "aside")
    assert.ok(!sidebarReasonsUnder.includes("FixedPosition"), `the sidebar stayed off the fixed-position path (was ${sidebarReasonsBefore.join(",")}, now ${sidebarReasonsUnder.join(",")})`)
    await page.mouse.move(300, 450)
    await page.mouse.wheel({ deltaY: 500 })
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal((await bodyLock(page)).scrollY, 600, "the wheel over the board does not scroll the page under the sheet")
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector(".frizz-sheet-panel") && document.body.style.overflow === "")
    assert.equal((await bodyLock(page)).scrollY, 600, "closing leaves the page where it was")
    assert.deepEqual(await under(), before)

    // THE PHONE, THE CONTROL: it keeps the pin, which iOS needs, at the page's offset, and hands the page back.
    const phone = await browser.newPage()
    await stubSupervisorStatus(phone)
    phone.on("pageerror", (error) => errors.push(String(error)))
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await phone.goto(baseUrl!, { waitUntil: "domcontentloaded" })
    // Its rows rise into place as the board arrives, and one pinned on its way up lands a few pixels off.
    await phone.waitForSelector("[data-mobile-board] [data-mobile-thread-row]")
    await phone.waitForFunction(() => !document.getAnimations().some((a) => a.effect instanceof KeyframeEffect && a.effect.target?.matches("[data-row-motion]")))
    await phone.evaluate(() => {
      const spacer = document.createElement("div")
      spacer.style.height = "2400px"
      document.querySelector("[data-mobile-board]")!.append(spacer)
    })
    await phone.evaluate(() => window.scrollTo(0, 300))
    await phone.waitForFunction(() => window.scrollY === 300)
    await phone.evaluate((thread) => {
      history.pushState(null, "", `${location.pathname}?thread=${thread}`)
      dispatchEvent(new PopStateEvent("popstate"))
    }, slug!)
    await phone.waitForFunction(() => document.body.style.position === "fixed", { timeout: 15_000 })
    // Pinned in fact, not only inline: the phone's thread is a modal Radix dialog, whose own scroll lock holds a
    // locked body `position: relative !important`, and the document is still scrolled under the pin.
    const pinned = await bodyLock(phone)
    assert.deepEqual({ inline: pinned.inline, computed: pinned.computed, top: pinned.top, overflow: pinned.overflow }, { inline: "fixed", computed: "fixed", top: "-300px", overflow: "" }, "the phone pins the page at its offset")
    // The document stays as tall and as scrolled as it was: collapsed, it had iOS Safari grow its toolbar back,
    // and resize the window, while the thread was still sliding in (lib/pageScrollLock holdDocumentHeight).
    assert.equal(pinned.scrollY, 300, "the document keeps its scroll under the pin")
    await phone.goBack()
    await phone.waitForFunction(() => document.body.style.position === "", { timeout: 15_000 })
    assert.equal((await bodyLock(phone)).scrollY, 300, "and hands it back where it was")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// THE PHONE'S SETTINGS SHEET PINS `#root`, NOT THE BODY, so the page can recede behind it
// (lib/settingsSheetMotion), and that pin is the page lock's own (lib/pageScrollLock pinPageRoot). Until
// 2026-12-01 it ran beside the lock: the page read as unlocked at offset 0 under it, so a row that moved
// above the reader while Settings was open moved the reader, and opened over a thread drawer it pinned the
// board at its top. Needs two or more threads on the board, so one row sits above the reader. Run it with
// the project rail on (the default): then `#root`'s first child is the rail's wrapper, not the page, and a
// pin that lifted the first child left the board at its top.
test("the phone's Settings sheet holds the page through the lock, over the board and over a drawer", {
  skip: !baseUrl || !slug,
  timeout: 120_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const phone = await browser.newPage()
    await stubSupervisorStatus(phone)
    const errors: string[] = []
    phone.on("pageerror", (error) => errors.push(String(error)))
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await phone.goto(baseUrl!, { waitUntil: "networkidle2" })
    await phone.waitForFunction(() => document.querySelectorAll("[data-mobile-board] [data-mobile-thread-row]").length >= 2)
    await phone.evaluate(() => {
      const spacer = document.createElement("div")
      spacer.style.height = "2400px"
      document.querySelector("[data-mobile-board]")!.append(spacer)
    })
    // Scrolled so the second row sits right under the header: the reader is on it, the first row above.
    const y = await phone.evaluate(() => {
      const rows = document.querySelectorAll("[data-mobile-board] [data-mobile-thread-row]")
      const header = document.querySelector("[data-mobile-board-header]")!.getBoundingClientRect().bottom
      return Math.round(rows[1]!.getBoundingClientRect().top + window.scrollY - header)
    })
    await phone.evaluate((top) => window.scrollTo(0, top), y)
    await phone.waitForFunction((top) => window.scrollY === top, {}, y)
    const second = () => phone.evaluate(() => document.querySelectorAll("[data-mobile-board] [data-mobile-thread-row]")[1]!.getBoundingClientRect().top)
    const readerTop = await second()
    const pin = () => phone.evaluate(() => ({
      root: document.getElementById("root")!.style.position,
      margin: document.querySelector<HTMLElement>("#root > [data-page-root]")!.style.marginTop,
      body: document.body.style.position,
      bodyTop: document.body.style.top,
      scrollY: window.scrollY,
    }))
    const settled = () => phone.waitForFunction(() => {
      const sheet = document.querySelector<HTMLElement>("[data-settings-sheet]")
      return sheet?.style.transform === "translateY(0%)" && sheet.getAnimations().length === 0
    })
    const done = async () => {
      await phone.click("[data-settings-done]")
      await phone.waitForFunction(() => !document.querySelector("[data-settings-sheet]"))
    }
    // A finger drawn up the screen from `from` to `to`, in real touch input.
    const cdp = await phone.createCDPSession()
    const swipeUp = async (from: number, to: number) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 195, y: from }] })
      for (let step = 1; step <= 8; step++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 195, y: from + ((to - from) * step) / 8 }] })
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      await phone.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)))
    }
    const listTop = () => phone.$eval("[data-settings-sheet] [data-scroll-view]", (el) => el.scrollTop)

    await phone.click("[data-mobile-settings]")
    await settled()
    // Its list scrolls once it has arrived, and not while it rises (lib/settingsSheetMotion).
    await phone.waitForFunction(() => getComputedStyle(document.querySelector("[data-settings-sheet] [data-scroll-view]")!).overflowY === "auto")
    // The root holds the offset, and App's lock is taken beneath it rather than skipped.
    assert.deepEqual(await pin(), { root: "fixed", margin: `-${y}px`, body: "fixed", bodyTop: `-${y}px`, scrollY: y })
    // Nor does a finger on the sheet's header scroll the document behind it, which has the height to (ui/ModalSurface).
    await swipeUp(48, 8)
    assert.equal((await pin()).scrollY, y, "the document holds still under the sheet's header")
    // The row above the reader grows while Settings is up, as a row arriving above it would push it.
    await phone.evaluate(() => {
      document.querySelector<HTMLElement>("[data-mobile-board] [data-mobile-thread-row]")!.style.marginTop = "80px"
    })
    // The black behind the receding page fills the screen, whatever the page's offset.
    const backdrop = await phone.evaluate(() => {
      const el = document.getElementById("root")!.previousElementSibling!
      const { top, bottom } = el.getBoundingClientRect()
      return { color: getComputedStyle(el).backgroundColor, top, bottom, screen: innerHeight }
    })
    assert.deepEqual(backdrop, { color: "rgb(0, 0, 0)", top: 0, bottom: backdrop.screen, screen: backdrop.screen })
    // And it shows around the page only, never through it: a list shorter than the screen ends partway down `#root`.
    const [ground, pageColor] = await phone.evaluate(() => [document.getElementById("root")!, document.body].map((el) => getComputedStyle(el).backgroundColor))
    assert.equal(ground, pageColor, "the receding page paints its own background")
    await done()
    assert.equal(await second(), readerTop, "closing lands where the reader's row went")
    assert.equal((await pin()).scrollY, y + 80)
    await phone.evaluate(() => {
      document.querySelector<HTMLElement>("[data-mobile-board] [data-mobile-thread-row]")!.style.marginTop = ""
    })
    await phone.evaluate((top) => window.scrollTo(0, top), y)
    await phone.waitForFunction((top) => window.scrollY === top, {}, y)

    // Search opens on its field, whose keyboard has iOS scroll a page that can: the document has let its height go,
    // and closing it still lands on the reader's row.
    await phone.click("[data-mobile-search]")
    await phone.waitForFunction(() => document.activeElement?.matches("[data-modal-surface] input"))
    await phone.waitForFunction(() => document.body.style.position === "fixed")
    assert.deepEqual(await phone.evaluate(() => [document.documentElement.scrollHeight <= innerHeight, window.scrollY]), [true, 0], "nothing is left to scroll behind a field")
    await phone.click("[data-palette-close]")
    await phone.waitForFunction(() => document.body.style.position === "" && !document.querySelector("[data-modal-surface]"))
    assert.equal(await second(), readerTop, "closing search lands on the reader's row")
    // The field that held the keyboard for search is put away on a timer (lib/focusInTap holdKeyboard).
    await phone.waitForFunction(() => !document.querySelector("[data-keyboard-hold]"))

    // Over a thread drawer the board must stay at the drawer lock's offset.
    await phone.evaluate((thread) => {
      history.pushState(null, "", `${location.pathname}?thread=${thread}`)
      dispatchEvent(new PopStateEvent("popstate"))
    }, slug!)
    await phone.waitForFunction(() => document.body.style.position === "fixed", { timeout: 15_000 })
    await phone.evaluate(async () => {
      // The app's own store instance: after an edit Vite serves the module under the `?t=` the app imported.
      const url = performance.getEntriesByType("resource").map((e) => e.name).find((name) => /\/src\/store\.ts/.test(name)) ?? "/src/store.ts"
      ;(await import(/* @vite-ignore */ url)).store.showSettings = true
    })
    await settled()
    assert.equal((await pin()).margin, `-${y}px`, "the board behind Settings stays at its locked offset")
    // Its list scrolls under a finger: the drawer's own lock, with Settings holding none, cancelled every touch here.
    await phone.waitForFunction(() => getComputedStyle(document.querySelector("[data-settings-sheet] [data-scroll-view]")!).overflowY === "auto")
    await swipeUp(700, 400)
    assert.ok((await listTop()) > 0, "Settings scrolls over a thread")
    await done()
    assert.deepEqual(await pin(), { root: "", margin: "", body: "fixed", bodyTop: `-${y}px`, scrollY: y }, "the drawer's lock keeps the page")
    await phone.goBack()
    await phone.waitForFunction(() => document.body.style.position === "", { timeout: 15_000 })
    assert.equal((await pin()).scrollY, y)
    assert.equal(await second(), readerTop)

    // Under reduced motion the sheet fades in where it rests, so its list scrolls from the first frame it is drawn.
    await phone.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
    const firstOverflow = await phone.evaluate(async () => {
      document.querySelector<HTMLElement>("[data-mobile-settings]")!.click()
      for (;;) {
        await new Promise((resolve) => requestAnimationFrame(resolve))
        const list = document.querySelector("[data-settings-sheet] [data-scroll-view]")
        if (list) return getComputedStyle(list).overflowY
      }
    })
    assert.equal(firstOverflow, "auto", "a sheet that does not move scrolls at once")
    await done()

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

import assert from "node:assert/strict"
import test from "node:test"

// The phone thread header's ← is the platform's Back (MobileThreadHeader): it pops when the router
// pushed the thread's entry and closes to the board when the thread arrived by a cold link. Real server,
// real board, real history — each section below is a route that once left a dead or looping Back.
//
// An isolated adhoc-stack seeded by scripts/seed-done-thread.mjs. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port>        (prints the board url and the sandbox HOME)
//   nub scripts/seed-done-thread.mjs --home=<HOME> --port=<port>
//   FRIZZ_MOBILE_THREAD_BACK_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
const url = process.env.FRIZZ_MOBILE_THREAD_BACK_E2E_URL
const recordingDir = process.env.FRIZZ_MOBILE_THREAD_BACK_RECORD_DIR

test("mobile thread Back returns direct/reloaded links to their project and pops live navigation", { skip: !url, timeout: 240_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", error => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const boardPath = new URL(url!).pathname
    const threadUrl = `${url}?thread=open-thread`
    const outside = "data:text/html,<h1>Outside Frizz</h1>"
    const waitForThread = async (slug = "open-thread") => {
      await page.waitForFunction(s => new URLSearchParams(location.search).get("thread") === s, {}, slug)
      await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
      await page.waitForFunction(() => {
        const panel = document.querySelector("[data-mobile-thread-back]")?.closest("[role='dialog']")
        // The Back arrow enters the viewport before the right-edge actions button. Wait for the
        // entire drawer transition, not just the first control becoming hit-testable.
        if (!panel || panel.getAnimations().some(animation => animation.playState === "running")) return false
        return ["[data-mobile-thread-back]", "[data-mobile-thread-more]"].every(selector => {
          const button = document.querySelector(selector)
          if (!button) return false
          const r = button.getBoundingClientRect()
          return r.left >= 0 && r.right <= innerWidth
            && !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(selector)
        })
      })
    }
    const backToBoard = async () => {
      await page.click("[data-mobile-thread-back]")
      await page.waitForFunction(path => location.pathname === path && location.search === "" && !document.querySelector("[data-mobile-thread-back]"), {}, boardPath)
      assert.ok(await page.$("[data-mobile-board]"))
    }
    // The seed's open thread rests in the Queue, on the board's own address. (The done one is in the Working
    // tab's Done list, the board's address too, which the second test walks.)
    const openFromBoard = async () => {
      await page.click('[data-mobile-tab="queue"]')
      await page.waitForSelector('[data-mobile-thread-row="open-thread"]')
      await page.click('[data-mobile-thread-row="open-thread"]')
      await waitForThread()
    }
    // Back from the board leaves Frizz: there is no second board entry (or a dead same-URL one) under it.
    const backLeavesFrizz = async () => {
      await page.goBack({ waitUntil: "load" })
      assert.equal(page.url(), outside)
    }
    const historyLength = () => page.evaluate(() => history.length)

    // No Frizz entry underneath: a notification/bookmark arriving from another site.
    await page.goto(outside)
    await page.goto(threadUrl, { waitUntil: "networkidle2" })
    await waitForThread()
    await backToBoard()
    // The projects list is the board's Projects tab, on the board's own address.
    await page.click('[data-mobile-tab="projects"]')
    await page.waitForSelector("[data-mobile-project-current]")
    assert.equal(new URL(page.url()).pathname, boardPath)

    // A live push pops, rather than rewriting a second board entry into the history stack.
    await page.goto(outside)
    await page.goto(url!, { waitUntil: "networkidle2" })
    await openFromBoard()
    await backToBoard()
    await backLeavesFrizz()

    // A plain reload on a thread opened from the board: the entry under it is still ours, so ← pops.
    await page.goto(url!, { waitUntil: "networkidle2" })
    await openFromBoard()
    await page.reload({ waitUntil: "networkidle2" })
    await waitForThread()
    await backToBoard()
    await backLeavesFrizz()

    // A sheet's same-URL entry survives reload, but its UI does not. The new document steps off it at
    // boot, so ← lands on the board rather than popping onto the same thread, and Back then leaves.
    await page.goto(url!, { waitUntil: "networkidle2" })
    await openFromBoard()
    await page.click("[data-mobile-thread-more]")
    await page.waitForFunction(() => history.state?.frizzLayer)
    await page.reload({ waitUntil: "networkidle2" })
    await waitForThread()
    await page.waitForFunction(() => !history.state?.frizzLayer)
    const recorder = recordingDir ? await page.screencast({ path: `${recordingDir}/fixed-back.webm` }) : undefined
    try {
      if (recorder) await new Promise(resolve => setTimeout(resolve, 800))
      await backToBoard()
      if (recorder) {
        await new Promise(resolve => setTimeout(resolve, 800))
        await page.screenshot({ path: `${recordingDir}/fixed-board.png` })
      }
    } finally {
      await recorder?.stop()
    }
    await backLeavesFrizz()

    // Stacked layers (a reader over a reader) leave one entry each; every stale one is stepped off.
    await page.goto(url!, { waitUntil: "networkidle2" })
    await openFromBoard()
    await page.evaluate(() => {
      // Tokens a previous document minted: below this one's clock-seeded counter (lib/backDismiss).
      history.pushState({ ...history.state, frizzLayer: 1 }, "")
      history.pushState({ ...history.state, frizzLayer: 2 }, "")
    })
    await page.reload({ waitUntil: "networkidle2" })
    await waitForThread()
    await page.waitForFunction(() => !history.state?.frizzLayer)
    await backToBoard()
    await backLeavesFrizz()

    // A LATERAL move — a thread link followed from inside another thread. The one-drawer policy
    // replaces the first thread, and Back to it used to find it gone, push the second thread's URL back,
    // and flip between the two forever (history 5→6→7→8). The link is the delegated thread-link
    // interceptor's (lib/thread-links), the same path a `[…](/thread/<slug>)` in a transcript takes.
    await page.goto(url!, { waitUntil: "networkidle2" })
    await openFromBoard()
    await page.evaluate(href => {
      const a = document.createElement("a")
      a.href = href
      a.textContent = "the done thread"
      a.setAttribute("data-e2e-thread-link", "")
      document.querySelector("[data-mobile-thread-back]")!.closest("[role='dialog']")!.append(a)
    }, `${boardPath}/thread/done-thread`)
    await page.click("[data-e2e-thread-link]")
    await waitForThread("done-thread")
    const lateralLength = await historyLength()
    await page.click("[data-mobile-thread-back]")
    await waitForThread("open-thread")
    assert.equal(await historyLength(), lateralLength, "← popped back to the first thread; it pushed nothing")
    await backToBoard()
    assert.equal(await historyLength(), lateralLength)
    await backLeavesFrizz()

    // THE SAME MOVE FROM A LAYER OVER THE THREAD — a reader, a reader over a reader, the actions sheet. Each
    // pushed an entry of its own, and the second thread's was pushed on top before the layer could take it
    // off. A Back that stopped on one did nothing visible, whichever Back it was: the browser's own (an
    // edge swipe, Android's button) as much as the ←. See lib/backDismiss `stepOffStaleLayerEntries`.
    const click = (html: string) => page.evaluate(html => {
      const host = document.createElement("div")
      host.innerHTML = html
      const el = host.firstElementChild as HTMLElement
      document.querySelector("[data-mobile-thread-back]")!.closest("[role='dialog']")!.append(el)
      el.click()
      el.remove()
    }, html)
    const entry = () => page.evaluate(() => (history.state as { frizzLayer?: number } | null)?.frizzLayer)
    const opensLayer = async (open: () => Promise<void>) => {
      const before = await entry()
      await open()
      await page.waitForFunction(before => (history.state?.frizzLayer ?? 0) > (before ?? 0), {}, before)
    }
    const reader = (name: string) => opensLayer(() => click(`<button data-local-path="/tmp/${name}.md">${name}</button>`))
    const sheet = () => opensLayer(() => page.click("[data-mobile-thread-more]"))
    const layers: [string, (() => Promise<void>)[]][] = [
      ["a reader", [() => reader("one")]],
      ["a reader over a reader", [() => reader("one"), () => reader("two")]],
      ["the actions sheet", [sheet]],
    ]
    const toFirstThread = async (how: string) => {
      await waitForThread()
      await page.waitForFunction(() => !history.state?.frizzLayer, { timeout: 5_000 })
        .catch(() => assert.fail(`${how}: Back stopped on a layer's entry`))
    }
    for (const [how, opens] of layers) {
      await page.goto(outside)
      await page.goto(url!, { waitUntil: "networkidle2" })
      await openFromBoard()
      for (const open of opens) await open()
      await click(`<a href="${boardPath}/thread/done-thread">the done thread</a>`)
      await waitForThread("done-thread")
      await page.goBack()
      await toFirstThread(how)
      // Forward passes the layer's entry too, onto the thread it went to.
      await page.goForward()
      await waitForThread("done-thread")
      await page.click("[data-mobile-thread-back]")
      await toFirstThread(`${how}, by the ←`)
      await backToBoard()
      await backLeavesFrizz()
    }

    // Back closes a reader, and Forward returns to its entry with no reader to own it. The page stays on
    // the thread's own, so the next ← leaves it.
    await page.goto(url!, { waitUntil: "networkidle2" })
    await openFromBoard()
    await reader("one")
    await page.goBack()
    await page.waitForFunction(() => !history.state?.frizzLayer)
    await page.evaluate(() => history.forward())
    await toFirstThread("Forward onto a closed reader")
    await backToBoard()
    await backLeavesFrizz()

    // A cold link's thread: its ← replaces the thread's OWN entry with the board, never the reader's over
    // it, which would leave the thread under the board for the next Back to reopen.
    await page.goto(outside)
    await page.goto(threadUrl, { waitUntil: "networkidle2" })
    await waitForThread()
    await reader("one")
    await click(`<a href="${boardPath}/thread/done-thread">the done thread</a>`)
    await waitForThread("done-thread")
    await page.goBack()
    await toFirstThread("a cold link")
    await backToBoard()
    await backLeavesFrizz()

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// The Working tab's Done list is a segment of its switch, not a page of its own (`/status/archived` was, until
// 2026-12-02): a thread opened from it comes back on it, Back writes nothing for the switch, and the old
// address still lands there.
test("a thread opened from the Working tab's Done list comes back on Done, however the page was reached", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", error => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const boardPath = new URL(url!).pathname
    const entry = () => page.evaluate(() => (history.state as { idx?: number } | null)?.idx ?? -1)
    const onDone = (how: string) => page.waitForFunction(path => location.pathname === path
      && document.querySelector('[data-mobile-tab="working"]')?.getAttribute("aria-current") === "page"
      && document.querySelector('[data-mobile-working-view="done"]')?.getAttribute("aria-checked") === "true"
      && document.querySelector('[data-mobile-board-list="working:done"] [data-mobile-thread-row="done-thread"]') !== null, { timeout: 10_000 }, boardPath)
      .catch(() => assert.fail(`${how}: not on the board's Working tab with Done picked`))
    const openDoneThread = async () => {
      await page.$eval('[data-mobile-thread-row="done-thread"]', el => el.scrollIntoView({ block: "center" }))
      await page.click('[data-mobile-thread-row="done-thread"]')
      await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
    }
    const back = async (idx: number, how: string) => {
      await page.click("[data-mobile-thread-back]")
      await page.waitForFunction(() => location.search === "" && !document.querySelector("[data-mobile-thread-back]"))
      await onDone(how)
      assert.equal(await entry(), idx, `${how}: the entry ← landed on`)
    }

    await page.goto(url!, { waitUntil: "networkidle2" })
    await page.click('[data-mobile-tab="working"]')
    await page.click('[data-mobile-working-view="done"]')
    await onDone("picked from the switch")
    assert.equal(await entry(), 0, "the switch writes no history entry")

    // ← from the thread pops to the board's own entry, Done still picked.
    await openDoneThread()
    await back(0, "a done thread's ←")

    // A reload under the thread mounts a new board, which finds Done in the entry's memory.
    await openDoneThread()
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
    await back(0, "← after a reload on the thread")

    // A reload of the board keeps Done; picking another list and reloading keeps that one.
    await page.reload({ waitUntil: "networkidle2" })
    await onDone("a reload of the board")
    await page.click('[data-mobile-working-view="running"]')
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForFunction(() => document.querySelector('[data-mobile-working-view="running"]')?.getAttribute("aria-checked") === "true", { timeout: 10_000 })
      .catch(() => assert.fail("a reload after picking Running did not keep Running"))

    // The old Done address: a cold link lands on Working with Done picked, and the address is the board's.
    await page.goto(`${url}/status/archived`, { waitUntil: "networkidle2" })
    await onDone("a cold link to /status/archived")
    assert.equal(await page.$("[data-mobile-status-back]"), null, "no ← in the header: Done is not a page")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

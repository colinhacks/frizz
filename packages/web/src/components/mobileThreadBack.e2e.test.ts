import assert from "node:assert/strict"
import test from "node:test"
import type { ThreadSnooze } from "@frizz/shared"

// The phone thread header's ← is the platform's Back (MobileThreadHeader): it pops when the router
// pushed the thread's entry and closes to the board when the thread arrived by a cold link. Real server,
// real board, real history — each section below is a route that once left a dead or looping Back.
//
// An isolated adhoc-stack seeded by scripts/seed-done-thread.mjs. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port>        (prints the board url and the sandbox HOME)
//   nub scripts/seed-done-thread.mjs --home=<HOME> --port=<port>
//   FRIZZ_MOBILE_THREAD_BACK_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
// The All projects case reads the same stack's /console, which lists a project once its board has been
// opened (any RPC to it, or a visit).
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
    // The seed's open thread rests in the Queue, on the board's own address. (The done one is on the Done
    // tab, the board's address too, which the second test walks.)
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
    // The header's ‹ then opens the Projects page, this board checked, and Back returns to the board ←
    // landed on.
    // The gear stays where it was: both pages draw PhoneSettingsButton in a row padded alike, and #175
    // moved the board's 3px without the Projects page's.
    const gearRect = () => page.$eval("[data-mobile-settings]", el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height] })
    const boardGear = await gearRect()
    await page.click("[data-mobile-projects]")
    await page.waitForSelector("[data-mobile-projects-page] [data-mobile-project-current]")
    assert.equal(new URL(page.url()).pathname, "/")
    assert.deepEqual(await gearRect(), boardGear)
    await page.goBack()
    await page.waitForFunction(path => location.pathname === path && document.querySelector("[data-mobile-board]") !== null, {}, boardPath)

    // A live push pops, rather than rewriting a second board entry into the history stack.
    await page.goto(outside)
    await page.goto(url!, { waitUntil: "networkidle2" })
    await openFromBoard()
    await backToBoard()
    await backLeavesFrizz()

    // A swipe in from the edge is a Back the browser has drawn itself (lib/swipedBack). The router starts the
    // drawer's exit ahead of every other listener, and it is off the screen at once all the same.
    await page.goto(url!, { waitUntil: "networkidle2" })
    const drawerAfterBack = async (swiped: boolean) => {
      await openFromBoard()
      return page.evaluate((swiped) => new Promise<number>((resolve) => {
        const panel = document.querySelector("[data-mobile-thread-back]")!.closest("[role='dialog']")!
        const flag = Object.getOwnPropertyDescriptor(PopStateEvent.prototype, "hasUAVisualTransition")!
        Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", { configurable: true, get: () => swiped })
        addEventListener("popstate", () => setTimeout(() => {
          Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", flag)
          resolve(panel.isConnected ? panel.getBoundingClientRect().left / innerWidth : 1)
        }, 70), { once: true })
        history.back()
      }), swiped)
    }
    assert.equal(await drawerAfterBack(true), 1, "a swiped Back leaves no drawer to slide away")
    await page.waitForFunction(() => !document.querySelector("[data-mobile-thread-back]"))
    assert.ok(await drawerAfterBack(false) < 1, "and any other Back slides it out")
    await page.waitForFunction(() => !document.querySelector("[data-mobile-thread-back]"))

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

// The Done list is a tab of the bar, not a page of its own (`/status/archived` was, until 2026-12-02): a
// thread opened from it comes back on it, picking the tab writes no history entry, and the old address still
// lands there.
test("a thread opened from the Done tab comes back on Done, however the page was reached", { skip: !url, timeout: 120_000 }, async () => {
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
      && document.querySelector('[data-mobile-tab="done"]')?.getAttribute("aria-current") === "page"
      && document.querySelector('[data-mobile-board-list="done"] [data-mobile-thread-row="done-thread"]') !== null, { timeout: 10_000 }, boardPath)
      .catch(() => assert.fail(`${how}: not on the board's Done tab`))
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
    await page.click('[data-mobile-tab="done"]')
    await onDone("picked from the bar")
    assert.equal(await entry(), 0, "a tab writes no history entry")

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
    await page.click('[data-mobile-tab="running"]')
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForFunction(() => document.querySelector('[data-mobile-tab="running"]')?.getAttribute("aria-current") === "page", { timeout: 10_000 })
      .catch(() => assert.fail("a reload after picking Running did not keep Running"))

    // The old Done address: a cold link lands on the Done tab, and the address is the board's.
    await page.goto(`${url}/status/archived`, { waitUntil: "networkidle2" })
    await onDone("a cold link to /status/archived")
    assert.equal(await page.$("[data-mobile-status-back]"), null, "no ← in the header: Done is not a page")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// ALL PROJECTS (the Console): Back from a thread opened off one of its lists stays Back. It reopened the
// thread a second later (2026-12-03): the Console's render is the slowest, so Back often landed before
// the opening `?thread=` had rendered. The router folded the two into one render of the address the page
// already showed, which applied nothing, and the store kept the thread open; the next store write then
// pushed its `?thread=` back. Both the browser's Back and the ←, at once and once the thread has drawn.
// The Console lists every project the server has open, so the stack's board must have been opened once.
test("On All projects, Back from a thread opened off a list stays on the list", { skip: !url, timeout: 180_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", error => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const consoleUrl = `${new URL(url!).origin}/console`
    const lists = [["the Queue", "queue"], ["the Done list", "done"]] as const
    const backs = [
      ["Back", () => page.goBack()],
      ["the ←", () => page.click("[data-mobile-thread-back]")],
    ] as const
    for (const [list, tab] of lists) {
      for (const [how, back] of backs) {
        for (const settled of [false, true]) {
          const name = `${how} from a thread off ${list}${settled ? ", once it has drawn" : ", at once"}`
          await page.goto(consoleUrl, { waitUntil: "networkidle2" })
          await page.click(`[data-mobile-tab="${tab}"]`)
          const row = await page.waitForSelector(`[data-mobile-board-list="${tab}"] [data-mobile-thread-row]`)
          const listAddress = await page.evaluate(() => location.pathname)
          await row!.click()
          await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
          if (settled) await new Promise(resolve => setTimeout(resolve, 1_500))
          await back()
          // The reopen came a second after Back; three is past it.
          await new Promise(resolve => setTimeout(resolve, 3_000))
          const now = await page.evaluate(() => ({
            path: location.pathname,
            thread: new URLSearchParams(location.search).get("thread"),
            open: !!document.querySelector("[data-mobile-thread-back]"),
            board: !!document.querySelector("[data-mobile-board]"),
            tab: document.querySelector<HTMLElement>('[data-mobile-tab][aria-current="page"]')?.dataset.mobileTab ?? null,
          }))
          assert.deepEqual(now, { path: listAddress, thread: null, open: false, board: true, tab }, name)
        }
      }
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A LINK TO THE PAGE ON SCREEN, followed before the thread just opened has rendered its `?thread=` (the
// rail's All projects square, clicked right after a row, here in one task so the two always fold). The
// router folds both into one render of the address the page already showed, which applies nothing. The
// store kept the thread open over a board whose address had closed it, and the store → URL sync stayed
// held on the `?thread=` that never rendered: the next thread opened wrote no address, so Back left the
// board instead of closing it (2026-12-03). The desktop's pane, where the rail is.
test("On All projects, a link to the board on screen folded into a thread's opening leaves the board in step with its address", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", error => errors.push(String(error)))
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(`${new URL(url!).origin}/console`, { waitUntil: "networkidle2" })
    const row = await page.waitForSelector('[data-sidebar-item$="~open-thread"]')
    const key = await row!.evaluate(el => el.getAttribute("data-sidebar-item")!)
    await page.waitForSelector("[data-rail-console]")
    const now = () => page.evaluate(() => ({
      address: location.pathname + location.search,
      pane: document.querySelector("[data-thread-surface]")?.getAttribute("data-thread-surface") ?? null,
      entries: history.length,
    }))
    const settle = () => new Promise(resolve => setTimeout(resolve, 1_500))
    // The thread's push is one entry; the rail's link, to the address React last drew, replaces it.
    const start = await now()

    const folded = await page.evaluate(key => new Promise<string>(resolve => {
      const r = document.querySelector(`[data-sidebar-item="${key}"]`)!.getBoundingClientRect()
      ;(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) as HTMLElement).click()
      // The store notifies the sync a microtask late, and the sync's push renders a task later still.
      queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => {
        const opened = location.search
        document.querySelector<HTMLElement>("[data-rail-console]")!.click()
        resolve(opened)
      })))
    }), key)
    assert.equal(new URLSearchParams(folded).get("thread"), key, "the rail was clicked after the thread's push, before its render")
    await settle()
    assert.deepEqual(await now(), { address: "/console", pane: null, entries: start.entries + 1 }, "the board the address names, with no thread over it")

    await page.click(`[data-sidebar-item="${key}"]`)
    await page.waitForFunction(key => new URLSearchParams(location.search).get("thread") === key, { timeout: 5_000 }, key)
      .catch(() => assert.fail("the thread opened next wrote no address"))
    await page.goBack()
    await settle()
    assert.deepEqual(await now(), { address: "/console", pane: null, entries: start.entries + 2 }, "Back closed the thread and stayed on the board")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// THE TRIAGE LOOP (lib/mobileTriage `leaveFiledThread`): Done opens the next thread that needs you in the
// filed thread's own history entry, so Back from it goes where Back from the first thread would have, in one
// step, and never to a thread already done. From the board the loop popped back to the board and pushed the
// next thread, which iOS pictured under an edge swipe as the filed thread; from a link it popped onto that
// first thread, done, every time (2026-12-03). The done thread is reopened for the loop's second turn.
test("Done on a phone opens the next thread in place, so one Back leaves the loop", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const origin = new URL(url!).origin
  const headers = { origin, "content-type": "application/json" }
  const setState = async (slug: string, state: "open" | "archived") => {
    const res = await fetch(`${origin}/_frizz/rpc/setThreadState`, { method: "POST", headers, body: JSON.stringify({ slug, state }) })
    assert.equal(res.status, 200, `setThreadState ${slug} ${state}`)
  }
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", error => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const boardPath = new URL(url!).pathname
    const outside = "data:text/html,<h1>Outside Frizz</h1>"
    const pushes = () => page.evaluate(() => (window as unknown as { __pushes: string[] }).__pushes.splice(0))
    await page.evaluateOnNewDocument(() => {
      const w = window as unknown as { __pushes: string[] }
      w.__pushes = []
      const push = history.pushState.bind(history)
      history.pushState = (state, title, href) => {
        w.__pushes.push(String(href ?? ""))
        push(state, title, href)
      }
    })
    // On the thread, its drawer done sliding in (the one before it gone) and its Done under the finger.
    const onThread = (slug: string) => page.waitForFunction(slug => {
      if (new URLSearchParams(location.search).get("thread") !== slug) return false
      if (document.querySelectorAll("[data-mobile-thread-back]").length !== 1) return false
      if (document.getAnimations().some(animation => animation.playState === "running")) return false
      // Armed: a press in its first moment on screen is ignored (PhoneRestBar), as it may be the last one's double.
      const done = document.querySelector("[data-phone-done][data-armed]")
      if (!done) return false
      const r = done.getBoundingClientRect()
      return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("[data-phone-done]")
    }, { timeout: 10_000 }, slug)
    const loop = async (how: string, open: () => Promise<void>) => {
      await setState("open-thread", "open")
      await setState("done-thread", "open")
      try {
        await page.goto(outside)
        await open()
        await onThread("open-thread")
        const before = await page.evaluate(() => ({ length: history.length, idx: (history.state as { idx?: number } | null)?.idx }))
        await pushes()
        await page.click("[data-phone-done]")
        await onThread("done-thread").catch(() => assert.fail(`${how}: Done did not open the next thread`))
        assert.deepEqual(await pushes(), [], `${how}: the next thread pushed an entry`)
        assert.deepEqual(await page.evaluate(() => ({ length: history.length, idx: (history.state as { idx?: number } | null)?.idx })), before, `${how}: the history moved`)
        await page.click("[data-mobile-thread-back]")
        await page.waitForFunction(path => location.pathname === path && location.search === "" && !document.querySelector("[data-mobile-thread-back]"), { timeout: 10_000 }, boardPath)
          .catch(() => assert.fail(`${how}: one ← did not land on the board`))
        await page.goBack({ waitUntil: "load" })
        assert.equal(page.url(), outside, `${how}: Back from the board did not leave Frizz`)
      } finally {
        await setState("open-thread", "open")
        await setState("done-thread", "archived")
      }
    }
    await loop("from the board", async () => {
      await page.goto(url!, { waitUntil: "networkidle2" })
      await page.click('[data-mobile-tab="queue"]')
      await page.waitForSelector('[data-mobile-thread-row="open-thread"]')
      await page.click('[data-mobile-thread-row="open-thread"]')
    })
    await loop("from a link", () => page.goto(`${url}?thread=open-thread`, { waitUntil: "networkidle2" }).then(() => undefined))
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A SNOOZE FROM THE BAR'S CARET LEAVES AS DONE DOES (MobileThreadActionsSheet SnoozeView): the next thread
// that needs you, in the snoozed one's own history entry. Its times and its custom time closed the sheet and
// left the reader on the thread they had just put away (2026-12-21). Undo comes back to the thread in the
// park the snooze replaced, not merely awake.
test("a snooze from the phone bar's caret opens the next thread, and Undo puts the old park back", { skip: !url, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${new URL(url!).origin}/`)
  type Row = { id: string; sessionId: string; snooze?: ThreadSnooze }
  const thread = async (slug: string) => (await api.query("board") as { threads: Row[] }).threads.find((t) => t.id === slug)!
  const snooze = async (slug: string, until: string | null) => api.mutate("setThreadSnooze", { slug, sessionId: (await thread(slug)).sessionId, until, prompt: null })
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", error => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const boardPath = new URL(url!).pathname
    // Tapped once whatever slid it in has stopped.
    const tap = async (selector: string) => {
      await page.waitForSelector(selector, { timeout: 10_000 })
      await page.waitForFunction(() => !document.getAnimations().some(a => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity), { timeout: 10_000 })
      await page.click(selector)
    }
    const onThread = (slug: string, why: string) => page.waitForFunction(slug =>
      new URLSearchParams(location.search).get("thread") === slug && document.querySelectorAll("[data-mobile-thread-back]").length === 1, { timeout: 10_000 }, slug)
      .catch(() => assert.fail(why))
    await api.mutate("setThreadState", { slug: "done-thread", state: "open" })
    await snooze("done-thread", null)

    for (const [how, pick] of [
      ["a preset", async () => { await tap("[data-thread-action='snooze-1d']") }],
      ["a custom time", async () => { await tap("[data-thread-action='snooze-custom']"); await tap("[data-thread-actions-snooze-custom] button[type=submit]") }],
    ] as const) {
      await snooze("open-thread", null)
      await page.goto(url!, { waitUntil: "networkidle2" })
      await tap('[data-mobile-tab="queue"]')
      await tap('[data-mobile-thread-row="open-thread"]')
      await onThread("open-thread", `${how}: the row did not open its thread`)
      // A finished thread's caret opens straight on the times.
      await tap("[data-phone-bar-menu]")
      await pick()
      await onThread("done-thread", `${how}: the snooze stayed on the thread it put away`)
      assert.ok((await thread("open-thread")).snooze, `${how}: the thread is not snoozed`)
      await tap("[data-mobile-thread-back]")
      await page.waitForFunction(path => location.pathname === path && location.search === "" && !document.querySelector("[data-mobile-thread-back]"), { timeout: 10_000 }, boardPath)
        .catch(() => assert.fail(`${how}: one ← did not land on the board`))
    }

    const earlier = new Date(Date.now() + 5 * 3_600_000).toISOString()
    await snooze("open-thread", earlier)
    await page.goto(`${url}?thread=open-thread`, { waitUntil: "networkidle2" })
    await tap("[data-phone-bar-menu]")
    await tap("[data-thread-action='snooze-1w']")
    await onThread("done-thread", "a new time for a snoozed thread did not move on")
    assert.notDeepEqual((await thread("open-thread")).snooze, { kind: "until", until: earlier })
    await tap("[data-toast-action]")
    await onThread("open-thread", "Undo did not reopen the thread")
    assert.deepEqual((await thread("open-thread")).snooze, { kind: "until", until: earlier }, "Undo put back the time the snooze replaced")

    // Wake now is no snooze: it stays on the thread it woke.
    await tap("[data-phone-bar-menu]")
    await tap("[data-thread-action='snooze-wake']")
    await page.waitForFunction(() => !document.querySelector("[data-phone-bar-sheet]"), { timeout: 10_000 })
    await onThread("open-thread", "Wake now left the thread")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    await snooze("open-thread", null)
    await api.mutate("setThreadState", { slug: "done-thread", state: "archived" })
  }
})

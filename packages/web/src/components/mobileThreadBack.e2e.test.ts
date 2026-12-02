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
// The All projects case reads the same stack's /console, which lists a project once its board has been
// opened (any RPC to it, or a visit).
const url = process.env.FRIZZ_MOBILE_THREAD_BACK_E2E_URL
const recordingDir = process.env.FRIZZ_MOBILE_THREAD_BACK_RECORD_DIR

// The address bar names a thread by its number and current title, `?thread=<number>-<title>`, and an
// old slug link still opens it (lib/threadHandle.ts). Both seeded threads share a title, so each is told
// apart by its number, read off the board.
async function threadNumbers(boardUrl: string): Promise<Record<string, number | undefined>> {
  const { threadNumbers: numbersOf } = await import("../../../../scripts/lib/thread-address.mjs")
  const board = new URL(boardUrl)
  return numbersOf(board.origin, board.pathname.split("/")[2])
}

test("mobile thread Back returns direct/reloaded links to their project and pops live navigation", { skip: !url, timeout: 240_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", error => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const boardPath = new URL(url!).pathname
    const numbers = await threadNumbers(url!)
    const threadUrl = `${url}?thread=open-thread`
    const outside = "data:text/html,<h1>Outside Frizz</h1>"
    const waitForThread = async (slug = "open-thread") => {
      await page.waitForFunction((s, n) => {
        const t = new URLSearchParams(location.search).get("thread")
        return t === s || (n != null && t?.split("-")[0] === String(n))
      }, {}, slug, numbers[slug])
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
    // The seed's open thread rests in the Queue, on the board's own address. (The done one is behind the
    // Working tab's Done row, which opens it over `/status/archived`, a different entry under the drawer.)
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

test("The Done list's ← pops to the Working tab, however the page was reached", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", error => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const boardPath = new URL(url!).pathname
    const allDonePath = `${boardPath}/status/archived`
    const entry = () => page.evaluate(() => (history.state as { idx?: number } | null)?.idx ?? -1)
    const at = (path: string) => page.waitForFunction(path => location.pathname === path, {}, path)
    const openAllDone = async () => {
      await page.click('[data-mobile-tab="working"]')
      await page.waitForSelector("[data-mobile-all-done]")
      await page.click("[data-mobile-all-done]")
      await at(allDonePath)
      await page.waitForSelector("[data-mobile-status-back]")
    }
    /** ← must land on the board with Working lit, on the history entry the board already had. */
    const back = async (idx: number, how: string) => {
      await page.click("[data-mobile-status-back]")
      await at(boardPath)
      await page.waitForSelector('[data-mobile-tab="working"][aria-current=page]', { timeout: 5_000 })
        .catch(() => assert.fail(`${how}: ← did not land on Working`))
      assert.equal(await entry(), idx, `${how}: the entry ← landed on`)
    }

    await page.goto(url!, { waitUntil: "networkidle2" })
    await openAllDone()
    await back(0, "opened from the board")

    // The Done row is the board's one way to a finished thread: that thread's ← pops to the Done list,
    // and the list's ← then pops to the board.
    await openAllDone()
    await page.click('[data-mobile-thread-row="done-thread"]')
    await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
    await page.click("[data-mobile-thread-back]")
    await page.waitForFunction(path => location.pathname === path && location.search === "" && !document.querySelector("[data-mobile-thread-back]"), {}, allDonePath)
    assert.equal(await entry(), 1, "a done thread's ← popped to the Done list")
    await page.waitForSelector("[data-mobile-status-back]", { visible: true })
    await back(0, "a done thread opened from the Done list")

    await openAllDone()
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-status-back]")
    await back(0, "after a reload")

    await openAllDone()
    await page.goBack()
    await at(boardPath)
    await page.click('[data-mobile-tab="queue"]')
    await page.goForward()
    await page.waitForSelector("[data-mobile-status-back]")
    await back(0, "reached by Forward, from another tab")

    await page.goto(`${url}/status/archived`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-status-back]")
    await back(0, "a cold link")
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
    const lists = [["the Queue", consoleUrl], ["the Done list", `${consoleUrl}/status/archived`]] as const
    const backs = [
      ["Back", () => page.goBack()],
      ["the ←", () => page.click("[data-mobile-thread-back]")],
    ] as const
    for (const [list, listUrl] of lists) {
      for (const [how, back] of backs) {
        for (const settled of [false, true]) {
          const name = `${how} from a thread off ${list}${settled ? ", once it has drawn" : ", at once"}`
          await page.goto(listUrl, { waitUntil: "networkidle2" })
          const row = await page.waitForSelector("[data-mobile-board-list] [data-mobile-thread-row]")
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
          }))
          assert.deepEqual(now, { path: listAddress, thread: null, open: false, board: true }, name)
        }
      }
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

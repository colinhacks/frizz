import assert from "node:assert/strict"
import test from "node:test"

// The phone board's open tab survives a reload (lib/phoneTabMemory.ts): on the board itself, and on a
// thread opened from a tab other than the Queue, whose ← lands on that tab. A new browser tab still
// opens on the Queue. Real server, real board, real history.
//
// An isolated adhoc-stack seeded by scripts/seed-done-thread.mjs. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port>        (prints the board url and the sandbox HOME)
//   nub scripts/seed-done-thread.mjs --home=<HOME> --port=<port>
//   FRIZZ_PHONE_TAB_RELOAD_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
const url = process.env.FRIZZ_PHONE_TAB_RELOAD_E2E_URL

// The address bar names a thread by its number and current title, `?thread=<number>-<title>`, and an
// old slug link still opens it (lib/threadHandle.ts). Both seeded threads share a title, so each is told
// apart by its number, read off the board.
async function threadNumbers(boardUrl: string): Promise<Record<string, number | undefined>> {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const project = new URL(boardUrl).pathname.split("/")[2]
  const board = await createRpcClient(boardUrl, project).query("board") as { threads: { id: string; number?: number }[] }
  return Object.fromEntries(board.threads.map(t => [t.id, t.number]))
}

test("the phone board keeps its open tab across a reload, under a thread too", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", error => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const boardPath = new URL(url!).pathname
    const numbers = await threadNumbers(url!)
    const activeTab = () => page.$eval("[data-mobile-board]", board => {
      // The open tab is the one marked as the current page.
      const tabs = [...board.querySelectorAll<HTMLElement>("[data-mobile-tab]")]
      return tabs.find(t => t.getAttribute("aria-current") === "page")?.dataset.mobileTab ?? null
    })
    const waitForTab = (tab: string) => page.waitForFunction(t => {
      const tabs = [...document.querySelectorAll<HTMLElement>("[data-mobile-board] [data-mobile-tab]")]
      return tabs.find(el => el.getAttribute("aria-current") === "page")?.dataset.mobileTab === t
    }, {}, tab)

    await page.goto(url!, { waitUntil: "networkidle2" })
    await waitForTab("queue")

    // On the board: Working, reload, still Working.
    await page.click('[data-mobile-tab="working"]')
    await waitForTab("working")
    await page.reload({ waitUntil: "networkidle2" })
    await waitForTab("working")

    // A thread opened from the Working tab (through the thread-link interceptor, the path a link in the
    // board takes), then a reload on it: the board under the drawer is still Working, and so is ←'s.
    await page.evaluate(href => {
      const a = document.createElement("a")
      a.href = href
      a.textContent = "the open thread"
      a.setAttribute("data-e2e-thread-link", "")
      document.querySelector("[data-mobile-board]")!.append(a)
    }, `${boardPath}/thread/open-thread`)
    // Clicked in the DOM: appended at the board's foot, the link sits under the bottom bar.
    await page.$eval("[data-e2e-thread-link]", a => (a as HTMLElement).click())
    await page.waitForFunction(n => {
      const t = new URLSearchParams(location.search).get("thread")
      return t === "open-thread" || (n != null && t?.split("-")[0] === String(n))
    }, {}, numbers["open-thread"])
    await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
    assert.equal(await activeTab(), "working", "the board under the reloaded thread")
    await page.waitForFunction(() => {
      const panel = document.querySelector("[data-mobile-thread-back]")?.closest("[role='dialog']")
      return panel && !panel.getAnimations().some(a => a.playState === "running")
    })
    await page.click("[data-mobile-thread-back]")
    await page.waitForFunction(path => location.pathname === path && location.search === "" && !document.querySelector("[data-mobile-thread-back]"), {}, boardPath)
    await waitForTab("working")

    // A new browser tab has its own sessionStorage: it opens on the Queue.
    const fresh = await browser.newPage()
    await fresh.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await fresh.goto(url!, { waitUntil: "networkidle2" })
    await fresh.waitForSelector('[data-mobile-board] [data-mobile-tab="queue"]')
    const freshTab = await fresh.$eval("[data-mobile-board]", board =>
      [...board.querySelectorAll<HTMLElement>("[data-mobile-tab]")]
        .find(t => t.getAttribute("aria-current") === "page")?.dataset.mobileTab ?? null)
    assert.equal(freshTab, "queue")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

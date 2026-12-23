import assert from "node:assert/strict"
import test from "node:test"
import type { Browser, CDPSession, Page } from "puppeteer"

// A LONG-HIDDEN TAB GIVES ITS MEMORY BACK, and comes back as it was (lib/parking.ts, parked.html, parked.ts).
//
// Real server, real board, real processes; the worker is the scripted one, so nothing signs in:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_PARKED_TAB_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
//
// A headless tab is always the visible one, so `document.hidden` is a flag this test keeps in the tab's
// sessionStorage, which both documents of the tab read. The ninety minutes are written into the clock's own
// storage rather than waited out, and everything after that is the app's: the check of what holds the tab, the
// move, the process it lands in, the way back. `Notification` is a stand-in that replaces by tag, because a
// headless browser has nowhere to show one; the events are the server's own, for scripted turns that end.
// The test writes the stack's `notifications` setting and leaves it off.
const baseUrl = process.env.FRIZZ_PARKED_TAB_E2E_URL

const HIDDEN = "test-hidden"
const RAISED = "test-raised"
const PARKED = "document.documentElement.hasAttribute('data-frizz-parked')"
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function installStandIns(hiddenKey: string, raisedKey: string): void {
  const hidden = () => sessionStorage.getItem(hiddenKey) === "1"
  Object.defineProperty(document, "hidden", { configurable: true, get: hidden })
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden() ? "hidden" : "visible") })
  class StandIn {
    static permission = "granted"
    static requestPermission = async () => "granted"
    onclick: (() => void) | null = null
    onclose: (() => void) | null = null
    constructor(title: string, options?: { tag?: string }) {
      const all = JSON.parse(localStorage.getItem(raisedKey) ?? "[]") as unknown[]
      localStorage.setItem(raisedKey, JSON.stringify([...all, { title, tag: options?.tag, parked: document.documentElement.hasAttribute("data-frizz-parked") }]))
      ;(window as unknown as { testNotifications: Record<string, StandIn> }).testNotifications ??= {}
      ;(window as unknown as { testNotifications: Record<string, StandIn> }).testNotifications[options?.tag ?? ""] = this
    }
    close() {}
  }
  Object.defineProperty(window, "Notification", { configurable: true, writable: true, value: StandIn })
}

type Shape = { width: number; height: number; isMobile?: boolean; hasTouch?: boolean }
const DESKTOP: Shape = { width: 1440, height: 900 }
const PHONE: Shape = { width: 390, height: 844, isMobile: true, hasTouch: true }

async function openTab(browser: Browser, path: string, shape: Shape = DESKTOP): Promise<Page> {
  const page = await browser.newPage()
  await page.setViewport(shape)
  await page.evaluateOnNewDocument(installStandIns, HIDDEN, RAISED)
  await page.goto(`${baseUrl}${path}`, { waitUntil: "domcontentloaded" })
  return page
}

const turn = (page: Page, hidden: boolean) => page.evaluate((key, hidden) => {
  sessionStorage.setItem(key, hidden ? "1" : "0")
  document.dispatchEvent(new Event("visibilitychange"))
}, HIDDEN, hidden).catch((error: Error) => {
  // Shown again, a parked page leaves at once, sometimes under this very call.
  if (hidden || !/context was destroyed|detached/i.test(error.message)) throw error
})

/** Hide the tab, and let its clock say ninety minutes have gone by. */
async function hideLong(page: Page): Promise<void> {
  await turn(page, true)
  await page.evaluate(() => {
    sessionStorage.setItem("frizz-hidden-ms", String(90 * 60_000))
    document.dispatchEvent(new Event("visibilitychange"))
  })
}

async function park(page: Page): Promise<void> {
  await hideLong(page)
  await page.waitForFunction(PARKED, { timeout: 20_000 })
  await page.waitForFunction("document.readyState === 'complete'", { timeout: 10_000 })
}

async function stack() {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const board = async () => await api.query("board") as { projectSlug: string; threads: { id: string; runtime: string }[] }
  return {
    api,
    launchHeadless,
    project: (await board()).projectSlug,
    async thread(script: string): Promise<string> {
      const { slug } = await api.mutate("dispatch", { prompt: `[script ${script}] A thread to come back to`, backend: "claude", model: "haiku", effort: "low" }) as { slug: string }
      for (let i = 0; i < 240; i++) {
        if ((await board()).threads.find((t) => t.id === slug)?.runtime === "turn-idle") return slug
        await settle(250)
      }
      assert.fail(`${slug} came to rest`)
    },
    async notifications(on: boolean): Promise<void> {
      const settings = await api.query("settingsGet") as Record<string, unknown>
      await api.mutate("settingsSet", { ...settings, notifications: on })
    },
  }
}

const renderers = async (cdp: CDPSession): Promise<{ id: number; cpuTime: number }[]> =>
  (await cdp.send("SystemInfo.getProcessInfo")).processInfo.filter((process) => process.type === "renderer")

const SCROLLER = "[data-drawer-transcript-scroll]"
const REPLY = "[data-thread-chat-footer] textarea"

/** How far down the thread the reader is, once two readings running agree. */
async function place(page: Page): Promise<{ top: number; fromTail: number }> {
  let last = ""
  for (let i = 0; i < 80; i++) {
    const now = await page.evaluate((selector) => {
      const el = document.querySelector<HTMLElement>(selector)
      return el?.querySelector("[data-transcript-row-key]") ? { top: Math.round(el.scrollTop), fromTail: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) } : null
    }, SCROLLER)
    if (now && JSON.stringify(now) === last) return now
    last = JSON.stringify(now)
    await settle(400)
  }
  assert.fail("the transcript came to rest")
}

/** Read on down the thread the way a person does: the wheel, or a finger. */
async function readOn(page: Page, touch: boolean): Promise<void> {
  const { x, y } = await page.evaluate((selector) => {
    const box = document.querySelector(selector)!.getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
  }, SCROLLER)
  if (!touch) {
    await page.mouse.move(x, y)
    for (let i = 0; i < 6; i++) await page.mouse.wheel({ deltaY: 200 })
    return
  }
  await page.touchscreen.touchStart(x, y + 200)
  for (let i = 1; i <= 10; i++) await page.touchscreen.touchMove(x, y + 200 - 40 * i)
  await page.touchscreen.touchEnd()
}

test("a tab hidden for ninety minutes leaves its process, holds next to nothing, and comes back in the same place", { skip: !baseUrl, timeout: 240_000 }, async () => {
  const s = await stack()
  const slug = await s.thread("ending=needs paras=60")
  const browser = await s.launchHeadless({ args: ["--window-size=1440,900"] })
  try {
    const cdp = await browser.target().createCDPSession()
    for (const [name, shape] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
      const before = new Set((await renderers(cdp)).map((process) => process.id))
      const page = await openTab(browser, `/project/${s.project}?thread=${slug}`, shape)
      await page.waitForSelector(REPLY, { visible: true, timeout: 30_000 })
      await place(page)
      // The board's own process, by the work it did: Chrome also keeps a spare one ready, which did none.
      const board = (await renderers(cdp)).filter((process) => !before.has(process.id)).sort((a, b) => b.cpuTime - a.cpuTime)[0]
      assert.ok(board, `${name}: the board has a process of its own`)
      // Typed as a person does. The box may hold the last round's words already: a draft follows its thread
      // from browser to browser.
      const typed = `half a thought ${Date.now()}`
      await page.click(REPLY)
      await page.keyboard.type(typed)
      const words = await page.$eval(REPLY, (box) => (box as HTMLTextAreaElement).value)
      assert.ok(words.includes(typed), `${name}: the words are typed`)
      await readOn(page, !!shape.hasTouch)
      await settle(1000)
      const was = { url: page.url(), title: await page.title(), place: await place(page), state: await page.evaluate(() => JSON.stringify(history.state)) }
      assert.ok(was.place.top > 100 && was.place.fromTail > 100, `${name}: the reader is in the middle of the thread: ${JSON.stringify(was.place)}`)

      await park(page)
      assert.equal(page.url(), was.url, `${name}: the address is the board's`)
      assert.equal(await page.title(), was.title, `${name}: and so is the title`)
      assert.equal(await page.evaluate(() => JSON.stringify(history.state)), was.state, `${name}: and the history entry`)
      // THE COST, which is the point: a new process, almost nothing in it, and the board's own gone.
      const held = await page.evaluate(() => ({ nodes: document.querySelectorAll("*").length, isolated: crossOriginIsolated }))
      const client = await page.createCDPSession()
      const heap = await client.send("Runtime.getHeapUsage")
      await client.detach()
      assert.ok(held.nodes < 40, `${name}: ${held.nodes} elements`)
      // 0.7 MB on a built server; Vite's own client makes it 3.6 on this one. A board is 10 to 19.
      assert.ok(heap.usedSize < 5_000_000, `${name}: a heap of ${heap.usedSize} bytes`)
      assert.equal(held.isolated, true, `${name}: a page no browser runs in a board's process`)
      let alive = true
      for (let i = 0; i < 60 && alive; i++) {
        await settle(1000)
        alive = (await renderers(cdp)).some((process) => process.id === board.id)
      }
      assert.equal(alive, false, `${name}: the board's process exited`)

      await turn(page, false)
      await page.waitForFunction(`!${PARKED} && !!document.querySelector("${REPLY}")`, { timeout: 30_000 })
      const back = await place(page)
      assert.equal(await page.$eval(REPLY, (box) => (box as HTMLTextAreaElement).value), words, `${name}: the words are in the box`)
      assert.equal(page.url(), was.url, `${name}: back at the same address`)
      assert.ok(Math.abs(back.top - was.place.top) <= 2, `${name}: ${back.top}px down the thread, and it was ${was.place.top}px`)
      await page.close()
    }
  } finally {
    await browser.close()
  }
})

test("a tab holding words a reload would lose stays a board until they are gone", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const s = await stack()
  const browser = await s.launchHeadless()
  try {
    const page = await openTab(browser, `/project/${s.project}`)
    await page.waitForSelector("textarea", { visible: true, timeout: 30_000 })
    // A field nothing keeps, standing for whichever is added next.
    await page.evaluate(() => {
      const field = document.createElement("input")
      field.id = "test-field"
      field.style.cssText = "position:fixed;top:0;left:0;z-index:9999"
      document.body.append(field)
    })
    await page.type("#test-field", "a new name for it")
    await hideLong(page)
    await settle(3000)
    assert.equal(await page.evaluate(PARKED), false, "the words are still on the page")
    await page.evaluate(() => { document.querySelector("#test-field")!.remove() })
    await hideLong(page)
    await page.waitForFunction(PARKED, { timeout: 20_000 })
  } finally {
    await browser.close()
  }
})

test("parked tabs raise each event once between them, and a click opens its thread", { skip: !baseUrl, timeout: 240_000 }, async () => {
  const s = await stack()
  await s.thread("ending=needs paras=2")
  await s.notifications(true)
  const browser = await s.launchHeadless()
  try {
    const board = `/project/${s.project}`
    const tabs = [await openTab(browser, board), await openTab(browser, board), await openTab(browser, "/console")]
    for (const tab of tabs) await tab.waitForSelector("textarea", { visible: true, timeout: 30_000 })
    await tabs[0]!.waitForFunction(() => localStorage.getItem("frizz-notifications") === "on", { timeout: 15_000 })
    for (const tab of tabs) await park(tab)
    await settle(1500)
    const locks = async (page: Page) => page.evaluate(async () => {
      const { held, pending } = await navigator.locks.query()
      const mine = (all: { name?: string }[] | undefined) => (all ?? []).filter((lock) => lock.name?.startsWith("frizz-parked:")).length
      return { held: mine(held), pending: mine(pending) }
    })
    const { held } = await locks(tabs[0]!)
    assert.ok(held >= 1, "somebody listens to the project")

    const raisedFor = async (page: Page, slug: string) => page.evaluate((key, slug) =>
      (JSON.parse(localStorage.getItem(key) ?? "[]") as { tag?: string; parked: boolean }[]).filter((n) => n.tag?.endsWith(`/${slug}`)), RAISED, slug)
    const tagsUp = async (slug: string) => {
      const reader = tabs.find((tab) => !tab.isClosed())!
      for (let i = 0; i < 60 && (await raisedFor(reader, slug)).length === 0; i++) await settle(250)
      await settle(1500)
      return raisedFor(reader, slug)
    }

    // The server announces a rest twice: the turn that ended, and the thread that joined the queue. A tab
    // of its own hears what each is sent, so the count below is against the events and not a guess.
    const announced: string[] = []
    const witness = new WebSocket(`${baseUrl!.replace(/^http/, "ws")}/_frizz/${s.project}/ws`, { headers: { origin: baseUrl! } } as unknown as string[])
    witness.onmessage = (message) => {
      const frame = JSON.parse(String(message.data)) as { t: string; event?: { type: string; slug?: string } }
      if (frame.t === "event" && frame.event?.type === "notify") announced.push(frame.event.slug!)
    }
    await new Promise((resolve, reject) => { witness.onopen = resolve; witness.onerror = reject })

    const first = await s.thread("ending=done paras=1 think=300")
    const raised = await tagsUp(first)
    assert.ok(raised.length >= 1, "all three tabs are parked, and the event is still raised")
    assert.equal(raised.length, announced.filter((slug) => slug === first).length, "once for each time the server said so, not once per tab")
    assert.deepEqual([...new Set(raised.map((n) => n.tag))], [`${board}/${first}`], "under one tag, so one is on screen")

    // The tab that listens is closed: the browser hands its lock to the next, with nobody asking.
    const holders = await Promise.all(tabs.map((tab) => tab.evaluate((tag) => !!(window as unknown as { testNotifications?: Record<string, unknown> }).testNotifications?.[tag], `${board}/${first}`)))
    assert.equal(holders.filter(Boolean).length, 1, "one tab raised it")
    await tabs[holders.indexOf(true)]!.close()
    await settle(1500)
    const second = await s.thread("ending=done paras=1 think=300")
    const again = await tagsUp(second)
    assert.equal(again.length, announced.filter((slug) => slug === second).length, "the next tab took over")

    // The click, in the tab that raised it: the thread opens there, on a board.
    const left = tabs.filter((tab) => !tab.isClosed())
    let clicked: Page | undefined
    for (const tab of left) {
      const mine = await tab.evaluate((tag) => !!(window as unknown as { testNotifications?: Record<string, unknown> }).testNotifications?.[tag], `${board}/${second}`)
      if (!mine) continue
      clicked = tab
      await tab.evaluate((tag, key) => {
        // What the browser does when a notification brings its tab forward.
        window.focus = () => { sessionStorage.setItem(key, "0"); document.dispatchEvent(new Event("visibilitychange")) }
        ;(window as unknown as { testNotifications: Record<string, { onclick: () => void }> }).testNotifications[tag]!.onclick()
      }, `${board}/${second}`, HIDDEN).catch(() => {})
    }
    assert.ok(clicked, "one of the two left raised the second")
    await clicked.waitForFunction(`!${PARKED} && !!document.querySelector("textarea")`, { timeout: 30_000 })
    assert.match(clicked.url(), new RegExp(`[?&]thread=(?:${s.project}(?:~|%7E))?${second}(?:&|$)`), "the click opened its thread")

    // Turned off in Settings on that board, the parked tab lets go of its socket and raises nothing.
    await s.notifications(false)
    await clicked.reload()
    await clicked.waitForFunction(() => localStorage.getItem("frizz-notifications") === "off", { timeout: 15_000 })
    await settle(1000)
    assert.deepEqual(await locks(clicked), { held: 0, pending: 0 }, "nobody listens")
    const quiet = await s.thread("ending=done paras=1 think=300")
    await settle(1500)
    assert.deepEqual(await raisedFor(clicked, quiet), [], "and nothing is raised")
    witness.close()
  } finally {
    await s.notifications(false).catch(() => {})
    await browser.close()
  }
})

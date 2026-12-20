import assert from "node:assert/strict"
import test from "node:test"
import type { CDPSession, Page } from "puppeteer"

// A TAP ON THE PHONE HEADER'S TITLE TAKES THE THREAD TO ITS TOP, AND LEAVES IT THERE (lib/transcriptTop).
// iOS's tap on the status bar scrolls only the page's own scroll, and the phone's transcript is a panel
// inside the page, so the header stands in for it.
//
// What has moved a reader back off the top: the corrections the virtualizer saves up while an iPhone scrolls
// and applies 150ms after it stops (2,158px on a 14,000px thread, iOS 27 Safari, 2026-11-30), an earlier page
// landing over them, the hold a thread at rest opens with, a message arriving, and the momentum of a fling
// the tap interrupted. Each is a case here, over transcript-scroll-back-fixture.html, whose rows all mount at
// an estimate.
//
// The corrections wait only on an iPhone or an iPad, which the virtualizer also takes a Mac with touch points
// for. So an emulated phone took one path on a Mac and the other on Linux: the platform is set here, and both
// are run.
//
// Skipped unless a Vite URL serving the fixtures is provided: start `vite` in packages/web and set
// FRIZZ_MOBILE_THREAD_TOP_E2E_URL to its origin (or let `nub run test:e2e` do both).
const baseUrl = process.env.FRIZZ_MOBILE_THREAD_TOP_E2E_URL

const SCROLLER = "[data-drawer-transcript-scroll]"
const HEADING = "[data-mobile-thread-heading]"
const PHONES = { iPhone: "MacIntel", Android: "Linux armv8l" }
type Fixture = { __scrollBack: { earlierPagesRequested(): number; earlierPagesServed(): number; append(): void } }

const scrollTop = (page: Page) => page.$eval(SCROLLER, (el) => el.scrollTop)
const requested = (page: Page) => page.evaluate(() => (window as unknown as Fixture).__scrollBack.earlierPagesRequested())
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
// A finger on the transcript, and the scroll it makes.
const fingerTo = (page: Page, top: number) => page.$eval(SCROLLER, (el, top) => {
  el.dispatchEvent(new Event("touchmove", { bubbles: true }))
  el.scrollTop = top
}, top)

for (const [phone, platform] of Object.entries(PHONES)) {
  const onPhone = async (query: string, run: (page: Page, cdp: CDPSession, opened: number) => Promise<void>, opening = false) => {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    const browser = await launchHeadless()
    try {
      const page = await browser.newPage()
      const errors: string[] = []
      page.on("pageerror", (error) => errors.push(String(error)))
      await page.evaluateOnNewDocument((platform) => Object.defineProperty(navigator, "platform", { get: () => platform }), platform)
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
      await page.goto(`${baseUrl}/transcript-scroll-back-fixture.html?phone=1&${query}`, { waitUntil: opening ? "domcontentloaded" : "networkidle0" })
      const cdp = await page.createCDPSession()
      await page.waitForFunction((sel) => (document.querySelector(sel)?.scrollTop ?? 0) > 2_000, { timeout: 20_000, polling: "raf" }, SCROLLER)
      const opened = Date.now()
      if (!opening) await sleep(1_000)
      await run(page, cdp, opened)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
  // Reaches the top, and is there on every frame of the second after it: the late corrections come 150ms on.
  const lands = async (page: Page, { stray = 0 } = {}) => {
    const { furthest, last } = await page.evaluate(async (sel) => {
      const scroller = document.querySelector<HTMLElement>(sel)!
      const frame = () => new Promise<number>((r) => requestAnimationFrame(r))
      const started = performance.now()
      while (scroller.scrollTop !== 0 && performance.now() - started < 3_000) await frame()
      let furthest = scroller.scrollTop
      for (const until = performance.now() + 1_000; performance.now() < until; await frame()) furthest = Math.max(furthest, scroller.scrollTop)
      return { furthest, last: scroller.scrollTop }
    }, SCROLLER)
    assert.equal(last, 0, "the reader is at the top")
    assert.ok(furthest <= stray, `and was not moved off it: ${furthest}px`)
  }

  for (const [query, name] of [["whole=1", "with nothing earlier to load"], ["earlierDelay=0", "with earlier pages that arrive at once"], ["earlierDelay=300", "with earlier pages that take 300ms"]]) {
    test(`${phone}: a tap on the title reaches the top of a thread ${name}, and stays there`, { skip: !baseUrl, timeout: 60_000 }, () => onPhone(query, async (page) => {
      await page.tap(HEADING)
      await lands(page)
      assert.equal(await requested(page), 0, "the tap asks for no earlier page")
      if (query === "whole=1") return
      // A bare tap or downward drag at the top must not trigger an earlier-page load…
      await page.$eval(SCROLLER, (el) => {
        const touch = (y: number) => ({ identifier: 1, target: el, clientX: 180, clientY: y, pageX: 180, pageY: y, screenX: 180, screenY: y })
        el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [new Touch(touch(300))] }))
        el.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [new Touch(touch(220))] }))
      })
      await sleep(150)
      assert.equal(await requested(page), 0, "a tap or downward drag at the top asks for no earlier page")
      // …while pulling down (scrolling up) at the top does.
      await page.$eval(SCROLLER, (el) => {
        const touch = (y: number) => ({ identifier: 2, target: el, clientX: 180, clientY: y, pageX: 180, pageY: y, screenX: 180, screenY: y })
        el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [new Touch(touch(220))] }))
        el.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [new Touch(touch(320))] }))
      })
      await page.waitForFunction(() => (window as unknown as Fixture).__scrollBack.earlierPagesServed() === 1, { timeout: 3_000 })
    }))
  }

  test(`${phone}: a tap while an earlier page is on its way ends at the top of that page`, { skip: !baseUrl, timeout: 60_000 }, () => onPhone("earlierDelay=2000", async (page) => {
    const served = () => page.evaluate(() => (window as unknown as Fixture).__scrollBack.earlierPagesServed())
    await fingerTo(page, 900)
    await sleep(300)
    await fingerTo(page, 400)
    await page.waitForFunction(() => (window as unknown as Fixture).__scrollBack.earlierPagesRequested() === 1, { timeout: 3_000, polling: "raf" })
    await page.tap(HEADING)
    assert.equal(await served(), 0, "the page is still on its way at the tap")
    await page.waitForFunction(() => (window as unknown as Fixture).__scrollBack.earlierPagesServed() === 1, { timeout: 5_000 })
    await lands(page)
    assert.equal(await page.$eval(SCROLLER, (el) => [...el.querySelectorAll<HTMLElement>("[data-transcript-source-id]")].some((row) => row.dataset.transcriptSourceId === "m80")), true, "with the page in")
  }))

  test(`${phone}: a tap ends the hold a thread at rest opens with`, { skip: !baseUrl, timeout: 60_000 }, () => onPhone("rest=1&whole=1", async (page, _cdp, opened) => {
    await page.$eval(HEADING, (el) => (el as HTMLElement).click())
    assert.ok(Date.now() - opened < 900, "the thread is still being held where it opened")
    await lands(page)
  }, true))

  // From the tail, and from part way up, where each message the window drops off its head has a row to be held by.
  for (const from of [null, 1_200]) {
    test(`${phone}: a tap ${from ? "part way up" : "at the tail of"} a thread still receiving messages stays at the top`, { skip: !baseUrl, timeout: 60_000 }, () => onPhone("earlierDelay=0", async (page) => {
      await page.evaluate(() => { setInterval(() => (window as unknown as Fixture).__scrollBack.append(), 80) })
      if (from) await fingerTo(page, from)
      await sleep(300)
      await page.tap(HEADING)
      await lands(page)
    }))
  }

  // Off the top by as much as the fling moves in the one frame before the scroller stops being scrollable.
  for (const [way, yDistance] of [["down", -500], ["up", 500]] as const) {
    test(`${phone}: a tap during a fling ${way} stops it`, { skip: !baseUrl, timeout: 60_000 }, () => onPhone("whole=1", async (page, cdp) => {
      if (way === "down") {
        await fingerTo(page, 4_000)
        await sleep(900)
      }
      const from = await scrollTop(page)
      const fling = cdp.send("Input.synthesizeScrollGesture", { x: 195, y: way === "down" ? 600 : 250, yDistance, speed: 6_000, gestureSourceType: "touch", preventFling: false })
      await page.waitForFunction((sel, from) => Math.abs(document.querySelector(sel)!.scrollTop - from) > 600, { timeout: 5_000, polling: "raf" }, SCROLLER, from)
      await page.$eval(HEADING, (el) => (el as HTMLElement).click())
      await fling
      await lands(page, { stray: 150 })
      // The hold waits out the longest fling, two seconds from the press, as "Jump to latest"'s does.
      await page.waitForFunction((sel) => getComputedStyle(document.querySelector(sel)!).overflowY === "auto", { timeout: 3_000, polling: 50 }, SCROLLER)
      assert.equal(await scrollTop(page), 0, "the scroller scrolls again, and the spent fling left the reader at the top")
    }))
  }
}

test("the title's tap is a control of its own: named, reached from the keyboard, and clear of ← and ⋯", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/transcript-scroll-back-fixture.html?phone=1&whole=1`, { waitUntil: "networkidle0" })
    await page.waitForFunction((sel) => document.querySelector(sel)!.scrollTop > 2_000, { timeout: 10_000, polling: "raf" }, SCROLLER)
    // What a finger on the middle of each part of the header presses.
    const hit = (selector: string) => page.$eval(selector, (el) => {
      const box = el.getBoundingClientRect()
      const button = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest("button")
      return ["heading", "back", "more"].find((part) => button?.hasAttribute(`data-mobile-thread-${part}`)) ?? null
    })
    assert.equal(await hit("[data-mobile-thread-title]"), "heading")
    assert.equal(await hit("[data-mobile-thread-subtitle]"), "heading")
    assert.equal(await hit("[data-mobile-thread-back]"), "back")
    assert.equal(await hit("[data-mobile-thread-more]"), "more")
    const height = await page.$eval(HEADING, (el) => el.getBoundingClientRect().height)
    assert.ok(height >= 44, `a finger's height: ${height}px`)
    await page.focus("[data-mobile-thread-back]")
    await page.keyboard.press("Tab")
    assert.ok(await page.$eval(HEADING, (el) => el === document.activeElement), "Tab from ← reaches the title's button")
    await page.keyboard.press("Enter")
    await page.waitForFunction((sel) => document.querySelector(sel)!.scrollTop === 0, { timeout: 3_000 }, SCROLLER)
  } finally {
    await browser.close()
  }
})

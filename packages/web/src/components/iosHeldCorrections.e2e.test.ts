import { test } from "node:test"
import assert from "node:assert/strict"
import type { Page } from "puppeteer"

// WHEN AN iPHONE WRITES A HELD CORRECTION (ChatView, THE PAGE'S OWN SCROLL HOLDS NOTHING BACK). virtual-core
// holds a correction back on iOS while any scroll is in flight, and its own corrections are scrolls, so a row
// above the reader that settled over two passes moved the reader's row by the second pass's size for 150ms
// and back. A correction now goes in at once while the only scroll in flight is one a correction made, and
// still waits while a smooth jump the page started (lib/smoothScroll) is on its way, which an instant write
// would cut short.
//
// Over transcript-scroll-back-fixture.html at a phone's size, on the library's iOS path (a Mac's platform
// with a touch screen, how it recognizes an iPad, which takes the same path an iPhone does).
//
// Skipped unless a Vite URL serving the fixtures is provided: start `vite` in packages/web and set
// FRIZZ_IOS_HELD_CORRECTIONS_E2E_URL to its origin (or let `nub run test:e2e` do both).
const baseUrl = process.env.FRIZZ_IOS_HELD_CORRECTIONS_E2E_URL
const SCROLLER = "[data-drawer-transcript-scroll]"

async function openAtRest(run: (page: Page) => Promise<void>): Promise<void> {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/transcript-scroll-back-fixture.html`, { waitUntil: "networkidle0" })
    await page.waitForSelector(`${SCROLLER} [data-transcript-row-key]`)
    await new Promise((r) => setTimeout(r, 1500))
    // Into the middle of the thread, and at rest long enough for the rows above to have been measured.
    await page.evaluate((sel) => { const s = document.querySelector<HTMLElement>(sel)!; s.scrollTop = Math.round(s.scrollHeight / 2) }, SCROLLER)
    await new Promise((r) => setTimeout(r, 2500))
    await run(page)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

test("a row above the reader that settles over two passes never moves the reader's row", { skip: !baseUrl, timeout: 120_000 }, async () => {
  await openAtRest(async (page) => {
    const frames = await page.evaluate(async (sel) => {
      const scroller = document.querySelector<HTMLElement>(sel)!
      const paneTop = scroller.getBoundingClientRect().top
      const rows = [...scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]")]
      const key = rows.find((el) => el.getBoundingClientRect().top - paneTop >= 0)!.dataset.transcriptRowKey!
      const above = rows.filter((el) => el.getBoundingClientRect().bottom - paneTop < 0).slice(-2)
      const at = () => Math.round(scroller.querySelector(`[data-transcript-row-key="${CSS.escape(key)}"]`)!.getBoundingClientRect().top - scroller.getBoundingClientRect().top)
      const grow = (el: HTMLElement) => { const pad = document.createElement("div"); pad.style.height = "300px"; (el.firstElementChild ?? el).appendChild(pad) }
      const frames: [number, number][] = [[0, at()]]
      const t0 = performance.now()
      grow(above[1]!)
      setTimeout(() => grow(above[0]!), 60)
      await new Promise<void>((resolve) => {
        const sample = () => {
          frames.push([Math.round(performance.now() - t0), at()])
          if (performance.now() - t0 < 700) requestAnimationFrame(sample)
          else resolve()
        }
        requestAnimationFrame(sample)
      })
      return frames
    }, SCROLLER)
    const start = frames[0]![1]
    const moved = frames.filter(([, y]) => Math.abs(y - start) > 2)
    assert.deepEqual(moved, [], `the reader's row left y=${start}`)
  })
})

test("a smooth jump the page started reaches its row when a row above grows on the way", { skip: !baseUrl, timeout: 120_000 }, async () => {
  await openAtRest(async (page) => {
    const result = await page.evaluate(async (sel) => {
      const scroller = document.querySelector<HTMLElement>(sel)!
      const paneTop = () => scroller.getBoundingClientRect().top
      // A row about 1,400px down, the distance of a jump to a question or a comment.
      const rows = [...scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]")]
      const target = rows.find((el) => el.getBoundingClientRect().top - paneTop() >= 1200) ?? rows.at(-1)!
      const key = target.dataset.transcriptRowKey!
      const at = () => Math.round(scroller.querySelector(`[data-transcript-row-key="${CSS.escape(key)}"]`)!.getBoundingClientRect().top - paneTop())
      // Marked as the transcript's own jumps are (lib/smoothScroll), through the module the page already runs.
      const { markSmoothScroll } = await import(/* @vite-ignore */ `${location.origin}/src/lib/smoothScroll.ts`) as typeof import("../lib/smoothScroll.ts")
      markSmoothScroll(scroller)
      scroller.scrollTo({ top: scroller.scrollTop + at(), behavior: "smooth" })
      // Part way there, a row above the pane grows.
      await new Promise((r) => setTimeout(r, 120))
      const top = paneTop()
      const above = [...scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]")].filter((el) => el.getBoundingClientRect().bottom - top < 0).at(-1)!
      const pad = document.createElement("div")
      pad.style.height = "40px"
      ;(above.firstElementChild ?? above).appendChild(pad)
      // Until the scroll has been still for 600ms, and the library's 150ms flush is long past.
      let last = scroller.scrollTop
      let since = performance.now()
      await new Promise<void>((resolve) => {
        const poll = () => {
          if (scroller.scrollTop !== last) { last = scroller.scrollTop; since = performance.now() }
          if (performance.now() - since >= 600) resolve()
          else requestAnimationFrame(poll)
        }
        requestAnimationFrame(poll)
      })
      return { at: at() }
    }, SCROLLER)
    assert.ok(Math.abs(result.at) <= 2, `the jump's row ended at y=${result.at}, not the top of the pane`)
  })
})

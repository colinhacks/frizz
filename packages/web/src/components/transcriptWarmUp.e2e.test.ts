import assert from "node:assert/strict"
import test from "node:test"

// A PHONE THAT SCROLLS UP FROM THE TAIL NEVER SEES THE TRANSCRIPT JUMP. Every row above a thread opened at
// its tail sits at its estimate until it mounts, and the first mount corrects it to its real height,
// routinely hundreds of pixels off. On iOS that correction cannot be written while a finger is down, so
// the library defers it to the end of the gesture, and the rows the reader is looking at move by the whole
// difference under their finger, then move back: 555px on a real thread (2026-12-01). The transcript now
// measures those rows while nothing is moving the scroller (ChatView's warm-up), so the reader's own
// scroll finds them at their real heights.
//
// transcript-scroll-back-fixture.html opens a running thread on its tail, rows from one line to five
// paragraphs. The page is a phone with an iPhone's user agent, which is what puts the library on its iOS
// path. After a moment at rest, eight touch scrolls go up through the thread, past the rows the list keeps
// mounted above the screen and short of the head of the window, so no earlier page is asked for. On every
// frame the rows on screen must have moved exactly as far as the scroller did: a row that moved further is
// the content jumping under the finger. Without the warm-up this fails on the first row that mounts.
//
// Skipped unless a Vite URL serving the fixtures is provided: start `vite` in packages/web and set
// FRIZZ_TRANSCRIPT_WARM_UP_E2E_URL to its origin (or let `nub run test:e2e` do both).
const baseUrl = process.env.FRIZZ_TRANSCRIPT_WARM_UP_E2E_URL

const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1"

declare global {
  interface Window { __warmJumps?: { scrollTop: number; moved: number }[]; __warmFrames?: number }
}

test("scrolling up from the tail on a phone finds every row above at its real height", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.emulate({ viewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, userAgent: IPHONE_UA })
    // With the user agent no longer saying HeadlessChrome, the composer's dictation probe runs, and the
    // headless shell answers it by killing the tab (lib/dictation.ts). Safari has no unprefixed
    // recognizer, so taking it away is the phone this test means anyway.
    await page.evaluateOnNewDocument(() => { delete (window as { SpeechRecognition?: unknown }).SpeechRecognition })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
    await page.goto(`${baseUrl}/transcript-scroll-back-fixture.html`, { waitUntil: "domcontentloaded" })
    await page.waitForSelector("[data-drawer-transcript-scroll] [data-transcript-row-key]")
    // At rest long enough for the warm-up to measure the window (60 rows, a few every 120ms).
    await new Promise((r) => setTimeout(r, 4000))

    const box = await page.$eval("[data-drawer-transcript-scroll]", (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("[data-drawer-transcript-scroll]")!
      window.__warmJumps = []
      window.__warmFrames = 0
      const read = () => {
        const top = el.getBoundingClientRect().top
        const rows = new Map<string, number>()
        for (const row of el.querySelectorAll<HTMLElement>("[data-transcript-row-key]")) {
          const r = row.getBoundingClientRect()
          if (r.bottom > top && r.top < top + el.clientHeight) rows.set(row.dataset.transcriptRowKey!, r.top - top)
        }
        return { scrollTop: el.scrollTop, rows }
      }
      let last = read()
      const tick = () => {
        const now = read()
        const scrolled = now.scrollTop - last.scrollTop
        const drift: number[] = []
        for (const [key, y] of now.rows) if (last.rows.has(key)) drift.push(y - last.rows.get(key)! + scrolled)
        drift.sort((a, b) => a - b)
        const moved = drift.length ? drift[drift.length >> 1] : 0
        if (Math.abs(moved) >= 2) window.__warmJumps!.push({ scrollTop: Math.round(now.scrollTop), moved: Math.round(moved) })
        last = now
        window.__warmFrames!++
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    const cdp = await page.createCDPSession()
    for (let i = 0; i < 8; i++) {
      await cdp.send("Input.synthesizeScrollGesture", { x: box.x, y: box.y, yDistance: 450, gestureSourceType: "touch", speed: 900 })
      await new Promise((r) => setTimeout(r, 100))
    }
    // Long enough for a deferred correction to land, had one been deferred.
    await new Promise((r) => setTimeout(r, 1200))

    const { jumps, frames, requested } = await page.evaluate(() => ({
      jumps: window.__warmJumps!,
      frames: window.__warmFrames!,
      requested: (window as unknown as { __scrollBack: { earlierPagesRequested(): number } }).__scrollBack.earlierPagesRequested(),
    }))
    assert.ok(frames > 60, `the sampler ran (${frames} frames)`)
    assert.equal(requested, 0, "the scrolls stayed inside the window, so no prepend moved anything")
    assert.deepEqual(jumps, [], "rows moved further than the scroller on these frames")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

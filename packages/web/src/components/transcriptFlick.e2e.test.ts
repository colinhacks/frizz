import assert from "node:assert/strict"
import test from "node:test"
import type { CDPSession, Page } from "puppeteer"

// A FLICK UP A LONG THREAD MOVES NOTHING BUT THE SCROLL. Every row above the reader that has never been
// measured mounts at its estimate and corrects to its real height, 300-750px against 108, and on an iPhone
// the virtualizer cannot move the scroll by the difference while Safari runs the glide. The content lurched
// by each row's difference mid-glide, then jumped back by all of them 150ms after it stopped: 1,070px in
// iOS 27 Safari, 1,712px headless on the same path (2026-11-30). ChatView now measures the rows above while
// the reader rests (THE ROWS ABOVE, MEASURED BEFORE THE READER REACHES THEM), which must not move a reader
// on the tail either: the first build of it left one 757px above it, under "Jump to latest".
//
// Over transcript-scroll-back-fixture.html, a running thread on its tail, at a phone's size, on both of the
// virtualizer's correction paths: an iPhone's (a Mac's platform with a touch screen, how it recognizes an
// iPad, which an emulated phone on a Mac takes anyway) and Android's. What the reader saw is read off the
// rows themselves, frame by frame: a row on screen in two frames moved by dy, and a frame whose dy breaks
// from the frames around it is a jump.
//
// Skipped unless a Vite URL serving the fixtures is provided: start `vite` in packages/web and set
// FRIZZ_TRANSCRIPT_FLICK_E2E_URL to its origin (or let `nub run test:e2e` do both).
const baseUrl = process.env.FRIZZ_TRANSCRIPT_FLICK_E2E_URL

const SCROLLER = "[data-drawer-transcript-scroll]"
const PHONES = { iPhone: "MacIntel", Android: "Linux armv8l" } as const

interface Frame { t: number; top: number; dist: number; rows: [string, number, number][]; client: number }
interface Jump { t: number; dy: number; typical: number }

async function open(platform: string, settleMs: number): Promise<{ page: Page; cdp: CDPSession; errors: string[]; close(): Promise<void> }> {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.evaluateOnNewDocument((p) => Object.defineProperty(navigator, "platform", { get: () => p }), platform)
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
  await page.goto(`${baseUrl}/transcript-scroll-back-fixture.html`, { waitUntil: "domcontentloaded" })
  await page.waitForSelector(`${SCROLLER} [data-transcript-row-key]`)
  await new Promise((r) => setTimeout(r, settleMs))
  // Every frame from here: the rows drawn, and where each sits against the top of the pane.
  await page.evaluate((sel) => {
    const scroller = document.querySelector<HTMLElement>(sel)!
    const frames: Frame[] = []
    ;(window as unknown as { __frames: Frame[] }).__frames = frames
    const t0 = performance.now()
    const sample = () => {
      const top = scroller.getBoundingClientRect().top
      const rows = [...scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]")].map((el): [string, number, number] => {
        const rect = el.getBoundingClientRect()
        return [el.dataset.transcriptRowKey ?? "", Math.round(rect.top - top), Math.round(rect.bottom - top)]
      })
      frames.push({ t: Math.round(performance.now() - t0), top: Math.round(scroller.scrollTop), dist: Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop), rows, client: scroller.clientHeight })
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }, SCROLLER)
  return { page, cdp: await page.createCDPSession(), errors, close: () => browser.close() }
}

// A flick up from the middle of the pane, left to glide.
const flick = (cdp: CDPSession) =>
  cdp.send("Input.synthesizeScrollGesture", { x: 195, y: 300, yDistance: 450, speed: 6000, gestureSourceType: "touch", preventFling: false })

// Until the glide has stopped (the scroll still for 600ms), then a second more: the library's saved-up
// correction lands 150ms after the scroll ends, and a long glide outlasts any fixed wait.
async function settle(page: Page): Promise<void> {
  await page.waitForFunction((sel) => {
    const scroller = document.querySelector<HTMLElement>(sel)!
    const state = window as unknown as { __still?: { top: number; since: number } }
    const now = performance.now()
    if (!state.__still || state.__still.top !== scroller.scrollTop) state.__still = { top: scroller.scrollTop, since: now }
    return now - state.__still.since >= 600
  }, { timeout: 30_000, polling: 50 }, SCROLLER)
  await new Promise((r) => setTimeout(r, 1000))
}

async function jumps(page: Page): Promise<{ frames: Frame[]; gliding: Jump[]; resting: Jump[] }> {
  const frames = await page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames.slice())
  const moves: { t: number; dy: number }[] = []
  for (let i = 1; i < frames.length; i++) {
    const before = new Map(frames[i - 1].rows.map(([key, y]) => [key, y]))
    const seen = frames[i].rows.find(([key, y, bottom]) => before.has(key) && bottom > 0 && y < frames[i].client)
    moves.push({ t: frames[i].t, dy: seen ? seen[1] - before.get(seen[0])! : frames[i - 1].top - frames[i].top })
  }
  const gliding: Jump[] = [], resting: Jump[] = []
  moves.forEach((move, i) => {
    const near = [...moves.slice(Math.max(0, i - 4), i), ...moves.slice(i + 1, i + 5)].map((m) => Math.abs(m.dy)).sort((a, b) => a - b)
    const typical = near[Math.floor(near.length / 2)] ?? 0
    if (Math.abs(move.dy) <= 3 * typical + 40) return
    ;(typical <= 2 ? resting : gliding).push({ ...move, typical })
  })
  return { frames, gliding, resting }
}

for (const [phone, platform] of Object.entries(PHONES)) {
  test(`${phone}: a flick up glides past the rows above, and nothing moves once it stops`, { skip: !baseUrl, timeout: 120_000 }, async () => {
    const { page, cdp, errors, close } = await open(platform, 2500)
    try {
      for (let i = 0; i < 2; i++) {
        await flick(cdp)
        await settle(page)
      }
      const { frames, gliding, resting } = await jumps(page)
      assert.ok(frames[0].top - frames.at(-1)!.top > 1500, `the flicks carried the reader up: ${frames[0].top} → ${frames.at(-1)!.top}`)
      assert.deepEqual(gliding, [], "no row lurched the content while it glided")
      assert.deepEqual(resting, [], "nothing moved after the glide stopped")
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  test(`${phone}: a thread opening on its tail stays there, still, while the rows above it are measured`, { skip: !baseUrl, timeout: 120_000 }, async () => {
    const { page, errors, close } = await open(platform, 0)
    try {
      await new Promise((r) => setTimeout(r, 3000))
      const { frames, gliding, resting } = await jumps(page)
      assert.ok(frames.every((frame) => frame.dist <= 2), `on the tail every frame: ${JSON.stringify(frames.filter((frame) => frame.dist > 2).slice(0, 3).map(({ rows, ...rest }) => rest))}`)
      assert.deepEqual([...gliding, ...resting], [], "nothing on screen moved")
      assert.equal(await page.$("[data-jump-to-latest]"), null)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
}

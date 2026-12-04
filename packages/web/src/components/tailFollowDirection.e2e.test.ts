import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

// A READER ON THEIR WAY DOWN WHO STOPS JUST SHORT OF THE LATEST IS STILL FOLLOWING IT; ONE WHO NUDGED UP IS
// LEFT ALONE. A thumb scrolling down to the newest message lifts wherever it lifts, and nothing snaps a touch
// scroll to the clamp, so a reader 10px short was handed "Jump to latest" and the next message went in below
// them (2026-12-03: "even 1px off triggers that behavior"). The band on the way down is 24px; on the way up it
// stays the 4px epsilon, because a reader who nudged up a line to re-read and was still counted as attached
// was dragged 346px back down by the next append (scripts/verify-full-nudge-threshold.mjs).
//
// Over transcript-scroll-back-fixture.html, a running thread on its tail, at a phone's size with a real
// (synthesized) finger: drags slow enough, and held still before the lift, that no fling carries them past
// where they stop.
//
// Skipped unless a Vite URL serving the fixtures is provided: start `vite` in packages/web and set
// FRIZZ_TAIL_FOLLOW_DIRECTION_E2E_URL to its origin (or let `nub run test:e2e` do both).
const baseUrl = process.env.FRIZZ_TAIL_FOLLOW_DIRECTION_E2E_URL

const SCROLLER = "[data-drawer-transcript-scroll]"
// TAIL_FOLLOW_PX: inside it a reader is at the bottom whichever way they last scrolled.
const TAIL_EPSILON = 4

interface Reading { distance: number; scrollTop: number; jumpVisible: boolean; rows: Record<string, number> }
const read = (page: Page) => page.evaluate((sel) => {
  const scroller = document.querySelector<HTMLElement>(sel)!
  const top = scroller.getBoundingClientRect().top
  const rows: Record<string, number> = {}
  for (const el of scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]")) {
    rows[el.dataset.transcriptRowKey ?? ""] = Math.round(el.getBoundingClientRect().top - top)
  }
  return {
    distance: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
    scrollTop: scroller.scrollTop,
    jumpVisible: document.querySelector("[data-jump-to-latest]") !== null,
    rows,
  }
}, SCROLLER) as Promise<Reading>

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
// Past the 700ms reader-gesture window, so what follows is the content moving and not the reader.
const GESTURE_WINDOW_MS = 1000

// One finger on the transcript, dragged in 2px steps until `done` says the scroller is where it should be,
// then held still before it lifts so no fling carries on. `dir` is the way the CONTENT scrolls: "down"
// drags the finger up the screen. `wobble` rolls the finger back that many px, 1px a frame, before the lift.
async function drag(page: Page, x: number, y: number, dir: "up" | "down", done: (r: Reading) => boolean, wobble = 0) {
  const sign = dir === "down" ? -1 : 1
  await page.touchscreen.touchStart(x, y)
  let at = y
  for (let i = 0; i < 400; i++) {
    at += sign * 2
    await page.touchscreen.touchMove(x, at)
    await pause(16)
    if (done(await read(page))) break
  }
  for (let i = 0; i < wobble; i++) {
    at -= sign
    await page.touchscreen.touchMove(x, at)
    await pause(16)
  }
  await pause(250)
  await page.touchscreen.touchEnd()
  await pause(GESTURE_WINDOW_MS)
}

async function append(page: Page) {
  await page.evaluate(() => (window as unknown as { __scrollBack: { append(): void } }).__scrollBack.append())
  await pause(700)
}

async function open(query = "whole=1", phone = true) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.setViewport(phone ? { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { width: 1280, height: 900, deviceScaleFactor: 1 })
  await page.goto(`${baseUrl}/transcript-scroll-back-fixture.html?${query}`, { waitUntil: "networkidle0" })
  await page.waitForSelector(`${SCROLLER} [data-transcript-row-key]`)
  await pause(1000)
  const { x, y } = await page.evaluate((sel) => {
    const rect = document.querySelector<HTMLElement>(sel)!.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }, SCROLLER)
  return { browser, page, errors, x, y }
}

test("a reader who scrolls down and stops 10px short of the latest keeps following it", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { browser, page, errors, x, y } = await open()
  try {
    assert.ok((await read(page)).distance <= 1, "the running thread opens on its tail")
    // Up the thread first, by the reader's own finger, far enough to be reading.
    await drag(page, x, y - 150, "up", (r) => r.distance >= 200)
    const away = await read(page)
    assert.ok(away.jumpVisible, `scrolled up ${Math.round(away.distance)}px, the reader is off the tail: ${JSON.stringify({ ...away, rows: undefined })}`)
    // Then back down, stopping short of the bottom.
    await drag(page, x, y + 150, "down", (r) => r.distance <= 12)
    const short = await read(page)
    assert.ok(short.distance > TAIL_EPSILON && short.distance <= 24, `stopped inside the down band but outside the epsilon: ${Math.round(short.distance)}px`)
    assert.equal(short.jumpVisible, false, `${Math.round(short.distance)}px short on the way down is attached: "Jump to latest" is hidden`)
    await append(page)
    const followed = await read(page)
    assert.ok(followed.distance <= 1, `the next message pins them to the bottom: ${Math.round(followed.distance)}px off it`)
    assert.equal(followed.jumpVisible, false)
    await append(page)
    assert.ok((await read(page)).distance <= 1, "and the one after")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("a reader who nudges up 10px from the latest is left exactly where they are", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { browser, page, errors, x, y } = await open()
  try {
    assert.ok((await read(page)).distance <= 1, "the running thread opens on its tail")
    await drag(page, x, y - 150, "up", (r) => r.distance >= 10)
    const nudged = await read(page)
    assert.ok(nudged.distance > TAIL_EPSILON && nudged.distance <= 24, `nudged up inside the down band's width: ${Math.round(nudged.distance)}px`)
    assert.equal(nudged.jumpVisible, true, `${Math.round(nudged.distance)}px up is detached: "Jump to latest" is drawn`)
    await append(page)
    const after = await read(page)
    // The messages on screen in both readings did not move. Not the scrollTop: each append here also trims a
    // message off the window's head, and the trim's restore moves the scrollTop to keep the reader's rows still.
    // Rows under the new message (the status row and the like) go down by its height, so only messages count.
    const shared = Object.keys(nudged.rows).filter((key) => /^m\d+$/.test(key) && key in after.rows)
    assert.ok(shared.length > 0, "some row was on screen before and after the append")
    for (const key of shared) assert.equal(after.rows[key], nudged.rows[key], `row ${key} stayed put under the reader`)
    assert.ok(after.distance > nudged.distance, "the new message went in below them")
    assert.equal(after.jumpVisible, true)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A thumb rolls back a pixel or two as it leaves the glass, and the scroller follows it. That is not a scroll
// up: a reader going down turns only past REVERSAL_PX (4px), measured from the furthest-down point.
test("a finger that wobbles back 2px as it lifts keeps the reader following", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { browser, page, errors, x, y } = await open()
  try {
    await drag(page, x, y - 150, "up", (r) => r.distance >= 200)
    assert.ok((await read(page)).jumpVisible, "off the tail first")
    await drag(page, x, y + 150, "down", (r) => r.distance <= 12, 2)
    const lifted = await read(page)
    assert.ok(lifted.distance > 12 && lifted.distance <= 24, `the wobble carried the transcript back up by about 2px: ${Math.round(lifted.distance)}px short`)
    assert.equal(lifted.jumpVisible, false, `${Math.round(lifted.distance)}px short after a 2px lift wobble is still attached`)
    await append(page)
    const followed = await read(page)
    assert.ok(followed.distance <= 1 && !followed.jumpVisible, `the next message pins them to the bottom: ${Math.round(followed.distance)}px off it`)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A TURN STARTING UNDER A READER WHO NUDGED UP MOVES NOTHING. On a thread at rest the foot of the transcript is
// the "Rested without a sign-off" card; a turn starting swaps it for the shorter "Thinking…" row, and a reader
// who had nudged up less than the difference was clamped onto the new bottom, counted as following it, and
// hauled down by the replies (163-237px, 2026-12-03). The box now holds its height under them until a reply
// fills it (lib/virtualTranscript tailHold).
const RESTED_BARE = "whole=1&rest=1&bare=1"
const messageRows = (rows: Record<string, number>) => Object.fromEntries(Object.entries(rows).filter(([key]) => /^m\d+$/.test(key)))
const startTurn = async (page: Page) => {
  await page.evaluate(() => (window as unknown as { __scrollBack: { setRunning(running: boolean): void } }).__scrollBack.setRunning(true))
  await pause(900)
}
// A thread at rest opens on its landing: the reader starts on the tail, by the app's own "Jump to latest".
async function toTail(page: Page, phone: boolean) {
  const at = await page.$eval("[data-jump-to-latest] button, [data-jump-to-latest]", (el) => {
    const rect = el.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }).catch(() => null)
  if (at) {
    if (phone) await page.touchscreen.tap(at.x, at.y)
    else await page.mouse.click(at.x, at.y)
    await pause(1200)
  }
  const r = await read(page)
  assert.ok(r.distance <= 1 && !r.jumpVisible, `on the tail before the nudge: ${r.distance}px`)
  assert.ok(await page.$("[data-rested-card]"), "the rest card stands at the foot")
}

for (const phone of [true, false]) {
  test(`${phone ? "a finger" : "a wheel notch"} nudged up, then a turn starts: nothing moves, and the replies land below`, { skip: !baseUrl, timeout: 120_000 }, async () => {
    const { browser, page, errors, x, y } = await open(RESTED_BARE, phone)
    try {
      await toTail(page, phone)
      if (phone) await drag(page, x, y - 150, "up", (r) => r.distance >= 10)
      else {
        await page.mouse.move(x, y)
        await page.mouse.wheel({ deltaY: -40 })
        await pause(GESTURE_WINDOW_MS)
      }
      const nudged = await read(page)
      assert.ok(nudged.distance > TAIL_EPSILON && nudged.jumpVisible, `nudged up and detached: ${nudged.distance}px`)
      await startTurn(page)
      const started = await read(page)
      assert.equal(await page.$("[data-rested-card]"), null, "the turn took the rest card away")
      assert.deepEqual(messageRows(started.rows), messageRows(nudged.rows), "no message moved when the turn started")
      assert.ok(Math.abs(started.distance - nudged.distance) <= 1 && started.jumpVisible, `still ${nudged.distance}px up and not following: ${started.distance}px, jump=${started.jumpVisible}`)
      await append(page)
      await append(page)
      const after = await read(page)
      const shared = Object.keys(messageRows(nudged.rows)).filter((key) => key in after.rows)
      assert.ok(shared.length > 0, "some message was on screen before and after the replies")
      for (const key of shared) assert.equal(after.rows[key], nudged.rows[key], `row ${key} stayed put under the reader`)
      assert.ok(after.distance > nudged.distance + 100 && after.jumpVisible, `the replies went in below them: ${after.distance}px`)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}

test("a reader who scrolls down into the space a turn left them follows the reply", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { browser, page, errors, x, y } = await open(RESTED_BARE)
  try {
    await toTail(page, true)
    await drag(page, x, y - 150, "up", (r) => r.distance >= 10)
    await startTurn(page)
    assert.ok((await read(page)).jumpVisible, "held, and not following")
    await drag(page, x, y + 150, "down", (r) => r.distance <= 0)
    const down = await read(page)
    assert.ok(down.distance <= 1 && !down.jumpVisible, `down to the bottom of the held space: ${down.distance}px`)
    await append(page)
    const followed = await read(page)
    assert.ok(followed.distance <= 1 && !followed.jumpVisible, `the reply pins them to the bottom: ${followed.distance}px`)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

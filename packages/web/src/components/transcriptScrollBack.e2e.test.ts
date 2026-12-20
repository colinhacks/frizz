import assert from "node:assert/strict"
import test from "node:test"

// SCROLLING BACK THROUGH A LONG THREAD NEVER MOVES IT AGAINST THE READER. Wheeling up reaches "Load earlier
// messages" again and again, and each page lands while the reader is still moving. The restore that keeps
// their row in place across the prepend held it for ten frames after the landing, and each of those frames
// put back the notch they had just wheeled: the transcript stuttered 20px down and up at every page
// boundary. And it restored the place the load was ASKED from, so everything wheeled while the page was in
// flight came back in one jump at the landing: 462-478px here with a 300ms fetch, 464-470px on a real
// thread with a 400ms one (2026-11-28).
//
// A trackpad's stream of small notches, 20px every 8ms, is replayed over transcript-scroll-back-fixture.html
// across two earlier pages: pages that arrive at once, pages that take 300ms, and pages that take 300ms
// on a thread whose turn goes on, a new message every 60ms while a page is in flight. Until the first page
// is in, each of those slides a message off the head of the window, and the restore read that as the page
// landing: it stopped following the reader, and a trim moved the transcript up under them unheld. The row
// under the reader is read on every frame, except, on the live thread, a frame that leaves the scroller at
// its very top: a trim there cannot be held by any write. With the wheel going up, content only ever moves DOWN
// the screen, with one allowance: the frame a page lands on, or the restore's first frame after it, may lose
// the one notch the compositor applied since the last frame, which no main-thread scroll write can carry
// (the virtualizer's own corrections lose it the same way). Such a frame anywhere else, more than one per
// landing, or a larger move, is the stutter. On the live thread a held trim can lose that notch as well, so
// there the frames are counted rather than placed.
//
// And at every landing the reader stays on what they were reading: the scroller moves down by the page it
// took in. A reader at the top of a live window was left there instead, shown the new page with their row a
// page further down, because the trim had taken the very row the restore was anchored on (the window's head)
// and nothing held the landing at all. The appends stop a few frames before the page arrives: a push that
// commits in the same render as the page is a race of its own, and not what this case covers.
//
// Skipped unless a Vite URL serving the fixtures is provided: start `vite` in packages/web and set
// FRIZZ_TRANSCRIPT_SCROLL_BACK_E2E_URL to its origin (or let `nub run test:e2e` do both).
const baseUrl = process.env.FRIZZ_TRANSCRIPT_SCROLL_BACK_E2E_URL

const NOTCH = 20
const EVERY_MS = 8
const PAGES = 2

interface Frame { key: string | null; y: number | null; repicked: boolean; scrollTop: number; height: number }

const CASES = [
  { earlierDelay: 0, live: false, name: "earlier pages that arrive at once" },
  { earlierDelay: 300, live: false, name: "earlier pages that take 300ms" },
  { earlierDelay: 300, live: true, name: "earlier pages that take 300ms, on a thread still receiving messages" },
]

for (const { earlierDelay, live, name } of CASES) {
  test(`wheeling up across ${name} never moves the transcript against the reader`, { skip: !baseUrl, timeout: 120_000 }, async () => {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    const browser = await launchHeadless()
    try {
      const page = await browser.newPage()
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
      const errors: string[] = []
      page.on("pageerror", (e) => errors.push(String(e)))
      page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
      await page.goto(`${baseUrl}/transcript-scroll-back-fixture.html?earlierDelay=${earlierDelay}`, { waitUntil: "networkidle0" })
      await page.waitForSelector("[data-drawer-transcript-scroll] [data-transcript-row-key]")
      await new Promise((r) => setTimeout(r, 1000))

      // One reading per frame: the first row a little way into the pane, followed until it leaves.
      const center = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>("[data-drawer-transcript-scroll]")!
        const state = window as unknown as { __frames: Frame[]; __stop: boolean }
        state.__frames = []
        state.__stop = false
        let key: string | null = null
        const rows = () => Array.from(scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]"))
        const loop = () => {
          const top = scroller.getBoundingClientRect().top
          let row = key ? rows().find((el) => el.dataset.transcriptRowKey === key) : undefined
          let repicked = false
          if (!row || row.getBoundingClientRect().top > top + scroller.clientHeight - 40) {
            row = rows().find((el) => el.getBoundingClientRect().top > top + 40)
            key = row?.dataset.transcriptRowKey ?? null
            repicked = true
          }
          state.__frames.push({ key, y: row ? row.getBoundingClientRect().top : null, repicked, scrollTop: scroller.scrollTop, height: scroller.scrollHeight })
          if (!state.__stop) requestAnimationFrame(loop)
        }
        requestAnimationFrame(loop)
        const box = scroller.getBoundingClientRect()
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      })
      // The turn going on: a message every 60ms while an earlier page is in flight, until 60ms before it arrives.
      if (live) {
        await page.evaluate((delay) => {
          const fixture = (window as unknown as { __scrollBack: { earlierPagesRequested(): number; earlierPagesServed(): number; append(): void } }).__scrollBack
          let requested = 0
          let since = 0
          setInterval(() => {
            if (fixture.earlierPagesRequested() === requested) return
            requested = fixture.earlierPagesRequested()
            since = performance.now()
          }, 5)
          setInterval(() => {
            if (fixture.earlierPagesRequested() > fixture.earlierPagesServed() && performance.now() - since < delay - 60) fixture.append()
          }, 60)
        }, earlierDelay)
      }
      await page.mouse.move(center.x, center.y)
      const cdp = await page.createCDPSession()
      const served = () => page.evaluate(() => (window as unknown as { __scrollBack: { earlierPagesServed(): number } }).__scrollBack.earlierPagesServed())
      const started = Date.now()
      let sent = 0
      const notch = async () => {
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: center.x, y: center.y, deltaX: 0, deltaY: -NOTCH })
        sent++
        const wait = started + sent * EVERY_MS - Date.now()
        if (wait > 0) await new Promise((r) => setTimeout(r, wait))
      }
      while (sent < 2500 && (await served()) < PAGES) for (let i = 0; i < 10; i++) await notch()
      // …and on through the frames that settle the last landing.
      for (let i = 0; i < 60; i++) await notch()
      await new Promise((r) => setTimeout(r, 300))
      const frames = await page.evaluate(() => {
        const state = window as unknown as { __frames: Frame[]; __stop: boolean }
        state.__stop = true
        return state.__frames
      })
      assert.ok((await served()) >= PAGES, `the reader wheeled across ${PAGES} earlier pages (${await served()} served)`)

      // A landing is the frame the page's rows commit in: the scroller grows by a whole page of estimates at
      // once (40 rows, ~4,800px), which no single row correcting from its estimate comes near.
      const landings = frames.flatMap((frame, i) => (i > 0 && frame.height - frames[i - 1].height > 2000 ? [i] : []))
      assert.ok(landings.length >= PAGES, `each page's landing is seen: landings at frames ${JSON.stringify(landings)}`)
      for (const landing of landings) {
        const [a, b] = [frames[landing - 1], frames[landing]]
        const followed = Math.round(b.scrollTop - a.scrollTop)
        const grew = b.height - a.height
        assert.ok(Math.abs(followed - grew) <= 5 * NOTCH, `the reader stays on their row as the page lands at frame ${landing}: the scroller moved ${followed}px for a ${grew}px page`)
      }

      const against: { frame: number; moved: number }[] = []
      for (let i = 1; i < frames.length; i++) {
        const [a, b] = [frames[i - 1], frames[i]]
        if (b.repicked || a.key !== b.key || a.y === null || b.y === null) continue
        // A trim above a reader already at the top of the window has nothing left to scroll into, so
        // no write can hold their row: the transcript has to move up by what was trimmed.
        if (live && b.scrollTop <= 1) continue
        if (b.y - a.y < -1) against.push({ frame: i, moved: Math.round(b.y - a.y) })
      }
      const detail = `${JSON.stringify(against)} over ${frames.length} frames, landings at ${JSON.stringify(landings)}`
      if (live) {
        assert.ok(against.length <= PAGES, `at most ${PAGES} frames move against the wheel: ${detail}`)
      } else {
        const landingOf = (frame: number) => landings.find((landing) => frame === landing || frame === landing + 1)
        assert.ok(against.every(({ frame }) => landingOf(frame) !== undefined), `no frame away from a landing moves against the wheel: ${detail}`)
        assert.equal(new Set(against.map(({ frame }) => landingOf(frame))).size, against.length, `at most one frame per landing moves against the wheel: ${detail}`)
      }
      assert.ok(against.every(({ moved }) => moved >= -(NOTCH + 2)), `no frame moves against the wheel by more than the notch it lost: ${detail}`)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}

// HOISTED QUESTIONS AT THE TOP (`questions:head`) STAY PUT WHEN EARLIER PAGES LOAD BELOW THEM.
// When open standing questions were asked before the loaded window, `questions:head` renders ABOVE all
// messages and can be taller than the pane. Anchoring earlier-page loads on `[data-transcript-source-id]`
// alone skipped `questions:head`, anchored on an off-screen message below it, and yanked a reader scrolled
// to the top halfway down the page (st 0 -> 4,815px) the moment an earlier page landed below `questions:head`.
// Once the page containing the asking rest finally lands, the question card stays at the same viewport top
// as its asking message appears above it.
test("scrolling to the top with hoisted questions stays on them as earlier pages load", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
    await page.goto(`${baseUrl}/transcript-scroll-back-fixture.html?questionsHead=1&earlierDelay=150`, { waitUntil: "networkidle0" })
    await page.waitForSelector('[data-virtualized-transcript-scroll] [data-transcript-row-key]')
    await new Promise((r) => setTimeout(r, 400))

    const center = await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    })
    await page.mouse.move(center.x, center.y)
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel({ deltaY: -600 })
      await new Promise((r) => setTimeout(r, 30))
      const st = await page.evaluate(() => document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!.scrollTop)
      if (st <= 1) break
    }
    const readState = () => page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!
      const sr = scroller.getBoundingClientRect()
      const q1 = scroller.querySelector<HTMLElement>('[data-question-id="qst_hoisted_1"]')
      return {
        scrollTop: Math.round(scroller.scrollTop),
        scrollHeight: Math.round(scroller.scrollHeight),
        hasHead: scroller.querySelector('[data-transcript-row-key="questions:head"]') !== null,
        q1Top: q1 ? Math.round(q1.getBoundingClientRect().top - sr.top) : null,
        served: (window as unknown as { __scrollBack: { earlierPagesServed(): number } }).__scrollBack.earlierPagesServed(),
      }
    })
    const beforeLand = await readState()
    assert.equal(beforeLand.scrollTop, 0, "reached the top before page 1 lands")
    assert.equal(beforeLand.hasHead, true, "questions:head is rendered at the top")
    assert.notEqual(beforeLand.q1Top, null, "first hoisted question is visible")

    // Wait for page 1 (triggered by scrolling near top) to land below questions:head.
    await page.waitForFunction(() => (window as unknown as { __scrollBack: { earlierPagesServed(): number } }).__scrollBack.earlierPagesServed() >= 1, { timeout: 5000 })
    await new Promise((r) => setTimeout(r, 350))
    const afterPage1 = await readState()
    assert.ok(afterPage1.scrollHeight > beforeLand.scrollHeight + 2000, `page 1 grew the transcript (${beforeLand.scrollHeight} -> ${afterPage1.scrollHeight})`)
    assert.equal(afterPage1.scrollTop, 0, `page 1 below questions:head must not auto-scroll away from the top (got ${afterPage1.scrollTop})`)
    assert.equal(afterPage1.q1Top, beforeLand.q1Top, "first hoisted question stays motionless on screen")

    // Load page 2 (still hoisted) and page 3 (asking rest lands, dissolving questions:head into place).
    await page.click("[data-load-earlier]")
    await page.waitForFunction(() => (window as unknown as { __scrollBack: { earlierPagesServed(): number } }).__scrollBack.earlierPagesServed() >= 2, { timeout: 5000 })
    await new Promise((r) => setTimeout(r, 350))
    const afterPage2 = await readState()
    assert.equal(afterPage2.scrollTop, 0, `page 2 below questions:head keeps scrollTop at 0 (got ${afterPage2.scrollTop})`)
    assert.equal(afterPage2.q1Top, beforeLand.q1Top, "hoisted question stays motionless after page 2")

    await page.click("[data-load-earlier]")
    await page.waitForFunction(() => (window as unknown as { __scrollBack: { earlierPagesServed(): number } }).__scrollBack.earlierPagesServed() >= 3, { timeout: 5000 })
    await new Promise((r) => setTimeout(r, 350))
    const afterPage3 = await readState()
    assert.equal(afterPage3.hasHead, false, "page 3 brought in the asking rest and dissolved questions:head")
    assert.ok(afterPage3.q1Top !== null && Math.abs(afterPage3.q1Top - beforeLand.q1Top!) <= 2, `question card stays at the same viewport top when moving into place (${beforeLand.q1Top} -> ${afterPage3.q1Top})`)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// EARLIER PAGES THAT FOLD INTO THE LEADING HAIRLINE STILL MARK LANDED.
// When an earlier page's messages all collapse into the leading fold hairline, the anchored row's index does
// not increase. Without checking `beforeCursor`, `prependPageLanded` stayed false, `settle.landedAt` stayed
// null, and the 10-frame settle loop reverted the reader's next upward wheel back to where the load fired.
test("wheeling up right after a folded earlier page lands is never reverted", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
    await page.goto(`${baseUrl}/transcript-scroll-back-fixture.html?foldedPages=1&earlierDelay=50`, { waitUntil: "networkidle0" })
    await page.waitForSelector("[data-virtualized-transcript-scroll] [data-transcript-row-key]")
    await new Promise((r) => setTimeout(r, 400))

    const center = await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    })
    await page.mouse.move(center.x, center.y)
    while (true) {
      const st = await page.evaluate(() => document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!.scrollTop)
      if (st <= 450) break
      await page.mouse.wheel({ deltaY: -300 })
      await new Promise((r) => setTimeout(r, 20))
    }
    const atTrigger = await page.evaluate(() => Math.round(document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!.scrollTop))
    await page.waitForFunction(() => (window as unknown as { __scrollBack: { earlierPagesServed(): number } }).__scrollBack.earlierPagesServed() >= 1, { timeout: 5000 })
    // Wheel up right inside the post-landing settle window.
    await new Promise((r) => setTimeout(r, 25))
    await page.mouse.wheel({ deltaY: -250 })
    await new Promise((r) => setTimeout(r, 250))
    const afterSettle = await page.evaluate(() => Math.round(document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!.scrollTop))
    assert.ok(afterSettle <= atTrigger - 200, `upward wheel after folded page must move scroller up (${atTrigger} -> ${afterSettle})`)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// PROGRAMMATIC JUMPS, DOWNWARD SCROLLS, AND IN-FLIGHT COASTING NEVER TRIGGER UNWANTED EARLIER LOADS.
// Clicking Previous question on a mounted questions:head smooth-scrolls across scrollTop <= 480 with no
// claim, bare Space scrolls down, and coasting wheel notches during an in-flight fetch previously re-armed
// nearTopLoadArmedRef so a later downward scroll fired a second fetch.
test("question-nav jumps, bare Space, and in-flight coasting do not trigger unwanted earlier loads", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
    await page.goto(`${baseUrl}/transcript-scroll-back-fixture.html?questionsHead=1&earlierDelay=150`, { waitUntil: "networkidle0" })
    await page.waitForSelector("[data-virtualized-transcript-scroll] [data-transcript-row-key]")
    await new Promise((r) => setTimeout(r, 400))

    const center = await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    })
    const requested = () => page.evaluate(() => (window as unknown as { __scrollBack: { earlierPagesRequested(): number } }).__scrollBack.earlierPagesRequested())
    const served = () => page.evaluate(() => (window as unknown as { __scrollBack: { earlierPagesServed(): number } }).__scrollBack.earlierPagesServed())

    // 1. Wheel up to just above the 480px auto-load threshold so questions:head is mounted, then jump via Previous question.
    await page.mouse.move(center.x, center.y)
    while (true) {
      const st = await page.evaluate(() => document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!.scrollTop)
      if (st <= 900) break
      await page.mouse.wheel({ deltaY: -600 })
      await new Promise((r) => setTimeout(r, 20))
    }
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(await requested(), 0, "still above the auto-load threshold")
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll("button")).find((b) => /previous.*question/i.test(b.getAttribute("aria-label") || ""))
      btn?.click()
    })
    await new Promise((r) => setTimeout(r, 500))
    assert.equal(await requested(), 0, "question-nav jump across <= 480ms threshold does not fire requestEarlier")

    // 2. Press bare Space (scroll down) near the top after jumping to top: must not fire requestEarlier.
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!
      el.dispatchEvent(new CustomEvent("frizz:transcript-top"))
    })
    await new Promise((r) => setTimeout(r, 350))
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!
      el.focus()
      el.dispatchEvent(new KeyboardEvent("keydown", { key: " ", shiftKey: false, bubbles: true }))
    })
    await new Promise((r) => setTimeout(r, 250))
    assert.equal(await requested(), 0, "bare Space (scroll down) at the top does not re-arm requestEarlier")

    // 3. Deliberate upward wheel triggers page 1; extra coasting notches during the in-flight fetch must not
    // queue a phantom page 2 when the reader later scrolls down.
    await page.mouse.wheel({ deltaY: -200 })
    await page.waitForFunction(() => (window as unknown as { __scrollBack: { earlierPagesRequested(): number } }).__scrollBack.earlierPagesRequested() === 1, { timeout: 3000 })
    // Coast upward while page 1 is still in flight.
    await page.mouse.wheel({ deltaY: -200 })
    await page.mouse.wheel({ deltaY: -200 })
    await page.waitForFunction(() => (window as unknown as { __scrollBack: { earlierPagesServed(): number } }).__scrollBack.earlierPagesServed() === 1, { timeout: 3000 })
    await new Promise((r) => setTimeout(r, 250))
    // Now scroll DOWN away from the top: must not fire a second fetch.
    await page.mouse.wheel({ deltaY: 60 })
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(await requested(), 1, "coasting during fetch + scrolling down must not queue a phantom page 2")
    assert.equal(await served(), 1)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// HEAD-TRIM PRESERVATION WORKS EVEN WHEN PARKED IN THE TOP ~85PX.
// Previously captureReaderAnchor() picked head-anchor (0px sentinel) or earlier-history when parked near the
// top, so a live head-trim aligned a chrome row that never moves and let visible messages slide up unheld.
test("head-trim holds visible content steady when parked near the top", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
    await page.goto(`${baseUrl}/transcript-scroll-back-fixture.html?earlierDelay=0`, { waitUntil: "networkidle0" })
    await page.waitForSelector("[data-virtualized-transcript-scroll] [data-transcript-row-key]")
    await new Promise((r) => setTimeout(r, 400))

    // Jump to the top without loading earlier pages, then scroll down 50px so earlier-history (y=20..60)
    // still peeks into the top 10px of the pane (where captureReaderAnchor previously picked earlier-history).
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!
      el.dispatchEvent(new CustomEvent("frizz:transcript-top"))
    })
    await new Promise((r) => setTimeout(r, 350))
    const center = await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    })
    await page.mouse.move(center.x, center.y)
    await page.mouse.wheel({ deltaY: 50 })
    await new Promise((r) => setTimeout(r, 850))
    const before = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!
      const sr = scroller.getBoundingClientRect()
      const m1 = scroller.querySelectorAll<HTMLElement>("[data-transcript-source-id]")[1]
      return {
        scrollTop: Math.round(scroller.scrollTop),
        key: m1?.dataset.transcriptRowKey ?? "",
        top: m1 ? Math.round(m1.getBoundingClientRect().top - sr.top) : null,
      }
    })
    assert.ok(before.scrollTop >= 45 && before.scrollTop <= 55 && before.key && before.top !== null, `parked at st=${before.scrollTop}`)

    await page.evaluate(() => (window as unknown as { __scrollBack: { append(): void } }).__scrollBack.append())
    await new Promise((r) => setTimeout(r, 200))
    const after = await page.evaluate((key) => {
      const scroller = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!
      const sr = scroller.getBoundingClientRect()
      const m1 = scroller.querySelector<HTMLElement>(`[data-transcript-row-key="${key}"]`)
      return {
        scrollTop: Math.round(scroller.scrollTop),
        top: m1 ? Math.round(m1.getBoundingClientRect().top - sr.top) : null,
      }
    }, before.key)
    assert.ok(after.top !== null && Math.abs(after.top - before.top!) <= 2, `m1 stays put across head-trim (${before.top} -> ${after.top})`)
    assert.ok(after.scrollTop < before.scrollTop, `scrollTop compensated upward (${before.scrollTop} -> ${after.scrollTop})`)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

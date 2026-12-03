import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

// A FOLLOW-UP OPENS UNDER THE PICK THAT ASKED IT, AND CLOSES WHEN THE PICK GOES (RegisteredQuestionCards
// FollowUps, lib/presence; maintainer 2026-11-27: "conditional questions should animate in when an
// answer is selected. expand/collapse animation"). Until then a follow-up popped in and out with the pick.
// Driven on the fixture's ?tree=1 question, whose "Land it" opens two follow-ups and "Hold it" one, with
// the page's animations slowed so every frame of the motion can be read.
//
//   cd packages/web && nubx vite --port 5235 --strictPort &
//   FRIZZ_QUESTION_FOLLOW_UP_MOTION_E2E_URL=http://localhost:5235 nub run test packages/web/src/components/questionFollowUpMotion.e2e.test.ts
const baseUrl = process.env.FRIZZ_QUESTION_FOLLOW_UP_MOTION_E2E_URL

const CARD = "[data-question-id='qst_0002bbbb']"
/** Every transition runs at a fifth of its speed: 1.1s to open, 0.9s to close. */
const SLOW = 0.2

type Row = { phase: string; h: number; natural: number; opacity: number; blocked: boolean; text: string }
type Frame = { t: number; rows: Row[]; branch: boolean; rootTop: number }

/** Click the option reading `label` and record every frame until every follow-up is at rest (or `ms`). */
function pick(page: Page, label: string, ms = 3000): Promise<Frame[]> {
  return page.evaluate(
    async (card, l, limit) => {
      const root = document.querySelector(card)!
      const option = [...root.querySelectorAll("[data-question-option]")].find((o) => o.textContent?.includes(l))
      if (!option) throw new Error(`no option ${l}`)
      option.querySelector("button")!.click()
      const frames: Frame[] = []
      const t0 = performance.now()
      await new Promise<void>((done) => {
        const tick = () => {
          const rows = [...root.querySelectorAll<HTMLElement>("[data-question-followup]")].map((r) => ({
            phase: r.dataset.questionFollowup ?? "",
            h: r.getBoundingClientRect().height,
            natural: (r.firstElementChild as HTMLElement).scrollHeight,
            opacity: Number(getComputedStyle(r).opacity),
            blocked: getComputedStyle(r).pointerEvents === "none" && r.getAttribute("aria-hidden") === "true",
            text: (r.textContent ?? "").slice(0, 40),
          }))
          frames.push({ t: performance.now() - t0, rows, branch: !!root.querySelector("[data-question-branch]"), rootTop: root.getBoundingClientRect().top })
          const settled = frames.length > 2 && rows.every((r) => r.phase === "static")
          if (settled || performance.now() - t0 > limit) done()
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      return frames
    },
    CARD,
    label,
    ms,
  )
}

const named = (frame: Frame, text: string) => frame.rows.filter((r) => r.text.includes(text))

async function launch(reduced = false) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.setViewport({ width: 900, height: 1600 })
  // Staged picks live in the draft store, which mirrors into localStorage: clear it once per tab, so a
  // reload keeps the pick it is testing.
  await page.evaluateOnNewDocument(() => {
    if (!sessionStorage.getItem("cleared")) {
      localStorage.clear()
      sessionStorage.setItem("cleared", "1")
    }
  })
  if (reduced) await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
  const cdp = await page.createCDPSession()
  await cdp.send("Animation.enable")
  await cdp.send("Animation.setPlaybackRate", { playbackRate: SLOW })
  await page.goto(`${baseUrl}/registered-question-fixture.html?tree=1&font=sans`, { waitUntil: "networkidle0" })
  await page.waitForSelector(`${CARD} [data-question-option]`)
  return { browser, page, errors }
}

test("a pick opens its follow-ups, a switch trades them, and taking the pick back closes them", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { browser, page, errors } = await launch()
  try {
    // ── Open: both follow-ups grow from nothing to their full height, fading in, and the card above stays put ──
    const open = await pick(page, "Land it")
    const last = open.at(-1)!
    assert.equal(last.rows.length, 2, "two follow-ups under Land it")
    for (const row of last.rows) {
      assert.equal(row.phase, "static", "each comes to rest")
      assert.ok(Math.abs(row.h - row.natural) < 0.5, `at its full height (${row.h} of ${row.natural})`)
      assert.equal(row.opacity, 1)
    }
    const first = open.find((f) => f.rows.length > 0)!
    assert.ok(first.rows.every((r) => r.phase === "entering"), "they arrive entering")
    assert.ok(first.rows.every((r) => r.h < r.natural * 0.25), `and start near nothing (${first.rows.map((r) => r.h.toFixed(1))})`)
    const mid = open.filter((f) => f.rows.some((r) => r.h > 4 && r.h < r.natural - 4))
    assert.ok(mid.length >= 5, `the height is drawn in between, not snapped (${mid.length} frames mid-way)`)
    for (let i = 1; i < open.length; i++) {
      for (let j = 0; j < open[i].rows.length; j++) {
        assert.ok(open[i].rows[j].h >= (open[i - 1].rows[j]?.h ?? 0) - 0.5, "and it only grows")
      }
    }
    assert.ok(open.every((f) => f.rootTop === open[0].rootTop), "the question above does not move")

    // At rest a follow-up is a question of the SAME card, indented behind one rule (2026-12-02: "there
    // should be an indent on follow-ups … doesn't need to be a nested card"): 20px under the options above
    // it, the rule 12px in from the root's edge and level with the first follow-up's ask, the follow-ups
    // 25px in.
    const geometry = await page.evaluate((card) => {
      const article = document.querySelector(card)!
      const shell = article.firstElementChild!
      const texts = [...article.querySelectorAll("[data-question-text]")].map((n) => n.getBoundingClientRect())
      const grids = [...article.querySelectorAll("[data-question-grid]")].map((n) => n.getBoundingClientRect())
      const rule = article.querySelector("[data-question-branch] > span")!.getBoundingClientRect()
      return {
        lefts: texts.map((r) => r.left - texts[0].left),
        inside: [...article.querySelectorAll("[data-question-followup]")].every((row) => shell.contains(row)),
        gaps: texts.slice(1).map((r, i) => r.top - grids[i].bottom),
        rule: [rule.left - texts[0].left, rule.width, rule.top - texts[1].top, rule.bottom - grids.at(-1)!.bottom],
        rules: article.querySelectorAll("[data-question-branch]").length,
      }
    }, CARD)
    assert.deepEqual(geometry.lefts, [0, 25, 25], "the root, and its two follow-ups 25px in")
    assert.equal(geometry.inside, true, "the follow-ups are inside the root's card")
    assert.deepEqual(geometry.gaps, [20, 20], "20px under the options above")
    assert.equal(geometry.rules, 1, "one branch")
    assert.deepEqual(geometry.rule, [12, 1, 0, 0], "a 1px rule 12px in, from the first follow-up's ask to the last one's options")

    // ── Switch: the two old follow-ups close where they were, inert, while the new one opens below ──
    const swap = await pick(page, "Hold it")
    const during = swap.find((f) => f.rows.length === 3)
    assert.ok(during, "the old rows are still drawn while the new one opens")
    assert.deepEqual(during.rows.map((r) => r.phase), ["leaving", "leaving", "entering"])
    assert.deepEqual(during.rows.map((r) => r.blocked), [true, true, false], "a closing question takes no clicks and leaves the accessibility tree")
    // It closes from the height it rested at. An `inert` row grew 4.5px on its first frame here: Chrome
    // gives an inert textarea no baseline, which stretched the free-text row beside its letter.
    const rested = last.rows.map((r) => r.h)
    const firstLeaving = swap.find((f) => f.rows.some((r) => r.phase === "leaving"))!
    firstLeaving.rows.filter((r) => r.phase === "leaving").forEach((r, i) => assert.ok(r.h <= rested[i] + 0.5, `a closing row never grows (${r.h} after ${rested[i]})`))
    assert.match(during.rows[2].text, /What is blocking it/)
    const shrinking = named(swap.find((f) => named(f, "Tag a release")[0]?.h < named(swap[0], "Tag a release")[0]?.h - 4) ?? swap[0], "Tag a release")
    assert.ok(shrinking.length === 1, "the old follow-up shrinks before it goes")
    const done = swap.at(-1)!
    assert.deepEqual(done.rows.map((r) => [r.phase, r.text.includes("What is blocking it")]), [["static", true]], "and then only the new one is left")

    // ── Take the pick back: the follow-up closes, then the branch and its rule go ──
    const close = await pick(page, "Hold it")
    assert.ok(close.some((f) => f.rows.length === 1 && f.rows[0].phase === "leaving" && f.rows[0].h > 4), "it closes rather than vanishing")
    assert.equal(close.at(-1)!.rows.length, 0)
    assert.equal(close.at(-1)!.branch, false, "the branch and its rule go with the last follow-up")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("a card that opens with the pick already staged draws its follow-ups in place", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { browser, page, errors } = await launch()
  try {
    await pick(page, "Land it")
    // Every follow-up the page ever inserts, with the phase it was inserted in.
    await page.evaluateOnNewDocument(() => {
      const w = window as unknown as { __inserted: string[] }
      w.__inserted = []
      new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes) {
          if (!(n instanceof HTMLElement)) continue
          for (const row of [n, ...n.querySelectorAll<HTMLElement>("[data-question-followup]")]) {
            if (row.dataset.questionFollowup) w.__inserted.push(row.dataset.questionFollowup)
          }
        }
      }).observe(document, { childList: true, subtree: true })
    })
    await page.reload({ waitUntil: "networkidle0" })
    await page.waitForSelector(`${CARD} [data-question-followup]`)
    const inserted = await page.evaluate(() => (window as unknown as { __inserted: string[] }).__inserted)
    assert.ok(inserted.length >= 2, "the staged pick's follow-ups render on load")
    assert.ok(inserted.every((phase) => phase === "static"), `none replays its entrance (${inserted})`)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("under reduced motion a follow-up appears and goes at once", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { browser, page, errors } = await launch(true)
  try {
    const open = await pick(page, "Land it")
    const first = open.find((f) => f.rows.length > 0)!
    assert.ok(first.rows.every((r) => Math.abs(r.h - r.natural) < 0.5 && r.opacity === 1), "full height and opacity on the first frame")
    const close = await pick(page, "Land it")
    assert.ok(close.every((f) => f.rows.every((r) => r.h === 0 || r.phase !== "leaving")), "a leaving row takes no room")
    assert.equal(close.at(-1)!.rows.length, 0)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// EXPANDING A CONDITIONAL FOLLOW-UP NEVER SCROLLS OR FIRES A SCROLL EVENT (maintainer 2026-12-01:
// "When I click an answer on a question card and it expands out a conditional question beneath it, it
// should never scroll. It should never cause a scroll event."). Three mechanisms used to scroll here:
// QuestionBlockCard's `gridRef.current?.focus()` without `{ preventScroll: true }`, TanStack Virtual's
// `wasAtEnd` / `shouldAdjustScrollPositionOnItemSizeChange`, and ChatView's `syncTailFollow`.
async function clickAndMeasureScroll(page: Page, cardSelector: string, optionLabel: string, waitMs = 600) {
  const before = await page.evaluate((sel, label) => {
    const scroller = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!
    const card = document.querySelector<HTMLElement>(sel)!
    const option = [...card.querySelectorAll<HTMLElement>("[data-question-option]")].find((o) => o.textContent?.includes(label))
    if (!option) throw new Error(`no option ${label}`)
    const rect = option.getBoundingClientRect()
    const w = window as unknown as { __scrollEvents: Array<{ target: string; scrollTop: number; winY: number }>; __stopScroll?: () => void }
    w.__scrollEvents = []
    const onScroller = () => w.__scrollEvents.push({ target: "scroller", scrollTop: scroller.scrollTop, winY: window.scrollY })
    const onWin = () => w.__scrollEvents.push({ target: "window", scrollTop: scroller.scrollTop, winY: window.scrollY })
    scroller.addEventListener("scroll", onScroller)
    window.addEventListener("scroll", onWin)
    w.__stopScroll = () => {
      scroller.removeEventListener("scroll", onScroller)
      window.removeEventListener("scroll", onWin)
    }
    return {
      x: rect.left + Math.min(rect.width / 2, 120),
      y: rect.top + Math.min(rect.height / 2, 18),
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      winY: window.scrollY,
      cardTop: Math.round(card.getBoundingClientRect().top),
    }
  }, cardSelector, optionLabel)

  await page.mouse.click(before.x, before.y)
  await new Promise((r) => setTimeout(r, waitMs))

  return page.evaluate((sel, prev) => {
    const scroller = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!
    const card = document.querySelector<HTMLElement>(sel)!
    const w = window as unknown as { __scrollEvents: Array<{ target: string; scrollTop: number; winY: number }>; __stopScroll?: () => void }
    w.__stopScroll?.()
    return {
      before: { scrollTop: prev.scrollTop, scrollHeight: prev.scrollHeight, winY: prev.winY, cardTop: prev.cardTop },
      after: {
        scrollTop: scroller.scrollTop,
        scrollHeight: scroller.scrollHeight,
        winY: window.scrollY,
        cardTop: Math.round(card.getBoundingClientRect().top),
      },
      scrollEvents: w.__scrollEvents,
      followUpCount: card.querySelectorAll("[data-question-followup]").length,
    }
  }, cardSelector, before)
}

async function openBoundedTranscript(
  query: string,
  viewport: { width: number; height: number },
  opts: { reduced?: boolean; scrollTo?: "bottom" | number } = {},
) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.setViewport(viewport)
  await page.evaluateOnNewDocument(() => localStorage.clear())
  if (opts.reduced) await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
  await page.goto(`${baseUrl}/registered-question-fixture.html${query}`, { waitUntil: "networkidle0" })
  await page.waitForSelector("[data-virtualized-transcript-scroll]")
  await page.waitForSelector("[data-question-option]")
  // Bound <main> as ThreadPane/ThreadSheet/StandaloneThreadPage do so the transcript pane itself scrolls.
  await page.evaluate(() => {
    const main = document.querySelector("main")!
    main.style.display = "flex"
    main.style.flexDirection = "column"
    main.style.overflow = "hidden"
  })
  // Wait out the opening landing hold so the transcript is settled at rest before interaction.
  await new Promise((r) => setTimeout(r, 1100))
  if (opts.scrollTo !== undefined) {
    await page.evaluate((target) => {
      const scroller = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!
      scroller.scrollTop = target === "bottom" ? scroller.scrollHeight : target
    }, opts.scrollTo)
    await new Promise((r) => setTimeout(r, 200))
  }
  return { browser, page, errors }
}

test("expanding, switching, or collapsing a conditional follow-up never scrolls or fires a scroll event", { skip: !baseUrl, timeout: 120_000 }, async () => {
  // 1. Short viewport at the tail: expanding overflows the pane (used to scroll 348px over 23 scroll events).
  {
    const { browser, page, errors } = await openBoundedTranscript("?tree=1&font=sans", { width: 900, height: 550 })
    try {
      const expanded = await clickAndMeasureScroll(page, CARD, "Land it")
      assert.equal(expanded.followUpCount, 2, "follow-ups expanded")
      assert.ok(expanded.after.scrollHeight > expanded.before.scrollHeight, "transcript grew on expand")
      assert.deepEqual(expanded.scrollEvents, [], "zero scroll events on expand")
      assert.equal(expanded.after.scrollTop, expanded.before.scrollTop, "scrollTop unchanged on expand")
      assert.equal(expanded.after.winY, 0, "window unchanged on expand")
      assert.equal(expanded.after.cardTop, expanded.before.cardTop, "clicked card did not move on expand")

      const switched = await clickAndMeasureScroll(page, CARD, "Hold it")
      assert.equal(switched.followUpCount, 1, "switched to Hold it follow-up")
      assert.deepEqual(switched.scrollEvents, [], "zero scroll events on switch")
      assert.equal(switched.after.scrollTop, switched.before.scrollTop, "scrollTop unchanged on switch")
      assert.equal(switched.after.cardTop, switched.before.cardTop, "clicked card did not move on switch")

      const collapsed = await clickAndMeasureScroll(page, CARD, "Hold it")
      assert.equal(collapsed.followUpCount, 0, "follow-up collapsed")
      assert.deepEqual(collapsed.scrollEvents, [], "zero scroll events on collapse")
      assert.equal(collapsed.after.scrollTop, collapsed.before.scrollTop, "scrollTop unchanged on collapse")
      assert.equal(collapsed.after.cardTop, collapsed.before.cardTop, "clicked card did not move on collapse")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }

  // 2. Message spanning the top fold (NOT at bottom): expanding inside that message used to drag scrollTop down.
  {
    const fencedCard = "[data-question-id='qst_f3nc3d0001']"
    const { browser, page, errors } = await openBoundedTranscript("?fence=placed&font=sans", { width: 900, height: 500 }, { scrollTo: 260 })
    try {
      const expanded = await clickAndMeasureScroll(page, fencedCard, "SQLite")
      assert.equal(expanded.followUpCount, 1, "fenced follow-up expanded")
      assert.ok(expanded.after.scrollHeight > expanded.before.scrollHeight)
      assert.deepEqual(expanded.scrollEvents, [], "zero scroll events when message spans top fold")
      assert.equal(expanded.after.scrollTop, 260, "scrollTop stays at 260")
      assert.equal(expanded.after.cardTop, expanded.before.cardTop, "clicked card stays put")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }

  // 3. Scrollable transcript AT THE VERY BOTTOM (tail-following active, scrollTop > 0) when the answer is clicked.
  {
    const { browser, page, errors } = await openBoundedTranscript("?tree=1&font=sans", { width: 900, height: 430 }, { scrollTo: "bottom" })
    try {
      const atBottom = await page.evaluate(() => {
        const s = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!
        return { scrollTop: s.scrollTop, distance: s.scrollHeight - s.clientHeight - s.scrollTop }
      })
      assert.ok(atBottom.scrollTop > 0, `must start scrolled down (scrollTop=${atBottom.scrollTop})`)
      assert.ok(atBottom.distance <= 1, `must start at the very bottom (distance=${atBottom.distance})`)
      const expanded = await clickAndMeasureScroll(page, CARD, "Land it")
      assert.equal(expanded.followUpCount, 2)
      assert.ok(expanded.after.scrollHeight > expanded.before.scrollHeight)
      assert.deepEqual(expanded.scrollEvents, [], "zero scroll events when expanding from scrolled bottom")
      assert.equal(expanded.after.scrollTop, expanded.before.scrollTop)
      assert.equal(expanded.after.cardTop, expanded.before.cardTop)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }

  // 4. Multi-question transcript (mid-scroll): clicking an option whose grid extends past the viewport edge.
  {
    const { browser, page, errors } = await openBoundedTranscript("?many=1&font=sans", { width: 900, height: 600 }, { scrollTo: "bottom" })
    try {
      const beforeScroll = await page.evaluate((sel) => {
        const scroller = document.querySelector<HTMLElement>("[data-virtualized-transcript-scroll]")!
        const card = document.querySelector<HTMLElement>(sel)!
        const r = card.getBoundingClientRect()
        const sr = scroller.getBoundingClientRect()
        if (r.top < sr.top + 20 || r.bottom > sr.bottom) scroller.scrollTop += r.top - sr.top - 40
        return scroller.scrollTop
      }, CARD)
      await new Promise((r) => setTimeout(r, 150))
      const expanded = await clickAndMeasureScroll(page, CARD, "Land it")
      assert.equal(expanded.followUpCount, 2)
      assert.deepEqual(expanded.scrollEvents, [], "zero scroll events in multi-question transcript")
      assert.equal(expanded.after.scrollTop, beforeScroll)
      assert.equal(expanded.after.cardTop, expanded.before.cardTop)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }

  // 5. Reduced motion: follow-up snaps to full height on the very first commit, still zero scroll events.
  {
    const { browser, page, errors } = await openBoundedTranscript("?tree=1&font=sans", { width: 900, height: 550 }, { reduced: true })
    try {
      const expanded = await clickAndMeasureScroll(page, CARD, "Land it", 350)
      assert.equal(expanded.followUpCount, 2)
      assert.ok(expanded.after.scrollHeight > expanded.before.scrollHeight)
      assert.deepEqual(expanded.scrollEvents, [], "zero scroll events under reduced motion")
      assert.equal(expanded.after.scrollTop, expanded.before.scrollTop)
      assert.equal(expanded.after.cardTop, expanded.before.cardTop)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
})

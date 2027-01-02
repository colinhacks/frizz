import assert from "node:assert/strict"
import test, { after } from "node:test"
import type { Browser, CDPSession, Page } from "puppeteer"

// THE PHONE'S BOTTOM SHEET LEAVES AS IT ARRIVES, AND A SWIPE DOWN CLOSES IT (lib/sheetMotion.tsx), driven
// on sheet-motion-fixture.html at 390×844 with real touch input:
// - a swipe past the threshold closes it, and it stays mounted while it slides out;
// - a leaving sheet takes no taps, although Radix writes an inline `pointer-events: auto` on its layers;
// - a swipe on a sheet whose owner refuses the close springs back and leaves the sheet usable, rather
//   than sliding off a sheet that stays open, modal and invisible (colinhacks/frizz#157 review);
// - a flick closes it from a short distance, and a pull that starts in a list scrolled down scrolls it;
// - a leaving sheet holds no focus trap: a tap that closes it and focuses a field (Take back to edit) keeps
//   the caret in the field through the exit and after it, and so does the new-thread page for a field
//   tapped while it slides away.
//
// Skipped unless a Vite URL serving the fixtures is provided: `nub run test:e2e` sets it, or start `vite`
// in packages/web and set FRIZZ_SHEET_MOTION_E2E_URL to its origin.
const baseUrl = process.env.FRIZZ_SHEET_MOTION_E2E_URL

let sharedBrowser: Browser | undefined
after(async () => {
  if (!sharedBrowser) return
  const b = sharedBrowser
  sharedBrowser = undefined
  await b.close()
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const SHEET = "[data-fixture-sheet]"

async function openPage(query = "") {
  if (!sharedBrowser) {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    sharedBrowser = await launchHeadless({ protocolTimeout: 30_000 })
  }
  const context = await sharedBrowser.createBrowserContext()
  const page = await context.newPage()
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  const errors: string[] = []
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.goto(`${baseUrl}/sheet-motion-fixture.html${query}`, { waitUntil: "networkidle0" })
  await page.tap("[data-open-sheet]")
  await page.waitForSelector(`${SHEET}[data-sheet-phase="open"]`)
  // The 380ms rise, so the sheet is at rest.
  await sleep(500)
  return { page, errors, close: () => context.close() }
}

// The sheet's offset from its resting place, from its computed transform.
const offset = (page: Page) => page.$eval(SHEET, (el) => Math.round(new DOMMatrixReadOnly(getComputedStyle(el).transform).m42))
const requests = (page: Page) => page.$eval("[data-requests]", (el) => Number(el.getAttribute("data-requests")))

// A finger down on the grab bar, dragged down `distance` in 30px steps, then lifted, after holding still
// for `hold` ms.
async function swipe(page: Page, cdp: CDPSession, distance: number, hold = 0) {
  const box = await page.$eval(SHEET, (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + 8 }
  })
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: box.x, y }] })
  await touch("touchStart", box.y)
  for (let moved = 30; moved <= distance; moved += 30) {
    await touch("touchMove", box.y + moved)
    await sleep(16)
  }
  if (hold) await sleep(hold)
  await touch("touchEnd", box.y + distance)
}

test("a swipe down closes the sheet, which slides out before it unmounts and takes no taps meanwhile", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage()
  try {
    const cdp = await page.createCDPSession()
    await swipe(page, cdp, 240)
    assert.equal(await requests(page), 1, "the swipe asked the owner to close")
    await sleep(60)
    assert.equal(await page.$eval(SHEET, (el) => el.getAttribute("data-sheet-phase")), "leaving", "still mounted, leaving")
    // Radix puts an inline `pointer-events: auto` on the overlay and content; the leaving rule beats it.
    assert.equal(await page.$eval(SHEET, (el) => getComputedStyle(el).pointerEvents), "none", "the leaving sheet ignores taps")
    const scrim = await page.$eval(SHEET, (el) => (el.previousElementSibling ? getComputedStyle(el.previousElementSibling).pointerEvents : "missing"))
    assert.equal(scrim, "none", "the leaving scrim ignores taps")
    await page.waitForSelector(SHEET, { hidden: true, timeout: 2_000 })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a swipe on a sheet whose owner refuses the close springs back, and the sheet stays usable", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage("?refuse")
  try {
    const cdp = await page.createCDPSession()
    await swipe(page, cdp, 300)
    assert.equal(await requests(page), 1, "the swipe asked the owner to close")
    // Back up on the sheet's own 380ms entrance curve.
    await sleep(700)
    assert.equal(await page.$eval(SHEET, (el) => el.getAttribute("data-sheet-phase")), "open")
    assert.equal(await offset(page), 0, "the sheet is back at rest, not off screen")
    const scrimOpacity = await page.$eval(SHEET, (el) => (el.previousElementSibling ? getComputedStyle(el.previousElementSibling).opacity : "missing"))
    assert.equal(scrimOpacity, "1", "the scrim is back")
    assert.equal(await page.$eval(SHEET, (el) => getComputedStyle(el).pointerEvents), "auto", "its rows take taps")
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a pull short of the threshold, held still before it lifts, springs back without asking to close", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage()
  try {
    const cdp = await page.createCDPSession()
    // Fast enough to be a flick had it lifted while moving; the pause makes it a release.
    await swipe(page, cdp, 90, 200)
    await sleep(700)
    assert.equal(await requests(page), 0)
    assert.equal(await offset(page), 0)
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a flick closes the sheet from a short distance", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage()
  try {
    const cdp = await page.createCDPSession()
    // 30px every 16ms, lifted while still moving.
    await swipe(page, cdp, 90)
    assert.equal(await requests(page), 1)
    await page.waitForSelector(SHEET, { hidden: true, timeout: 2_000 })
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a pull that starts in a list scrolled down scrolls the list and leaves the sheet up", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage()
  try {
    const list = await page.$eval(`${SHEET} [data-scroll-view]`, (el) => {
      el.scrollTop = 300
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, scrolled: el.scrollTop }
    })
    assert.ok(list.scrolled > 200, `the fixture's list scrolls (it reached ${list.scrolled}px)`)
    const cdp = await page.createCDPSession()
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: list.x, y }] })
    await touch("touchStart", list.y)
    let midway = -1
    for (let moved = 25; moved <= 250; moved += 25) {
      await touch("touchMove", list.y + moved)
      if (moved === 125) midway = await offset(page)
      await sleep(30)
    }
    await touch("touchEnd", list.y + 250)
    assert.equal(midway, 0, "the panel stays put while the list scrolls")
    await sleep(600)
    assert.equal(await requests(page), 0)
    assert.equal(await page.$eval(SHEET, (el) => el.getAttribute("data-sheet-phase")), "open")
    assert.ok(await page.$eval(`${SHEET} [data-scroll-view]`, (el) => el.scrollTop) < list.scrolled, "the list scrolled back")
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

test("a tap that closes the sheet and focuses a field on the page keeps the field focused through the exit", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage()
  try {
    await page.tap("[data-close-and-focus]")
    const focused = () => page.evaluate(() => document.activeElement?.hasAttribute("data-page-field") ?? false)
    assert.equal(await page.$eval(SHEET, (el) => el.getAttribute("data-sheet-phase")), "leaving", "still drawn, leaving")
    assert.equal(await focused(), true, "the field has the focus as the sheet starts to leave")
    await page.waitForSelector(SHEET, { hidden: true, timeout: 2_000 })
    // Past the unmount, when Radix would hand the focus back to the sheet's opener.
    await sleep(100)
    assert.equal(await focused(), true, "and keeps it once the sheet is gone")
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

// The new-thread page, on dispatch-composer-profile-fixture.html with the sidebar's prompt box under it: a
// tap on that box while the page slides away keeps the box focused once the page unmounts, rather than the
// page handing the focus back to the button that opened it (colinhacks/frizz#157 review).
test("a field tapped while the phone's new-thread page slides away keeps the focus once the page is gone", { skip: !baseUrl, timeout: 60_000 }, async () => {
  if (!sharedBrowser) {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    sharedBrowser = await launchHeadless({ protocolTimeout: 30_000 })
  }
  const context = await sharedBrowser.createBrowserContext()
  const page = await context.newPage()
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(String(e)))
  try {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone&sidebar`, { waitUntil: "networkidle0" })
    const PAGE = "[role=dialog] [data-phone-new-thread]"
    const field = "[data-fixture-sidebar] textarea"
    await page.waitForSelector(field)
    await page.tap("[data-fixture-open-new-thread]")
    // The page has arrived once its prompt holds the focus.
    await page.waitForFunction(() => document.activeElement?.closest("[role=dialog]")?.querySelector("textarea") === document.activeElement, { timeout: 5_000 })
    assert.equal(await page.evaluate(() => document.activeElement?.closest("[role=dialog]") !== null), true, "the page's prompt has the focus")
    await page.tap("[data-phone-new-thread-close]")
    assert.equal(await page.$eval("[role=dialog]", (el) => el.getAttribute("data-sheet-phase")), "leaving", "still drawn, leaving")
    await page.tap(field)
    const focused = () => page.$eval(field, (el) => document.activeElement === el)
    assert.equal(await focused(), true, "the tapped field has the focus while the page leaves")
    await page.waitForSelector(PAGE, { hidden: true, timeout: 2_000 })
    // Past the unmount, when the page would hand the focus back to the button that opened it.
    await sleep(100)
    assert.equal(await focused(), true, "and keeps it once the page is gone")
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
})

// Safari draws nothing while it raises the keyboard, so on an iPhone the page starts its slide once the keyboard is
// coming up (lib/focusInTap keyboardRising). Headless Chrome raises none: this says it is iOS, and each test sends
// the visual viewport's resize itself, or never does, as with a hardware keyboard.
async function openIPhoneBoard() {
  if (!sharedBrowser) {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    sharedBrowser = await launchHeadless({ protocolTimeout: 30_000 })
  }
  const context = await sharedBrowser.createBrowserContext()
  const page = await context.newPage()
  // isIOSWebKit's other sign, a Mac with a touch screen: headless Chrome hangs on this page under an iPhone's name.
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel" })
    Object.defineProperty(navigator, "maxTouchPoints", { get: () => 5 })
  })
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone&sidebar`, { waitUntil: "networkidle0" })
  await page.waitForSelector("[data-fixture-sidebar] textarea")
  return { page, close: () => context.close() }
}

for (const keyboard of [true, false]) {
  test(`an iPhone's new-thread page ${keyboard ? "slides once the keyboard is coming up" : "slides without a keyboard that never comes"}`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const { page, close } = await openIPhoneBoard()
    try {
      const seen = await page.evaluate((keyboard) => new Promise<string[]>((resolve) => {
        const order: string[] = []
        const watch = new MutationObserver(() => {
          const phase = document.querySelector("[role=dialog]")?.getAttribute("data-sheet-phase")
          if (!phase || order.at(-1) === phase) return
          order.push(phase)
          if (phase === "entering" && keyboard) setTimeout(() => {
            order.push("keyboard")
            window.visualViewport!.dispatchEvent(new Event("resize"))
          }, 100)
          if (phase !== "open") return
          watch.disconnect()
          resolve(order)
        })
        watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-sheet-phase"] })
        document.querySelector<HTMLElement>("[data-fixture-open-new-thread]")!.click()
      }), keyboard)
      assert.deepEqual(seen, keyboard ? ["entering", "keyboard", "open"] : ["entering", "open"])
      // Typed while the page is on its way, then once it has arrived: all of it reaches the prompt, in order.
      const box = "[role=dialog] textarea"
      assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-keyboard-hold")), true, "the stand-in still holds the keyboard")
      await page.keyboard.type("Fix the")
      await page.waitForFunction((box) => document.activeElement === document.querySelector(box), {}, box)
      await page.keyboard.type(" search")
      assert.equal(await page.$eval(box, (el) => (el as HTMLTextAreaElement).value), "Fix the search")
      // Opened again on that draft, left with a word selected: what is typed early goes beside it.
      await page.$eval(box, (el) => (el as HTMLTextAreaElement).setSelectionRange(0, 3))
      await page.keyboard.press("Escape")
      await page.waitForSelector("[role=dialog]", { hidden: true })
      await page.evaluate(() => document.querySelector<HTMLElement>("[data-fixture-open-new-thread]")!.click())
      await page.keyboard.type("up")
      await page.waitForFunction((box) => document.activeElement === document.querySelector(box), {}, box)
      // And what follows goes on from there, not from the end of the draft.
      await page.keyboard.type("!")
      assert.equal(await page.$eval(box, (el) => (el as HTMLTextAreaElement).value), "Fixup! the search")
    } finally {
      await close()
    }
  })
}

// The first keyboard after Safari launches takes about a second, and no frame runs until it is up. The field holding
// it lets go on a timer, which runs on, so the time it has must not be spent before the slide starts.
test("an iPhone's new-thread page keeps a keyboard that took over a second", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, close } = await openIPhoneBoard()
  try {
    const lost = await page.evaluate(() => new Promise<boolean>((resolve) => {
      const frame = window.requestAnimationFrame.bind(window)
      const thaw = performance.now() + 1_200
      window.requestAnimationFrame = (run) => frame(function held(at): void { if (performance.now() < thaw) frame(held); else run(at) })
      document.querySelector<HTMLElement>("[data-fixture-open-new-thread]")!.click()
      const held = document.activeElement!
      // To the prompt, or to nothing, which puts an iPhone's keyboard away.
      held.addEventListener("blur", (event) => resolve(!((event as FocusEvent).relatedTarget instanceof HTMLTextAreaElement)), { once: true })
    }))
    assert.equal(lost, false, "the prompt took the focus straight from the field holding the keyboard")
  } finally {
    await close()
  }
})

test("while an iPhone's new-thread page waits for the keyboard, Escape closes it at once and a second press leaves it opening", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, close } = await openIPhoneBoard()
  try {
    // No keyboard comes in this test. 200ms in is inside the wait for one (lib/focusInTap RISE_MS).
    const phaseSoonAfterTheTap = () => page.evaluate(() => {
      document.querySelector<HTMLElement>("[data-fixture-open-new-thread]")!.click()
      return new Promise<string | undefined>((resolve) => setTimeout(() => resolve(document.querySelector<HTMLElement>("[role=dialog]")?.dataset.sheetPhase), 200))
    })
    const left = await page.evaluate(() => new Promise<string[]>((resolve) => {
      document.querySelector<HTMLElement>("[data-fixture-open-new-thread]")!.click()
      setTimeout(() => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
        // Before the timer that ends an exit with no transition (lib/sheetMotion EXIT_FALLBACK_MS).
        setTimeout(() => resolve([...document.querySelectorAll("[role=dialog], [data-keyboard-hold]")].map((el) => el.tagName)), 200)
      }, 50)
    }))
    assert.deepEqual(left, [], "the page is gone, and the field holding the keyboard with it")

    const arrived = () => page.waitForFunction(() => document.activeElement?.closest("[role=dialog]") != null, { timeout: 5_000 })
    // A page that asked for no keyboard says nothing of whether one comes: the next still waits.
    await page.click("[data-fixture-open-with-files]")
    await arrived()
    await page.keyboard.press("Escape")
    await page.waitForSelector("[role=dialog]", { hidden: true, timeout: 2_000 })
    assert.equal(await phaseSoonAfterTheTap(), "entering")
    await page.touchscreen.tap(195, 700)
    await arrived()
    assert.equal(await page.$eval("[role=dialog]", (el) => el.getAttribute("data-sheet-phase")), "open")
    await page.keyboard.press("Escape")
    await page.waitForSelector("[role=dialog]", { hidden: true, timeout: 2_000 })
    assert.equal(await phaseSoonAfterTheTap(), "open", "a page after one no keyboard came for does not wait for it")
  } finally {
    await close()
  }
})

// Press, and stop the page crossing it starts at 90ms, for as many readings as a test wants. A sleep and then a
// round trip per reading raced the fade, and lost on a busy machine: the old page was gone before it was looked at.
// The old page's arrival is heard in the commit that draws it, before a frame of the crossing has run.
async function midCrossing(page: Page, press: () => Promise<void>, read: () => Promise<unknown>): Promise<void> {
  const held = await page.evaluateHandle(() => {
    const crossing = new Promise<Animation[]>((resolve) => {
      const watch = new MutationObserver(() => {
        if (!document.querySelector("[data-page-leaving]")) return
        watch.disconnect()
        const animations = document.getAnimations()
        for (const animation of animations) {
          animation.pause()
          animation.currentTime = 90
        }
        resolve(animations)
      })
      watch.observe(document.body, { childList: true, subtree: true })
    })
    return { crossing }
  })
  await press()
  await held.evaluate(({ crossing }) => crossing)
  await read()
  // Only what is still held: `play` would start one that turning back has cancelled over again.
  await held.evaluate(async ({ crossing }) => { for (const animation of await crossing) if (animation.playState === "paused") animation.play() })
}

// A SHEET THAT PAGES MOVES BETWEEN ITS PAGES (lib/sheetMotion usePageCrossing), on sheet-motion-fixture.html
// `?pages`: a short list whose row steps on to a taller page, and that page's ‹ back. Each way the sheet's top
// passes through the heights between the two pages rather than jumping, the old page is drawn over
// the new one (inert, hidden from assistive tech) while it fades, and both settle where a sheet opened on
// that page would. It gets there without animating anything that lays the page out.
test("a sheet that pages slides to the new page's height and crosses the old page out, both ways", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage("?pages")
  try {
    // How much of the sheet stands on the screen: it slides there, so its own box is not what is seen.
    const height = () => page.$eval(SHEET, (el) => Math.round(innerHeight - el.getBoundingClientRect().top))
    const reaches = () => page.$eval(SHEET, (el) => el.getBoundingClientRect().bottom >= innerHeight - 0.5)
    // What the crossing animates. A height, or anything else that lays the page out, runs on the main thread every
    // frame, and drew three to seven positions of this move on a slow iPhone (lib/sheetMotion slideSheet).
    const animated = () => page.$eval(SHEET, (el) => [...new Set(el.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition))
      .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k))))].filter((k) => !["offset", "computedOffset", "easing", "composite"].includes(k)).sort())
    const ghost = () => page.$eval(SHEET, (el) => {
      const g = el.querySelector("[data-page-leaving]")
      return g ? { hidden: g.getAttribute("aria-hidden"), inert: g.hasAttribute("inert") } : null
    })
    // The copy lies over the live page's scroller while the panel resizes: the same top (each drifts sideways).
    const over = () => page.$eval(SHEET, (el) => {
      const g = el.querySelector("[data-page-leaving]")!.getBoundingClientRect()
      const live = el.querySelector("[data-scroll-view]")!.getBoundingClientRect()
      return Math.round(g.top - live.top)
    })
    const list = await height()
    let mid = 0
    await midCrossing(page, () => page.tap("[data-fixture-step]"), async () => {
      mid = await height()
      assert.deepEqual(await animated(), ["opacity", "transform", "translate"], "the crossing moves on the compositor alone")
      assert.deepEqual(await ghost(), { hidden: "true", inert: true }, "the list is drawn, inert, while it leaves")
      assert.equal(await over(), 0, "over the new page, where the list was in the panel")
    })
    await sleep(600)
    const detail = await height()
    assert.ok(detail > list + 200, `the project's page is taller (${list} → ${detail})`)
    assert.ok(mid > list + 5 && mid < detail - 5, `mid-way the panel is between the pages, not at either (${list} → ${mid} → ${detail})`)
    assert.equal(await ghost(), null, "the list's copy is gone once it has faded")
    assert.equal(await page.$$eval("[data-fixture-commit]", (rows) => rows.length), 7)

    await midCrossing(page, () => page.tap("[data-sheet-back]"), async () => {
      const back = await height()
      assert.deepEqual(await animated(), ["opacity", "transform", "translate"], "and so does the way back")
      assert.equal(await reaches(), true, "a sinking sheet still reaches the bottom of the screen")
      assert.ok(back < detail - 5 && back > list + 5, `back, mid-way the panel is between the pages (${detail} → ${back} → ${list})`)
      assert.notEqual(await ghost(), null, "the project's page is drawn while it leaves")
      assert.equal(await over(), 0, "over the list, where the project's page was")
    })
    await sleep(600)
    assert.equal(await height(), list, "and the sheet settles at the list's own height")
    assert.equal(await page.$eval(SHEET, (el) => (el as HTMLElement).style.paddingBottom), "", "with nothing of the slide left on it")
    assert.equal(await ghost(), null)
    assert.equal(await page.$$eval("[data-fixture-step]", (rows) => rows.length), 2, "only the live list takes taps")
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

// `?pages=foot`: a button under both pages, as an approval's Allow is when the next request takes the sheet over.
// The sheet slides and the button does not, so a finger on its way to it is never led off it, turned back
// mid-way included. With no button under them, the empty strip there holds still too: the keyboard's height is
// measured from it (lib/keyboardInset).
for (const { what, query, held } of [
  { what: "buttons hold", query: "?pages=foot", held: "[data-fixture-act]" },
  { what: "keyboard strip, with no buttons over it, holds", query: "?pages", held: "[data-sheet-foot]" },
]) test(`a paging sheet's ${what} still while the sheet slides between its pages`, { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage(query)
  try {
    // Each frame's held and sheet tops until `ms` have passed, from the tap on `selector`.
    const watch = (selector: string, ms: number) => page.evaluate((sheet, held, selector, ms) => new Promise<{ held: number; sheet: number }[]>((resolve) => {
      const out: { held: number; sheet: number }[] = []
      const top = (s: string) => document.querySelector(s)!.getBoundingClientRect().top
      const started = performance.now()
      const tick = () => {
        out.push({ held: top(held), sheet: top(sheet) })
        if (performance.now() - started < ms) requestAnimationFrame(tick)
        else resolve(out)
      }
      document.querySelector<HTMLElement>(selector)!.click()
      requestAnimationFrame(tick)
    }), SHEET, held, selector, ms)
    const rest = await page.$eval(held, (el) => el.getBoundingClientRect().top)
    for (const [selector, ms] of [["[data-fixture-step]", 500], ["[data-sheet-back]", 500], ["[data-fixture-step]", 120], ["[data-sheet-back]", 500]] as const) {
      const frames = await watch(selector, ms)
      assert.ok(new Set(frames.map((f) => Math.round(f.sheet))).size > 3, `the sheet slides after ${selector}`)
      const strayed = Math.max(...frames.map((f) => Math.abs(f.held - rest)))
      assert.ok(strayed < 1, `${held} stays where it was after ${selector} (${strayed.toFixed(1)}px off)`)
    }
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

// Closed while it still slides down to a shorter page, the sheet keeps going down: the slide ends part-way
// through the exit, and what it cleans up must not move the sheet.
for (const wait of [60, 160, 235]) {
  test(`a sheet closed ${wait}ms into the way back never rises again`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const { page, errors, close } = await openPage("?pages=foot")
    try {
      await page.tap("[data-fixture-step]")
      await sleep(600)
      const tops = await page.evaluate((selector, wait) => new Promise<number[]>((resolve) => {
        const tops: number[] = []
        const sheet = document.querySelector<HTMLElement>(selector)!
        document.querySelector<HTMLElement>("[data-sheet-back]")!.click()
        const started = performance.now()
        let closed = false
        const tick = () => {
          if (!closed && performance.now() - started >= wait) {
            closed = true
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
          }
          if (!sheet.isConnected) return resolve(tops)
          tops.push(sheet.getBoundingClientRect().top)
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }), SHEET, wait)
      const rise = Math.max(...tops.slice(1).map((top, i) => tops[i] - top))
      assert.ok(rise < 1, `the sheet rose ${rise.toFixed(1)}px on its way out: ${tops.map(Math.round).join(" ")}`)
      assert.ok(tops.at(-1)! > 800, `it left by the bottom (${tops.at(-1)})`)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
}

// The desktop's paging dialog crosses its pages the same way, and its own height glide (ui/Dialog
// useGlideHeight) measures only the live page: the old page's copy lying over it adds nothing, so the
// dialog lands on the new page's height each way.
test("a paging dialog crosses its pages and glides to the live page's height, not the copy's", { skip: !baseUrl, timeout: 60_000 }, async () => {
  if (!sharedBrowser) {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    sharedBrowser = await launchHeadless({ protocolTimeout: 30_000 })
  }
  const context = await sharedBrowser.createBrowserContext()
  const page = await context.newPage()
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(String(e)))
  try {
    await page.setViewport({ width: 1200, height: 900 })
    await page.goto(`${baseUrl}/sheet-motion-fixture.html?dialog`, { waitUntil: "networkidle0" })
    await page.click("[data-open-dialog]")
    await page.waitForSelector('[role=dialog][data-sheet-phase="open"]')
    await sleep(300)
    const PANEL = "[role=dialog]"
    const height = () => page.$eval(PANEL, (el) => Math.round(el.getBoundingClientRect().height))
    const ghost = () => page.$eval(PANEL, (el) => el.querySelector("[data-page-leaving]") !== null)
    const list = await height()
    // Where the glide is headed, read while the copy is still on screen.
    const target = () => page.$eval(PANEL, (el) => Math.round(Number.parseFloat((el as HTMLElement).style.height)))
    let heading = 0
    await midCrossing(page, () => page.click("[data-fixture-step]"), async () => {
      assert.equal(await ghost(), true, "the list is drawn while it leaves")
      heading = await target()
    })
    await sleep(600)
    assert.equal(await ghost(), false)
    const icons = await height()
    // Header 44 + six 44px rows: the copy of the one-row list would have added its own height on top.
    assert.equal(icons - list, 5 * 44, `the dialog grew by the five rows it gained (${list} → ${icons})`)
    assert.equal(heading, icons, "it glided straight there, never past it to make room for the copy")
    await midCrossing(page, () => page.click("[data-dialog-back]"), async () => {
      assert.equal(await ghost(), true, "the icons are drawn while they leave")
      assert.equal(await target(), list, "and straight back down")
    })
    await sleep(600)
    assert.equal(await height(), list, "and back at the list's height")
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
})

// One dialog swapped for another (a list, then its form) keeps its scrim and grows from the old panel's size
// into its own (ui/Dialog useMorphFromDropped), with the old contents fading out over it, rather than changing
// size in one frame.
test("a dialog swapped for another grows out of it, the scrim never dipping", { skip: !baseUrl, timeout: 60_000 }, async () => {
  if (!sharedBrowser) {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    sharedBrowser = await launchHeadless({ protocolTimeout: 30_000 })
  }
  const context = await sharedBrowser.createBrowserContext()
  const page = await context.newPage()
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(String(e)))
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()) })
  try {
    await page.setViewport({ width: 1200, height: 900 })
    await page.goto(`${baseUrl}/sheet-motion-fixture.html?swap`, { waitUntil: "networkidle0" })
    await page.click("[data-open-dialog]")
    await page.waitForSelector('[role=dialog][data-sheet-phase="open"]')
    await sleep(300)
    const size = () => page.$eval("[role=dialog]", (el) => {
      const r = el.getBoundingClientRect()
      return { w: Math.round(r.width), h: Math.round(r.height), ghost: el.querySelector("[data-page-leaving]") !== null, scrim: getComputedStyle(document.querySelector(".dialog-scrim")!).opacity }
    })
    const list = await size()
    let mid = list
    await midCrossing(page, () => page.click("[data-fixture-step]"), async () => { mid = await size() })
    await sleep(600)
    const form = await size()
    assert.equal(form.w, 640)
    assert.ok(form.h > list.h + 200, `the form is taller (${list.h} → ${form.h})`)
    assert.ok(mid.w > list.w + 5 && mid.w < form.w - 5, `mid-way the width is between the two (${list.w} → ${mid.w} → ${form.w})`)
    assert.ok(mid.h > list.h + 5 && mid.h < form.h - 5, `and so is the height (${list.h} → ${mid.h} → ${form.h})`)
    assert.equal(mid.ghost, true, "the list's contents are drawn while they fade")
    assert.equal(mid.scrim, "1", "the scrim stays as it was")
    assert.equal(form.ghost, false)
    assert.equal(await page.$$eval("[role=dialog]", (d) => d.length), 1, "one dialog, not two")

    let back = form
    await midCrossing(page, () => page.click("[data-dialog-back]"), async () => { back = await size() })
    assert.ok(back.w < form.w - 5 && back.w > list.w + 5, `back, it shrinks through the sizes between (${form.w} → ${back.w} → ${list.w})`)
    await sleep(600)
    const end = await size()
    assert.deepEqual([end.w, end.h, end.ghost], [list.w, list.h, false], "and lands on the list's own size")
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
})

// Turning back while a page is still arriving hands over what was on screen: the copy of the page that was
// arriving starts as faint as it was, rather than fully drawn (colinhacks/frizz#275 review).
test("a page turned back from before it has arrived leaves as faint as it was", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { page, errors, close } = await openPage("?pages")
  try {
    let arriving = 0
    let copies: number[] = []
    await midCrossing(page, () => page.tap("[data-fixture-step]"), async () => ({ arriving, copies } = await page.$eval(SHEET, async (sheet) => {
      const arriving = Number(getComputedStyle(sheet.querySelector("[data-scroll-view]:not([data-page-leaving])")!).opacity)
      ;(sheet.querySelector("[data-sheet-back]") as HTMLElement).click()
      await new Promise(requestAnimationFrame)
      // The project's page is the copy holding its Back button; the list's own copy may still be fading beside it.
      return { arriving, copies: [...sheet.querySelectorAll("[data-page-leaving]:has([data-sheet-back])")].map((el) => Number(getComputedStyle(el).opacity)) }
    })))
    assert.ok(arriving < 0.9, `the project's page is still arriving when Back is pressed (${arriving})`)
    assert.equal(copies.length, 1, "the project's page is drawn while it leaves")
    assert.ok(copies[0] <= arriving + 0.1, `the project's page leaves from where it was (${arriving} → ${copies[0]})`)
    await sleep(800)
    assert.equal(await page.$$eval(`${SHEET} [data-page-leaving]`, (els) => els.length), 0, "every copy is gone once it has faded")
    assert.deepEqual(errors, [])
  } finally {
    await close()
  }
})

// A dialog swapped for another leaves from where its body was scrolled, not from its top.
test("a swapped dialog's leaving copy keeps its scroll", { skip: !baseUrl, timeout: 60_000 }, async () => {
  if (!sharedBrowser) {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    sharedBrowser = await launchHeadless({ protocolTimeout: 30_000 })
  }
  const context = await sharedBrowser.createBrowserContext()
  const page = await context.newPage()
  try {
    await page.setViewport({ width: 1200, height: 700 })
    await page.goto(`${baseUrl}/sheet-motion-fixture.html?swap&long`, { waitUntil: "networkidle0" })
    await page.click("[data-open-dialog]")
    await page.waitForSelector('[role=dialog][data-sheet-phase="open"]')
    await sleep(300)
    const read = await page.$eval("[role=dialog] [data-dialog-body]", (el) => {
      el.scrollTop = el.scrollHeight
      return el.scrollTop
    })
    assert.ok(read > 200, `the list scrolls (${read})`)
    let copy = 0
    // Clicked where it is, without scrolling it into view first.
    await midCrossing(page, () => page.$eval("[data-fixture-step]", (el) => (el as HTMLElement).click()), async () => {
      copy = await page.$eval("[role=dialog] [data-page-leaving] [data-dialog-body]", (el) => el.scrollTop)
    })
    assert.equal(copy, read, "the copy is as far down as the list was")
  } finally {
    await context.close()
  }
})

// THE KEYBOARD RISES WHILE THE SHEET IS STILL SLIDING to a shorter page: a thread's Rename, from the ⋯ sheet's
// long list. The page, the keyboard's strip and the height the slide holds are together more than the sheet may
// stand, and the strip, measured by its own bottom, read its overflow as more keyboard: the title and the field
// were squeezed to nothing over a lone Save (2026-12-23). Headless Chrome has no keyboard, so this shortens the
// visual viewport as one does. `misread` is iOS moving the page as the field takes focus: for a moment the
// keyboard reads far too tall, and no event says when that is over.
for (const { name, after, misread } of [
  { name: "as the slide starts", after: 0, misread: false },
  { name: "part-way down", after: 120, misread: false },
  { name: "and is misread on the way up", after: 500, misread: true },
]) {
  test(`a page's field stays in view when the keyboard rises ${name}`, { skip: !baseUrl, timeout: 60_000 }, async () => {
    const { page, errors, close } = await openPage("?rename")
    try {
      const frames = await page.evaluate(async (after, misread) => {
        const visible = innerHeight - 330
        let shown: number | null = null
        const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "height")!
        Object.defineProperty(VisualViewport.prototype, "height", { configurable: true, get() { return shown ?? height.get!.call(this) } })
        const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
        document.querySelector<HTMLElement>("[data-fixture-step]")!.click()
        await wait(after)
        shown = misread ? visible - 150 : visible
        window.visualViewport!.dispatchEvent(new Event("resize"))
        if (misread) {
          await wait(150)
          shown = visible
        }
        const out: { room: number; act: number }[] = []
        const started = performance.now()
        while (performance.now() - started < 900) {
          await new Promise(requestAnimationFrame)
          out.push({
            room: document.querySelector("[data-scroll-view]")!.getBoundingClientRect().height,
            act: visible - document.querySelector("[data-fixture-act]")!.getBoundingClientRect().bottom,
          })
        }
        return out
      }, after, misread)
      const last = frames.at(-1)!
      assert.ok(Math.abs(last.act - 14) <= 1, `the button ends on the keyboard, a gap above it: ${last.act}`)
      assert.ok(last.room > 80, `the title and the field are shown: ${last.room}`)
      // A wrong reading may show for the moment it is believed; the keyboard alone never squeezes the page.
      if (!misread) assert.ok(Math.min(...frames.map((frame) => frame.room)) > 80, `never squeezed: ${frames.map((frame) => Math.round(frame.room)).join(" ")}`)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
}

// A page framed on the phone keeps its focus to itself, so all Frizz sees is that the frame has it. A misreading
// there was the last one: the bar stayed 150px above the keyboard, with no event to say the page had settled.
test("a bar under a framed page lands on the keyboard after a misreading", { skip: !baseUrl, timeout: 60_000 }, async () => {
  if (!sharedBrowser) {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    sharedBrowser = await launchHeadless({ protocolTimeout: 30_000 })
  }
  const context = await sharedBrowser.createBrowserContext()
  const page = await context.newPage()
  try {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/sheet-motion-fixture.html?frame`, { waitUntil: "networkidle0" })
    const field = await (await (await page.$("iframe"))!.contentFrame())!.waitForSelector("input")
    await field!.focus()
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "IFRAME")
    // Past what the focus itself asked to be read again.
    await sleep(1200)
    const gap = await page.evaluate(async () => {
      const visible = innerHeight - 330
      let shown = visible - 150
      Object.defineProperty(VisualViewport.prototype, "height", { configurable: true, get: () => shown })
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      window.visualViewport!.dispatchEvent(new Event("resize"))
      await wait(150)
      shown = visible
      await wait(300)
      return visible - document.querySelector("[data-fixture-act]")!.getBoundingClientRect().bottom
    })
    assert.ok(Math.abs(gap) <= 1, `the bar stands on the keyboard: ${gap}px above it`)
  } finally {
    await context.close()
  }
})

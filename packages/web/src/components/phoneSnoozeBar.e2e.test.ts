import assert from "node:assert/strict"
import test from "node:test"

// Opt-in, like every other e2e here: start `vite` in packages/web and point this at its origin (or run
// `nub run test:e2e`, which does both).
//   cd packages/web && nubx vite --port 5287 --strictPort --host 127.0.0.1 &
//   FRIZZ_PHONE_SNOOZE_BAR_E2E_URL=http://127.0.0.1:5287 nub --test src/components/phoneSnoozeBar.e2e.test.ts
const baseUrl = process.env.FRIZZ_PHONE_SNOOZE_BAR_E2E_URL

// THE RESTING CARD'S SNOOZE, ON A PHONE (PhoneSnoozeButton): the bottom bar carries it IN PLACE OF Done
// (phoneRestVerb: one verb per rest, never both) and the card carries none, as the done card carries no Mark as done there. Pinned in a real browser against
// the real thread view (awaiting-bg-fixture.html?phone=1), its own bottom bar included; only the RPC
// answers are stubbed, in the fixture:
//
//   1. On a phone the bar reads [+] [Reply…] [Snooze], with no Done, fits a 360px screen, and the card has
//      no Snooze. Tapping it sends the card's own event-snooze for this thread's session.
//   2. The Snooze is the resting row's alone: focusing the field turns the bar into a prompt without it,
//      and without a Done.
//   3. It is offered exactly where the card would offer it: not on a worker's own `watching` park (the
//      card states that park instead, and the bar's verb is Done), not on a thread already snoozed on the
//      clock (Done there too), not on a steps rest, and wherever the
//      desktop prompt box draws (a desktop, or /full at a phone's width) the card keeps its button.
//      The card drops its button only while the bar carries one, so a read-and-answer session's phone,
//      whose prompt box has no bar verbs, keeps the card's (pullfrog on colinhacks/frizz#162).
//   4. The ⋯ sheet's Snooze offers "Until activity" under the clock times, as the desktop's menu does, and a
//      thread parked that way reads as parked there, with the Wake now that clears it. Where nothing can
//      wake the thread, the row is absent.
//   5. The ⋯ sheet carries Mark as done for a rest whose bar shows Snooze in its place, and not for one
//      whose bar shows Done.

type Sent = { rpc: string; body: { slug?: string; sessionId?: string } }

// The Snooze's fill, read in section 1 and compared with Done's on the `watching` rest in section 3: the
// one verb wears Done's solid chrome, not the outlined pill it had beside Done.
let snoozeFill = ""

test("a phone snoozes a resting thread from its bottom bar", {
  skip: !baseUrl,
  timeout: 120_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()) })
  page.on("pageerror", (e) => errors.push(String(e)))
  const phone = (width: number) => page.setViewport({ width, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
  // `ready` is what the page has drawn once it is up: the resting card, unless the thread is already parked.
  const open = async (query: string, ready = "[data-awaiting-background]") => {
    await page.goto(`${baseUrl}/awaiting-bg-fixture.html?${query}`, { waitUntil: "networkidle0" })
    await page.waitForSelector(ready)
    await page.evaluate(() => {
      const w = window as unknown as { __sent: Sent[] }
      w.__sent = []
      window.addEventListener("fixture-rpc", (e) => w.__sent.push((e as CustomEvent<Sent>).detail))
    })
  }
  const sent = () => page.evaluate(() => (window as unknown as { __sent: Sent[] }).__sent)
  const present = (selector: string) => page.$(selector).then((handle) => handle !== null)
  // A sheet slides up as it opens, so a row is tapped once it has stopped moving.
  const tapSettled = async (selector: string) => {
    await page.waitForSelector(selector)
    await page.waitForFunction((s) => {
      const el = document.querySelector(s) as HTMLElement & { __y?: number }
      const y = el.getBoundingClientRect().top
      const still = el.__y === y
      el.__y = y
      return still
    }, { polling: 100 }, selector)
    await page.tap(selector)
  }

  try {
    // ---- 1. the bar carries the Snooze, the card does not, and a tap sends it ----
    for (const width of [390, 360]) {
      await phone(width)
      await open("watch=one&phone=1")
      await page.waitForSelector("[data-phone-snooze]")
      assert.equal(await present("[data-awaiting-snooze]"), false, `at ${width}px the card draws no Snooze of its own`)
      const row = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
        const snooze = box("[data-phone-snooze]")
        const field = box("[data-phone-composer] textarea")
        return {
          order: snooze.left > field.right,
          done: document.querySelector("[data-phone-done]") !== null,
          height: snooze.height,
          bg: getComputedStyle(document.querySelector("[data-phone-snooze]")!).backgroundColor,
          field: field.width,
          overflow: document.documentElement.scrollWidth - innerWidth,
        }
      })
      assert.ok(row.order, `at ${width}px the Snooze sits after the reply field`)
      assert.equal(row.done, false, `at ${width}px the bar draws no Done beside it`)
      assert.equal(row.height, 42, "the Snooze is the bar's 42px, Done's height")
      snoozeFill = row.bg
      assert.ok(row.field >= 60, `at ${width}px the reply field keeps room to read (${row.field}px)`)
      assert.equal(row.overflow, 0, `at ${width}px nothing runs past the screen`)
    }
    await page.tap("[data-phone-snooze]")
    await page.waitForFunction(() => (window as unknown as { __sent: Sent[] }).__sent.some((s) => s.rpc === "snoozeAwaitingBackground"))
    const snoozed = (await sent()).find((s) => s.rpc === "snoozeAwaitingBackground")!
    assert.equal(snoozed.body.slug, "awaiting-bg-demo", "the bar snoozes this thread")
    assert.equal(snoozed.body.sessionId, "aaaaaaaa-bbbb-cccc-dddd-000000000001", "bound to the rest's session, as the card's button is")
    // A mis-tap is undone from the toast, as Done's is: Undo is Wake now for this thread.
    await page.waitForSelector("[data-toast-action]")
    await page.tap("[data-toast-action]")
    await page.waitForFunction(() => (window as unknown as { __sent: Sent[] }).__sent.some((s) => s.rpc === "setThreadSnooze"))
    const woken = (await sent()).find((s) => s.rpc === "setThreadSnooze")!.body as Sent["body"] & { until?: string | null }
    assert.equal(woken.slug, "awaiting-bg-demo", "Undo wakes the thread it snoozed")
    assert.equal(woken.until, null, "with no time, which clears the event-snooze too")

    // ---- 2. the open field is a prompt, without the Snooze ----
    await phone(390)
    await open("watch=one&phone=1")
    await page.waitForSelector("[data-phone-snooze]")
    await page.focus("[data-phone-composer] textarea")
    await page.waitForSelector("[data-phone-composer-open]")
    assert.equal(await present("[data-phone-snooze]"), false, "the open field's toolbar is a prompt")
    assert.equal(await present("[data-phone-done]"), false, "and it does not bring Done back")

    // ---- 3. offered exactly where the card would offer it ----
    await open("watching=1&phone=1")
    await page.waitForSelector("[data-awaiting-parked]")
    assert.equal(await present("[data-phone-snooze]"), false, "a worker's own park is not offered again")
    assert.equal(await present("[data-phone-done]"), true, "so its bar's verb is Done")
    const doneFill = await page.$eval("[data-phone-done]", (b) => getComputedStyle(b).backgroundColor)
    assert.equal(snoozeFill, doneFill, "and the Snooze, where it is the verb, wears Done's solid fill")
    // A thread already snoozed on the clock is parked: no second Snooze to swap that time away, so Done.
    await open("watch=one&phone=1&until=1", "[data-mobile-thread-more]")
    await page.waitForSelector("[data-phone-done]")
    assert.equal(await present("[data-phone-snooze]"), false, "a clock-snoozed thread offers no bar Snooze")
    await open("steps=1&phone=1")
    await page.waitForSelector("[data-awaiting-steps]")
    assert.equal(await present("[data-phone-snooze]"), false, "a steps rest waits on the reader, so it offers no snooze")
    assert.equal(await present("[data-phone-done]"), false, "nor a Done beside its to-do list")
    await page.setViewport({ width: 900, height: 800, deviceScaleFactor: 1 })
    await open("watch=one")
    await page.waitForSelector("[data-awaiting-snooze]")
    assert.equal(await present("[data-phone-snooze]"), false, "a desktop keeps the Snooze on the card")
    // A page that keeps the desktop prompt box at a phone's width (/full) has no bar to carry it, so the
    // card keeps its own: the card follows the phone PAGE, not the viewport.
    await phone(390)
    await open("watch=one")
    await page.waitForSelector("[data-awaiting-snooze]")
    assert.equal(await present("[data-phone-snooze]"), false, "a narrow page with the desktop prompt box keeps the card's Snooze")
    // A read-and-answer session's phone page: its prompt box draws neither Done nor the bar's Snooze, so the
    // card keeps its own, which the server lets that session use.
    await open("watch=one&phone=1&remote=1")
    await page.waitForSelector("[data-awaiting-snooze]")
    assert.equal(await present("[data-phone-snooze]"), false, "a read-and-answer bar carries no Snooze")
    assert.equal(await present("[data-phone-done]"), false, "nor a Done")
    // …and it is the triage loop's Snooze, which moves on with an Undo in its toast, not the desktop card's.
    await page.tap("[data-awaiting-snooze] button")
    await page.waitForFunction(() => (window as unknown as { __sent: Sent[] }).__sent.some((s) => s.rpc === "snoozeAwaitingBackground"))
    await page.waitForSelector("[data-toast-action]")

    // ---- 4. the ⋯ sheet's Snooze offers "Until activity" ----
    await phone(390)
    await open("watch=one&phone=1")
    await page.tap("[data-mobile-thread-more]")
    await tapSettled("[data-thread-action='snooze']")
    await page.waitForSelector("[data-thread-action='snooze-activity']")
    assert.equal(await page.$eval("[data-thread-action='snooze-activity']", (b) => (b as HTMLButtonElement).disabled), false, "a thread with its own work out can be parked until activity")
    await tapSettled("[data-thread-action='snooze-activity']")
    await page.waitForFunction(() => (window as unknown as { __sent: Sent[] }).__sent.some((s) => s.rpc === "snoozeAwaitingBackground"))
    await page.waitForFunction(() => !document.querySelector("[data-thread-action='snooze-activity']"))
    // Where nothing but the reader can end the park (a steps rest), the row is absent, not greyed.
    await open("steps=1&phone=1")
    await page.tap("[data-mobile-thread-more]")
    await tapSettled("[data-thread-action='snooze']")
    await page.waitForSelector("[data-thread-action='snooze-custom']")
    assert.equal(await present("[data-thread-action='snooze-activity']"), false, "nothing can wake it, so the sheet offers no such park")

    // A thread parked until activity reads as parked in the sheet, and Wake now clears it.
    // Parked, the thread draws no resting card (showsRestingCard), so the page is up once its header is.
    await open("watch=one&phone=1&activity=1", "[data-mobile-thread-more]")
    await page.tap("[data-mobile-thread-more]")
    await page.waitForFunction(() => /Until activity/.test((document.querySelector("[data-thread-action='snooze']") as HTMLElement | null)?.innerText ?? ""))
    await tapSettled("[data-thread-action='snooze']")
    await page.waitForSelector("[data-thread-actions-snoozed-activity]")
    await tapSettled("[data-thread-action='snooze-wake']")
    await page.waitForFunction(() => (window as unknown as { __sent: Sent[] }).__sent.some((s) => s.rpc === "setThreadSnooze"))
    const woke = (await sent()).find((s) => s.rpc === "setThreadSnooze")! as unknown as { body: { slug: string; until: string | null } }
    assert.equal(woke.body.slug, "awaiting-bg-demo", "Wake now wakes this thread")
    assert.equal(woke.body.until, null, "with the null instant that clears either park")

    // ---- 5. Done moves to the ⋯ sheet where the bar shows Snooze in its place ----
    const sheetDone = () => page.$$eval("[data-thread-actions-list] button", (bs) => bs.some((b) => b.getAttribute("aria-label") === "Mark as done"))
    // Wake now above is still moving the page (it reopens the thread), so leave it before the next load.
    await page.goto("about:blank")
    await open("watch=one&phone=1")
    await page.tap("[data-mobile-thread-more]")
    await page.waitForSelector("[data-thread-actions-list]")
    assert.equal(await sheetDone(), true, "a snoozing rest's sheet carries Mark as done")
    await open("watching=1&phone=1", "[data-awaiting-parked]")
    await page.tap("[data-mobile-thread-more]")
    await page.waitForSelector("[data-thread-actions-list]")
    assert.equal(await sheetDone(), false, "a rest whose bar shows Done does not repeat it in the sheet")

    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
  }
})

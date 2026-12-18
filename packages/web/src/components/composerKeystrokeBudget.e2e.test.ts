import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "puppeteer"

// WHAT ONE KEYSTROKE COSTS IN THE PROMPT BOX. Every box in the app is a `Composer`, and a keystroke in it
// used to render it twice and force four layouts: `noteCaret` stored a fresh but equal caret object from
// `onChange` and again from the `select` event after it, and the auto-grow effect depended on the value,
// so every character rebuilt a ResizeObserver, a frame and a `fonts.ready` callback that each measured
// the textarea again (colinhacks/frizz#105). Neither showed in the code as a cost; both showed here.
// So this pins the whole class rather than those two effects: whatever new effect, observer or state
// update lands on the keystroke path, a count moves.
//
// AND NOTHING AROUND IT RENDERS. Counting `Composer` alone missed everything beside it: the draft flowed
// through the box's surface as a prop, so each character also rendered the surface and every control it
// hands the box (the model picker, the Goal, the comments line, the sheets, the split Send with its menu),
// and the icons the box builds in its own render. About fifteen components a keystroke in a phone thread's
// prompt box and a hundred on the desktop, until 2026-12-18. So the budget is the WHOLE page's tally: one
// `Composer` render per character and no other component at all, on the new-thread form and on a thread's
// prompt box, on a phone and a desktop, with attachment tiles in the draft.
//
// Drives dispatch-composer-profile-fixture and composer-alias-fixture. Skipped unless
// FRIZZ_COMPOSER_KEYSTROKE_BUDGET_E2E_URL names a vite serving the fixtures (scripts/e2e-web.mjs sets it).
const baseUrl = process.env.FRIZZ_COMPOSER_KEYSTROKE_BUDGET_E2E_URL

// Renders come from the dev render scan (src/perf-scan.ts, `?scan=1`). Forced measurements are reads of
// the textarea's `scrollHeight`, which `snapHeight` makes and which flush layout; real layouts come from
// Chromium's own LayoutCount.
const PROBE = `(() => {
  const c = window.__keystrokeProbe = { on: false, scrollHeight: 0 }
  const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")
  Object.defineProperty(Element.prototype, "scrollHeight", { ...scrollHeight, get() {
    if (c.on && this instanceof HTMLTextAreaElement) c.scrollHeight++
    return scrollHeight.get.call(this)
  } })
})()`

type Probe = { on: boolean; scrollHeight: number }
type Scan = { reset(): void; records: Map<string, { count: number }> }
const TEXT = "Retry the upload with backoff"
const TYPED = TEXT.length - 1
const DRAFTS = "frizz-drafts:v1"

const VIEWPORTS = [
  { name: "desktop", width: 1100, height: 900 },
  { name: "a phone-width touch screen", width: 390, height: 844, isMobile: true, hasTouch: true },
]

/** Types TEXT after its first character and returns every component's renders, the forced measurements and the layouts. */
async function typeAndCount(page: Page, box: string, afterFirst?: () => Promise<void>) {
  const cdp = await page.createCDPSession()
  await cdp.send("Performance.enable")
  const layouts = async () => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "LayoutCount")!.value
  await page.waitForSelector(box)
  await page.waitForFunction(() => Boolean((window as unknown as { __frizzScan?: Scan }).__frizzScan))
  await page.focus(box)
  // The first character turns an empty box into a draft (the send button arms), renders of its own.
  await page.keyboard.type(TEXT[0])
  await new Promise((resolve) => setTimeout(resolve, 300))
  await afterFirst?.()

  const before = await layouts()
  await page.evaluate(() => {
    (window as unknown as { __frizzScan: Scan }).__frizzScan.reset();
    (window as unknown as { __keystrokeProbe: Probe }).__keystrokeProbe.on = true
  })
  for (const ch of TEXT.slice(1)) {
    await page.keyboard.type(ch)
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  await page.evaluate(() => { (window as unknown as { __keystrokeProbe: Probe }).__keystrokeProbe.on = false })
  const forced = (await layouts()) - before
  // The scan reports a commit's renders after it, not inside it.
  await new Promise((resolve) => setTimeout(resolve, 500))
  const { renders, scrollHeight } = await page.evaluate(() => ({
    renders: Object.fromEntries([...(window as unknown as { __frizzScan: Scan }).__frizzScan.records].map(([name, r]) => [name, r.count])),
    scrollHeight: (window as unknown as { __keystrokeProbe: Probe }).__keystrokeProbe.scrollHeight,
  }))
  await cdp.detach()
  return { renders, scrollHeight, forced }
}

function assertBudget(counts: Awaited<ReturnType<typeof typeAndCount>>) {
  // Exact, not "at most": a scan that stopped seeing renders must fail here rather than pass every budget.
  // And the whole tally, so any component that starts rendering on a keystroke fails by name.
  assert.deepEqual(counts.renders, { Composer: TYPED }, "one Composer render per character, and nothing else on the page")
  assert.equal(counts.scrollHeight, TYPED, `one auto-grow measurement per character, not ${counts.scrollHeight / TYPED}`)
  // The measurement's own layout plus the frame's, with room for one more: 3.0 per character measured on
  // 2026-11-30, against 9.0 before colinhacks/frizz#105.
  assert.ok(counts.forced <= TYPED * 4, `at most four layouts per character, not ${(counts.forced / TYPED).toFixed(2)}`)
}

async function openPage(viewport: (typeof VIEWPORTS)[number]) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  await page.setViewport({ ...viewport, deviceScaleFactor: 1 })
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.evaluateOnNewDocument(PROBE)
  return { browser, page, errors }
}

for (const viewport of VIEWPORTS) {
  test(`a keystroke in the new-thread box renders it once, measures it once and renders nothing else, on ${viewport.name}`, {
    skip: !baseUrl,
    timeout: 60_000,
  }, async () => {
    const { browser, page, errors } = await openPage(viewport)
    // A phone starts a thread on its own full-screen page (PhoneNewThreadPage), whose Start sits in the
    // header, outside the box, and arms on the box's words (`?phone` opens it); a desktop on the form.
    const phone = viewport.isMobile === true
    try {
      await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?${phone ? "phone&" : ""}scan=1`, { waitUntil: "networkidle0" })
      const box = phone ? "[data-phone-new-thread] textarea[data-surface='newComposer']" : "textarea[data-surface='newComposer']"
      const start = "[data-phone-new-thread] [data-phone-start]"
      if (phone) {
        await page.waitForSelector(start)
        assert.equal(await page.$eval(start, (el) => (el as HTMLButtonElement).disabled), true, "an empty page's Start is dim")
      }
      const counts = await typeAndCount(page, box, phone
        ? async () => assert.equal(await page.$eval(start, (el) => (el as HTMLButtonElement).disabled), false, "the first character arms Start")
        : undefined)
      assert.equal(await page.$eval(box, (el) => (el as HTMLTextAreaElement).value), TEXT, "every character reached the box")
      assertBudget(counts)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })

  test(`a keystroke in a thread's prompt box renders it once and nothing around it, on ${viewport.name}`, {
    skip: !baseUrl,
    timeout: 60_000,
  }, async () => {
    const { browser, page, errors } = await openPage(viewport)
    const phone = viewport.isMobile === true
    const box = "textarea[data-surface='chatComposer']"
    // The phone bar's ↑, or the desktop rail's split Send.
    const send = phone ? "[data-phone-composer=bar] [data-phone-send]" : "[data-send-split] [data-send]"
    const url = `${baseUrl}/composer-alias-fixture.html?scan=1`
    try {
      await page.goto(url, { waitUntil: "networkidle0" })
      await page.waitForSelector(box)
      if (!phone) assert.equal(await page.$eval(send, (el) => (el as HTMLButtonElement).disabled), true, "an empty box's Send is dim")
      const empty = await typeAndCount(page, box)
      assert.equal(await page.$eval(box, (el) => (el as HTMLTextAreaElement).value), TEXT, "every character reached the box")
      // The words are the box's own now, so check what reads them still does: Send armed on the first
      // character, and the draft is saved under the thread's key.
      assert.equal(await page.$eval(send, (el) => (el as HTMLButtonElement).disabled), false, "the typed words arm Send")
      const drafts = await page.evaluate((storageKey) => JSON.parse(localStorage.getItem(storageKey) ?? "{}") as { entries?: Record<string, { value: string }> }, DRAFTS)
      const saved = Object.entries(drafts.entries ?? {}).find(([key]) => key.startsWith("followup:"))
      assert.equal(saved?.[1].value, TEXT, "the draft holds what was typed")
      assertBudget(empty)

      // The same box over a draft that carries attachments: its tiles stay as they are while the prose moves.
      await page.evaluate((storageKey, key) => {
        localStorage.setItem(storageKey, JSON.stringify({ version: 1, entries: { [key]: { value: "/Users/me/shot.png\n/Users/me/notes.txt", touchedAt: Date.now() } } }))
      }, DRAFTS, saved![0])
      await page.goto(url, { waitUntil: "networkidle0" })
      await page.waitForSelector(box)
      // A phone bar draws its tiles only while it is open, which focusing it does (typeAndCount).
      const attached = await typeAndCount(page, box)
      assert.equal(await page.$$eval("[data-attachment-chip]", (tiles) => tiles.length), 2, "both attachments are drawn as tiles")
      assertBudget(attached)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}

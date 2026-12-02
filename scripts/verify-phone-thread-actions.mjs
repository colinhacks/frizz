// A THREAD'S ACTIONS ON A TOUCH SCREEN — Send now, a queued bubble, and an inline comment, driven with a
// finger (2026-12-01).
//
// What a phone used to get: Send now wore the `⌘⏎` keycap, though a phone has no ⌘ key, and was a 16px
// line of 11.5px words; a tap on a queued bubble took it back at once; a comment was written in a desktop
// card hung off the passage, a 13px box that made iOS Safari zoom the page, with 26px buttons, and the
// pending comments were counted on a line with 20×14px arrows.
//
// What this checks, each in the real browser under touch emulation (`pointer: coarse`, the query every
// touch size in the app is under):
//   · Send now has no keycap, is a pill at least 36px tall with a 44px hit area, and still presses
//     `deliverQueuedNow`;
//   · a tap on a queued bubble opens the queued-message sheet instead of taking it back, and its Take back
//     to edit does take it back;
//   · selecting a passage puts the Comment button in the bar above the prompt box (and none over the
//     passage); the comment is written in a sheet whose box is 16px and whose buttons are 44px or more;
//     the pending count is a pill that opens the list, a row opens the comment, and Delete removes it;
//   · with a mouse, Send now keeps its keycap and a queued bubble's click still takes it back at once.
//
// Run against queued-spacing-fixture.html on a plain Vite dev server (the frizz stack's Vite falls back to
// index.html for every unknown path):
//   (cd packages/web && nubx vite --port 5412 --strictPort)
//   nub scripts/verify-phone-thread-actions.mjs --url=http://localhost:5412/queued-spacing-fixture.html --shots=/abs/dir
import { mkdirSync } from "node:fs"
import { join } from "node:path"

const args = process.argv.slice(2)
const opt = (k, d) => { const hit = args.find((a) => a.startsWith(`--${k}=`)); return hit ? hit.slice(k.length + 3) : d }
const base = opt("url", "http://localhost:5412/queued-spacing-fixture.html")
const at = (query) => `${base}${base.includes("?") ? "&" : "?"}${query}`
const shots = opt("shots")
if (shots) mkdirSync(shots, { recursive: true })

const { launchHeadless } = await import("./lib/headless-browser.mjs")
const browser = await launchHeadless({ protocolTimeout: 60_000 })
let failures = 0
const fail = (msg) => { failures++; console.log(`FAIL  ${msg}`) }
const pass = (msg) => console.log(`PASS  ${msg}`)
const check = (ok, msg) => (ok ? pass(msg) : fail(msg))
const pageErrors = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function open({ touch, query = "surface=full" }) {
  const page = await browser.newPage()
  if (touch) {
    // No iPhone user agent: the headless shell stops answering under one (on main as well, 2026-12-01), and
    // nothing here reads it. Touch emulation is what sets `pointer: coarse`.
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
  } else {
    await page.setViewport({ width: 900, height: 800, deviceScaleFactor: 2 })
  }
  page.on("pageerror", (e) => pageErrors.push(`${touch ? "touch" : "mouse"}: ${e}`))
  // Not `networkidle0`: the full page keeps its socket to the server trying, so the network never rests.
  await page.goto(at(query), { waitUntil: "domcontentloaded", timeout: 120000 })
  await page.waitForSelector(`[data-frizz-msg="q3"]`, { timeout: 120000 })
  await sleep(400)
  return page
}

const shot = async (page, name) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
}
const box = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s)
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: r.x, y: r.y, w: r.width, h: r.height }
}, sel)
// The hit area a finger gets: the element's box, grown by its `::before` halo when it has one.
const hitBox = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s)
  if (!el) return null
  const r = el.getBoundingClientRect()
  const before = getComputedStyle(el, "::before")
  if (before.content === "none" || before.position !== "absolute") return { w: r.width, h: r.height }
  const px = (v) => (v === "auto" ? 0 : -parseFloat(v))
  return { w: r.width + px(before.left) + px(before.right), h: r.height + px(before.top) + px(before.bottom) }
}, sel)
const tap = async (page, sel) => {
  const b = await box(page, sel)
  if (!b) throw new Error(`nothing to tap at ${sel}`)
  await page.touchscreen.tap(b.x + b.w / 2, b.y + b.h / 2)
  await sleep(450)
}
// Select a passage of the agent's reply, the way a long press does.
const selectPassage = (page) => page.evaluate(() => {
  const msg = document.querySelector(`[data-frizz-msg="a1"]`)
  const walker = document.createTreeWalker(msg, NodeFilter.SHOW_TEXT)
  for (let n; (n = walker.nextNode());) {
    const i = n.data.indexOf("reproducing the queued tail")
    if (i < 0) continue
    const r = document.createRange()
    r.setStart(n, i)
    r.setEnd(n, i + "reproducing the queued tail".length)
    const s = getSelection()
    s.removeAllRanges()
    s.addRange(r)
    return true
  }
  return false
})
const jumpShown = (page) => page.evaluate(() => document.querySelector("[data-jump-to-latest]") !== null)
const buttonByText = (text) => `xpath///button[normalize-space(.)=${JSON.stringify(text)}]`

// ── touch ────────────────────────────────────────────────────────────────────────────────────────────
{
  const page = await open({ touch: true })
  check(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "the emulated phone reads as a touch screen (pointer: coarse)")

  // Send now
  const sendNow = await page.evaluate(() => {
    const b = document.querySelector("[data-send-now]")
    return b ? { kbd: Boolean(b.querySelector("kbd")), text: b.textContent.trim(), svg: Boolean(b.querySelector("svg")), keys: b.getAttribute("aria-keyshortcuts"), title: b.title } : null
  })
  check(sendNow && !sendNow.kbd && sendNow.svg, `Send now draws an arrow and no keycap (${JSON.stringify(sendNow)})`)
  check(sendNow && !sendNow.keys && !sendNow.title.includes("⌘"), "Send now names no chord in its title or aria-keyshortcuts")
  const sb = await box(page, "[data-send-now]")
  const sh = await hitBox(page, "[data-send-now]")
  check(sb && sb.h >= 36, `Send now is at least 36px tall (${sb?.h})`)
  check(sh && sh.h >= 44, `Send now's hit area is at least 44px tall (${sh?.h})`)
  await shot(page, "touch-1-send-now")
  await tap(page, "[data-send-now]")
  const pushes = await page.evaluate(() => window.__pushNowCalls?.length ?? 0)
  check(pushes === 1, `a tap on Send now asks the server to deliver the queue (${pushes} call)`)

  // A queued bubble
  await tap(page, `[data-frizz-msg="q2"] [data-unqueue]`)
  const sheet = await page.$("[data-queued-message-sheet]")
  check(Boolean(sheet), "a tap on a queued bubble opens the queued-message sheet")
  check(await page.evaluate(() => document.querySelector(`[data-frizz-msg="q2"]`) !== null), "the bubble is still queued while the sheet is up")
  await shot(page, "touch-2-queued-sheet")
  const rows = await page.$$eval("[data-queued-message-sheet] [data-queued-action]", (els) => els.map((e) => ({ action: e.dataset.queuedAction, h: e.getBoundingClientRect().height })))
  check(rows.some((r) => r.action === "take-back") && rows.every((r) => r.h >= 44), `the sheet's rows are 44px or more (${JSON.stringify(rows)})`)
  // The tap focuses the prompt box before it returns, so a phone raises the keyboard for it
  // (lib/focusInTap.ts): the focus is read in the click's own task, before any frame or timer.
  const caretInTap = await page.evaluate(() => {
    document.querySelector(`[data-queued-action="take-back"]`).click()
    return Boolean(document.activeElement?.closest("[data-thread-composer-box]"))
  })
  check(caretInTap, "Take back to edit puts the caret in the prompt box inside its tap")
  // Waited for, not slept on: the words come back once the server lets go of the message.
  // The fixture drops a taken-back delivery from the transcript it serves, as the server does; it served
  // the bubble back on its next 1.5s poll until 2026-12-01, so this check passed or failed on that poll's phase.
  const gone = (sel) => page.waitForFunction((s) => !document.querySelector(s), { timeout: 5000 }, sel).then(() => true, () => false)
  check(await gone("[data-queued-message-sheet]"), "Take back to edit closes the sheet")
  const bubbleLeft = await gone(`[data-frizz-msg="q2"]`)
  const unqueued = await page.evaluate(() => (window.__unqueueCalls ?? []).map((c) => c.deliveryId))
  check(unqueued.length === 1 && unqueued[0] === "d-q2", `Take back to edit takes back the tapped message (${JSON.stringify(unqueued)})`)
  const composer = await page.evaluate(() => document.querySelector("textarea")?.value ?? "")
  check(composer.includes("I want to see both."), `and puts its words back in the prompt box (${JSON.stringify(composer)})`)
  check(bubbleLeft, "and its bubble leaves the queue")
  // The worker reads a message whose sheet is up: the sheet goes, rather than offering a take-back that can
  // only fail (raised in review on colinhacks/frizz#147). Delivery moves the bubble out of the queued group,
  // which remounts it and so closes the sheet on its own; the `unqueueable` gate in UserBubble covers a
  // message that stops being take-back-able where it stands.
  await tap(page, `[data-frizz-msg="q1"] [data-unqueue]`)
  check(Boolean(await page.$("[data-queued-message-sheet]")), "a tap on another queued bubble opens its sheet")
  await page.evaluate(() => window.__deliver("q1"))
  check(await gone("[data-queued-message-sheet]"), "the sheet closes once the worker reads its message")
  check(await page.evaluate(() => (window.__unqueueCalls ?? []).length === 1), "and nothing more was taken back")

  // A comment
  const viewportBefore = await page.$eval("[data-virtualized-transcript-scroll]", (e) => e.clientHeight)
  const selected = await selectPassage(page)
  // The bar rises in: caught mid-transition, it is `entering` with a transition of its own running.
  await sleep(40)
  const entering = await page.evaluate(() => {
    const bar = document.querySelector("[data-comment-selection-bar]")
    return bar ? { phase: bar.dataset.presence, running: bar.getAnimations().length, opacity: Number(getComputedStyle(bar).opacity) } : null
  })
  check(entering && entering.phase === "entering" && entering.running > 0 && entering.opacity < 1, `the Comment bar fades and rises in (${JSON.stringify(entering)})`)
  check(selected, "a passage of the agent's message is selected")
  await sleep(400)
  check(Boolean(await page.$("[data-comment-selection-bar]")), "the bar above the prompt box offers Comment for the selection")
  check(!(await page.$("[data-comment-button]")), "no Comment button floats over the selection")
  check(await page.evaluate(() => document.querySelector("[data-comment-selection-bar]")?.closest("[data-transcript-overlay]") != null), "the Comment bar floats in the transcript's overlay layer")
  const viewportWith = await page.$eval("[data-virtualized-transcript-scroll]", (e) => e.clientHeight)
  check(viewportWith === viewportBefore, `the Comment bar takes no height from the transcript (${viewportBefore} → ${viewportWith})`)
  check(await page.$eval("[data-comment-selection-bar]", (e) => e.dataset.presence) === "static", "the Comment bar comes to rest once in")
  const cb = await box(page, "[data-comment-selection]")
  check(cb && cb.h >= 44, `the bar's Comment button is at least 44px tall (${cb?.h})`)
  await shot(page, "touch-3-selection-bar")
  // Cancel: the bar sinks and fades out, then is gone.
  const cancel = await page.evaluateHandle(() => [...document.querySelectorAll("[data-comment-selection-bar] button")].find((b) => b.textContent.trim() === "Cancel"))
  const cb2 = await cancel.boundingBox()
  await page.touchscreen.tap(cb2.x + cb2.width / 2, cb2.y + cb2.height / 2)
  await sleep(30)
  const leaving = await page.evaluate(() => {
    const bar = document.querySelector("[data-comment-selection-bar]")
    return bar ? { phase: bar.dataset.presence, running: bar.getAnimations().length, events: getComputedStyle(bar).pointerEvents } : null
  })
  check(leaving && leaving.phase === "leaving" && leaving.running > 0 && leaving.events === "none", `Cancel takes the bar out with a fade, and it takes no taps on its way (${JSON.stringify(leaving)})`)
  await sleep(400)
  check(!(await page.$("[data-comment-selection-bar]")), "the bar is gone once its exit ends")
  await selectPassage(page)
  await sleep(450)
  await tap(page, "[data-comment-selection]")
  check(Boolean(await page.$("[data-comment-sheet]")), "Comment opens the comment sheet")
  const quote = await page.$eval("[data-comment-sheet-quote]", (e) => e.textContent).catch(() => "")
  check(quote.includes("reproducing the queued tail"), `the sheet quotes the passage (${JSON.stringify(quote)})`)
  const fontSize = await page.$eval("[data-comment-sheet] textarea", (e) => parseFloat(getComputedStyle(e).fontSize))
  check(fontSize >= 16, `the comment box is at least 16px, so iOS does not zoom (${fontSize}px)`)
  await tap(page, "[data-comment-sheet] textarea")
  await page.keyboard.type("Check the wrapped case too")
  // The sheet is a modal, which marks the page behind it hidden: the passage must still be lit under it.
  const lit = (name, n) => page.waitForFunction((name, n) => (CSS.highlights.get(name)?.size ?? 0) === n, { timeout: 3000 }, name, n).then(() => true, () => false)
  check(await lit("frizz-comment-active", 1), "the passage being written on stays lit behind the sheet")
  await shot(page, "touch-4-comment-sheet")
  // With no keyboard up, nothing pads the buttons: the sheet ends 14px under them.
  const below = await page.evaluate(() => {
    const footer = document.querySelector("[data-comment-sheet-footer]")
    const sheet = document.querySelector("[data-comment-sheet]")
    return { spacer: footer.getBoundingClientRect().height - footer.firstElementChild.getBoundingClientRect().height, gap: sheet.getBoundingClientRect().bottom - footer.firstElementChild.getBoundingClientRect().bottom, sheetH: sheet.getBoundingClientRect().height }
  })
  check(below.spacer <= 15 && below.gap <= 40, `no keyboard spacer pads the sheet's buttons with no keyboard up (${JSON.stringify(below)})`)
  // A keyboard up (the visual viewport loses its bottom 336px): the buttons keep the sheet's 14px above it,
  // where the spacer used to set them flush on the keys.
  const aboveKeys = await page.evaluate(async () => {
    const vv = window.visualViewport
    const full = window.innerHeight
    Object.defineProperty(vv, "height", { configurable: true, get: () => full - 336 })
    vv.dispatchEvent(new Event("resize"))
    await new Promise((r) => setTimeout(r, 400))
    const gap = full - 336 - document.querySelector("[data-comment-sheet-footer]").firstElementChild.getBoundingClientRect().bottom
    delete vv.height
    vv.dispatchEvent(new Event("resize"))
    await new Promise((r) => setTimeout(r, 400))
    return gap
  })
  check(Math.abs(aboveKeys - 14) <= 1, `with a keyboard up, the sheet's buttons keep 14px above it (${aboveKeys}px)`)
  const sheetButtons = await page.$$eval("[data-comment-sheet-footer] button", (els) => els.map((e) => ({ t: e.textContent.trim(), h: e.getBoundingClientRect().height })))
  check(sheetButtons.length >= 2 && sheetButtons.every((b) => b.h >= 44), `the sheet's buttons are 44px or more (${JSON.stringify(sheetButtons)})`)
  await tap(page, "[data-comment-save]")
  await sleep(300)
  check(!(await page.$("[data-comment-sheet]")), "Add comment closes the sheet")
  check(await lit("frizz-comment", 1), "the pending comment waits as a highlight over its passage")
  const pill = await page.$eval("[data-pending-comments]", (e) => ({ t: e.textContent.trim(), h: e.getBoundingClientRect().height })).catch(() => null)
  check(pill && /1\s*comment/.test(pill.t) && pill.h >= 36, `the pending count is a pill (${JSON.stringify(pill)})`)
  check(((await hitBox(page, "[data-pending-comments]"))?.h ?? 0) >= 44, "the pill's hit area is at least 44px tall")
  await shot(page, "touch-5-pending-pill")

  await tap(page, "[data-pending-comments]")
  check(Boolean(await page.$("[data-pending-comments-sheet]")), "the pill opens the list of pending comments")
  check(await lit("frizz-comment", 1), "and its passage stays lit behind the list")
  await shot(page, "touch-6-pending-list")
  const row = await page.$eval("[data-pending-comment]", (e) => e.textContent).catch(() => "")
  check(row.includes("Check the wrapped case too"), "the list shows the comment's words")
  await tap(page, "[data-pending-comment]")
  await sleep(300)
  check(!(await page.$("[data-pending-comments-sheet]")) && Boolean(await page.$("[data-comment-sheet]")), "a row opens that comment in its own sheet")
  check(Boolean(await page.$("[data-comment-delete]")), "an existing comment's sheet offers Delete")
  await shot(page, "touch-7-edit-sheet")
  await tap(page, "[data-comment-delete]")
  await sleep(300)
  check(!(await page.$("[data-comment-sheet]")) && !(await page.$("[data-pending-comments]")), "Delete removes the comment and its count")
  await page.close()
}

// ── a long transcript, read at its end ───────────────────────────────────────────────────────────
// The comment actions must not push the reader off the end. The Comment bar used to take its height from
// the transcript, which showed "Jump to latest"; a tap on that cleared the selection, so the bar went and
// the jump did nothing (2026-12-01).
{
  const page = await open({ touch: true, query: "surface=full&long=1" })
  await sleep(600)
  const overflow = await page.$eval("[data-virtualized-transcript-scroll]", (e) => e.scrollHeight - e.clientHeight)
  check(overflow > 400, `the long transcript is taller than the screen (${overflow}px to scroll)`)
  check(!(await jumpShown(page)), "a long transcript opens at its end, with no Jump to latest")
  // A long press is a finger on the transcript: the touch starts, the selection appears under it, the
  // finger lifts. The transcript yields its tail-follow to a touching reader, which is where the bar's
  // height used to push them off the end.
  const at = await page.evaluate(() => {
    const r = document.querySelector(`[data-frizz-msg="a1"]`).getBoundingClientRect()
    return { x: r.x + 40, y: r.y + r.height / 2 }
  })
  await page.touchscreen.touchStart(at.x, at.y)
  await sleep(550)
  await page.touchscreen.touchEnd()
  await sleep(60)
  await selectPassage(page)
  await sleep(700)
  check(Boolean(await page.$("[data-comment-selection-bar]")), "long: the Comment bar shows for the selection")
  check(!(await jumpShown(page)), "long: the Comment bar does not push the reader off the end (no Jump to latest)")
  await shot(page, "long-1-selection-bar")
  await tap(page, "[data-comment-selection]")
  await page.$eval("[data-comment-sheet] textarea", (e) => e.focus())
  await page.keyboard.type("A note")
  await tap(page, "[data-comment-save]")
  await sleep(700)
  check(Boolean(await page.$("[data-pending-comments]")), "long: the pending pill shows")
  check(!(await jumpShown(page)), "long: the pending pill does not push the reader off the end (no Jump to latest)")
  await shot(page, "long-2-pending-pill")
  await page.close()
}

// ── Jump to latest, and where it stands against the Comment bar ──────────────────────────────────────
// The pill rises in and sinks out, and always stands ABOVE the Comment bar, whichever came first.
{
  const scrollUp = async (page) => {
    const r = await box(page, "[data-virtualized-transcript-scroll]")
    await page.mouse.move(r.x + r.w / 2, r.y + r.h / 2)
    await page.mouse.wheel({ deltaY: -900 })
    await sleep(900)
  }
  const toEnd = async (page) => {
    await page.$eval("[data-virtualized-transcript-scroll]", (e) => { e.scrollTop = e.scrollHeight })
    await sleep(900)
  }
  const stacked = (page) => page.evaluate(() => {
    const jump = document.querySelector("[data-jump-to-latest]")?.getBoundingClientRect()
    const bar = document.querySelector("[data-comment-selection-bar]")?.getBoundingClientRect()
    return jump && bar ? { jumpBottom: Math.round(jump.bottom), barTop: Math.round(bar.top), jumpRight: Math.round(jump.right), barRight: Math.round(bar.right) } : null
  })
  const page = await open({ touch: true, query: "surface=full&long=1" })
  await sleep(600)

  // The pill itself.
  await scrollUp(page)
  await sleep(10)
  check(await jumpShown(page), "scrolled up, Jump to latest shows")
  const jb = await box(page, "[data-jump-to-latest]")
  const jumpText = await page.$eval("[data-jump-to-latest]", (e) => e.textContent.trim())
  check(jb && jb.h >= 36, `it is the touch-sized pill, 36px tall (${JSON.stringify(jb)})`)
  check(jumpText === "Jump to latest", `it keeps its words (${JSON.stringify(jumpText)})`)
  await shot(page, "jump-1-pill")

  // Order 1: scrolled up first, then a passage selected.
  await selectPassage(page)
  await sleep(500)
  let st = await stacked(page)
  check(st && st.jumpBottom <= st.barTop - 4, `scrolled up then selected: the pill stands above the Comment bar (${JSON.stringify(st)})`)
  check(st && Math.abs(st.jumpRight - st.barRight) <= 1, "and its right edge lines up with the bar's")
  await shot(page, "jump-2-above-bar")

  // It goes with a fade: Jump to latest pressed, the marker leaves at once, the frame plays out, then is gone.
  await page.evaluate(() => getSelection().removeAllRanges())
  await sleep(400)
  const jumpAt = await box(page, "[data-jump-to-latest]")
  await page.touchscreen.tap(jumpAt.x + jumpAt.w / 2, jumpAt.y + jumpAt.h / 2)
  await sleep(30)
  const out = await page.evaluate(() => {
    const frame = [...document.querySelectorAll("[data-transcript-overlay] [data-presence]")].find((f) => f.textContent.includes("Jump to latest"))
    return { marker: document.querySelector("[data-jump-to-latest]") !== null, frame: frame?.dataset.presence ?? null }
  })
  check(!out.marker && out.frame === "leaving", `pressed, the pill stops counting as shown at once and fades out (${JSON.stringify(out)})`)
  await sleep(500)
  check(!(await page.evaluate(() => document.querySelector("[data-transcript-overlay]")?.textContent.includes("Jump to latest"))), "and is gone once its exit ends")
  await toEnd(page)

  // Order 2: a passage selected first, then scrolled up.
  await selectPassage(page)
  await sleep(500)
  await scrollUp(page)
  check(await jumpShown(page), "selected then scrolled up: Jump to latest shows")
  st = await stacked(page)
  check(st && st.jumpBottom <= st.barTop - 4, `selected then scrolled up: the pill still stands above the Comment bar (${JSON.stringify(st)})`)
  await shot(page, "jump-3-above-bar-other-order")
  await page.close()
}

// ── mouse ────────────────────────────────────────────────────────────────────────────────────────────
{
  const page = await open({ touch: false })
  check(!(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)), "the desktop page reads as a mouse (pointer: fine)")
  const kbd = await page.evaluate(() => document.querySelector("[data-send-now] kbd")?.textContent ?? null)
  check(kbd === "⌘⏎", `with a mouse, Send now keeps its ⌘⏎ keycap (${kbd})`)
  await shot(page, "mouse-1-send-now")
  await page.click(`[data-frizz-msg="q2"] [data-unqueue]`)
  await sleep(400)
  check(!(await page.$("[data-queued-message-sheet]")), "with a mouse, a click on a queued bubble opens no sheet")
  const unqueued = await page.evaluate(() => (window.__unqueueCalls ?? []).map((c) => c.deliveryId))
  check(unqueued.length === 1 && unqueued[0] === "d-q2", `with a mouse, the click still takes the message back at once (${JSON.stringify(unqueued)})`)
  await page.close()
}

check(pageErrors.length === 0, `no page errors${pageErrors.length ? `: ${pageErrors.join(" | ")}` : ""}`)
await browser.close()
console.log(failures ? `\n${failures} failed` : "\nall passed")
process.exit(failures ? 1 : 0)

import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import test from "node:test"

// RETURN ON A TOUCH SCREEN (lib/composerKeyboard.ts): a newline in every multi-line box, with the box's
// own button as the send; on a desktop the same key still sends. (An open `/` menu's Return is
// composerSkillsTypeahead.e2e.test.ts's.) Each box is typed into on a real stack,
// so what is read back is the box, the thread and the worker's own transcript.
//
// Real server, real broker, real delivery; the worker is the scripted one, so nothing signs in:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_TOUCH_RETURN_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
// FRIZZ_TOUCH_RETURN_E2E_SHOTS=<dir> also writes screenshots.
const baseUrl = process.env.FRIZZ_TOUCH_RETURN_E2E_URL
const shots = process.env.FRIZZ_TOUCH_RETURN_E2E_SHOTS

type Page = import("puppeteer").Page

const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
const TABLET = { width: 1024, height: 1366, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }
const DESKTOP = { width: 1280, height: 900, deviceScaleFactor: 1 }

test("Return is a newline in every multi-line box on a touch screen, and sends on a desktop", { skip: !baseUrl, timeout: 300_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  if (shots) mkdirSync(shots, { recursive: true })
  type Board = { projectSlug: string; threads: { id: string; runtime: string; title?: string }[] }
  const board = () => api.query("board") as Promise<Board>
  const start = async (script: string, runtime: string) => {
    const { slug } = await api.mutate("dispatch", { prompt: `[script ${script}] Review the resolver`, backend: "claude", model: "haiku", effort: "low" }) as { slug: string }
    for (let i = 0; i < 200; i++) {
      if ((await board()).threads.find((t) => t.id === slug)?.runtime === runtime) return slug
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error(`${slug} never reached ${runtime}`)
  }
  const idle = await start("ending=done paras=4 think=200 replyparas=1 replythink=200", "turn-idle")
  const asking = await start("ending=question paras=1 think=200 replyparas=1 replythink=200", "turn-idle")
  const busy = await start("ending=done paras=1 think=200 tools=40 toolms=4000", "running")
  const boardUrl = `${baseUrl}/project/${(await board()).projectSlug}`

  // What the worker was sent, off the server's transcript rather than the page.
  const received = async (slug: string) => JSON.stringify(await api.query("threadTranscript", { slug }))
  const until = async (what: string, check: () => Promise<boolean>) => {
    for (let i = 0; i < 80; i++) {
      if (await check()) return
      await new Promise((r) => setTimeout(r, 250))
    }
    assert.fail(what)
  }

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const errors: string[] = []
    const open = async (viewport: typeof PHONE | typeof DESKTOP, url: string): Promise<Page> => {
      const page: Page = await browser.newPage()
      await page.setViewport(viewport)
      await page.evaluateOnNewDocument(() => localStorage.clear())
      page.on("pageerror", (e) => errors.push(String(e)))
      await page.goto(url, { waitUntil: "networkidle2" })
      return page
    }
    const shot = async (page: Page, name: string) => {
      if (shots) await page.screenshot({ path: `${shots}/${name}.png`, captureBeyondViewport: false })
    }
    // Two lines with a real Return between them; what the box holds afterwards.
    const twoLines = async (page: Page, selector: string, tag: string) => {
      await page.waitForSelector(selector, { visible: true })
      // Typed over whatever the box opens with: the Goal's carries its default prompt.
      await page.$eval(selector, (el) => { (el as HTMLTextAreaElement).focus(); (el as HTMLTextAreaElement).select() })
      await page.keyboard.type(`${tag} one`)
      await page.keyboard.press("Enter")
      await page.keyboard.type("two")
      return await page.$eval(selector, (el) => (el as HTMLTextAreaElement).value)
    }
    // A phone's keyboard takes a strip off the visual viewport and nothing else (lib/keyboardInset.ts).
    const raiseKeyboard = (page: Page) => page.evaluate(() => {
      Object.defineProperty(window.visualViewport!, "height", { configurable: true, get: () => 844 - 336 })
      window.visualViewport!.dispatchEvent(new Event("resize"))
    })
    const composer = '[data-surface="chatComposer"]'

    // ── the phone ───────────────────────────────────────────────────────────────────────────────────
    let page = await open(PHONE, `${boardUrl}?thread=${idle}`)
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true)
    assert.equal(await twoLines(page, composer, "phone"), "phone one\ntwo")
    // With a keyboard-sized strip gone from the bottom, the bar stands on it and Send is in what is left.
    await raiseKeyboard(page)
    await page.waitForSelector("[data-keyboard-spacer]")
    const send = await page.$eval("[data-phone-send]", (el) => {
      const r = el.getBoundingClientRect()
      return { bottom: r.bottom, hit: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("[data-phone-send]") === el }
    })
    assert.ok(send.bottom <= 844 - 336 && send.hit, `Send is above the keyboard and tappable: ${JSON.stringify(send)}`)
    await shot(page, "phone-thread")
    await page.tap("[data-phone-send]")
    await until("the two lines reached the worker as one message", async () => (await received(idle)).includes("phone one\\ntwo"))
    await page.close()

    // Mid-turn: a tap queues, and a hold opens the menu whose last row sends now.
    page = await open(PHONE, `${boardUrl}?thread=${busy}`)
    assert.equal(await twoLines(page, composer, "queued"), "queued one\ntwo")
    await page.tap("[data-phone-send]")
    await until("a tap on Send queued the message", async () => (await received(busy)).includes("queued one\\ntwo"))
    assert.equal(await twoLines(page, composer, "held"), "held one\ntwo")
    const box = await (await page.$("[data-phone-send]"))!.boundingBox()
    await page.touchscreen.touchStart(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await new Promise((r) => setTimeout(r, 900))
    await page.touchscreen.touchEnd()
    await page.waitForSelector("[data-send-hold-menu]", { visible: true })
    assert.deepEqual(await page.$$eval("[data-send-hold-menu] [data-send-action]", (rows) => rows.map((row) => row.getAttribute("data-send-action"))), ["fork", "aside", "now"])
    assert.equal(await page.$eval(composer, (el) => (el as HTMLTextAreaElement).value), "held one\ntwo", "the hold alone sends nothing")
    await page.tap('[data-send-hold-menu] [data-send-action="now"]')
    await until("Send now in the hold menu sent the message now", async () => (await received(busy)).includes("held one\\ntwo"))
    assert.equal(await page.$eval(composer, (el) => (el as HTMLTextAreaElement).value), "")
    await page.close()

    // The Goal, whose own Enter saves and closes.
    page = await open(PHONE, `${boardUrl}?thread=${idle}`)
    await page.waitForSelector("[data-mobile-thread-more]", { visible: true })
    await new Promise((r) => setTimeout(r, 600))
    await page.tap("[data-mobile-thread-more]")
    await page.waitForSelector("[data-thread-actions-list]")
    await new Promise((r) => setTimeout(r, 400))
    await page.evaluate(() => {
      const row = [...document.querySelectorAll<HTMLElement>("[data-thread-actions-list] button")].find((b) => b.textContent?.trim().startsWith("Goal"))
      row!.click()
    })
    assert.equal(await twoLines(page, "[data-recurring-text]", "goal"), "goal one\ntwo")
    await shot(page, "phone-goal")
    await page.close()

    // The new-thread page.
    page = await open(PHONE, boardUrl)
    await page.waitForSelector("[data-mobile-new-thread]", { visible: true })
    const before = (await board()).threads.length
    await page.tap("[data-mobile-new-thread]")
    assert.equal(await twoLines(page, '[data-surface="newComposer"]', "new"), "new one\ntwo")
    assert.equal((await board()).threads.length, before, "Return started no thread")
    assert.equal(await page.$eval("[data-phone-start]", (el) => (el as HTMLButtonElement).disabled), false)
    await shot(page, "phone-new-thread")
    await page.close()

    // A comment on a passage, whose own Enter saves it.
    page = await open(PHONE, `${boardUrl}?thread=${idle}`)
    await page.waitForSelector("[data-commentable] .md-body p")
    await new Promise((r) => setTimeout(r, 600))
    await page.evaluate(() => {
      const p = document.querySelector("[data-commentable] .md-body p")!
      p.scrollIntoView({ block: "center" })
      const node = [...p.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim().length > 20) as Text
      const range = document.createRange()
      range.setStart(node, 0)
      range.setEnd(node, 12)
      p.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }))
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(range)
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch" }))
    })
    // A phone offers the Comment in its bar above the prompt box, not over the selection (TranscriptComments
    // PhoneCommentsLine, since colinhacks/frizz#147).
    await page.waitForSelector("[data-comment-selection]", { visible: true })
    await page.evaluate(() => document.querySelector<HTMLElement>("[data-comment-selection]")!.click())
    const commentBox = 'textarea[aria-label="Comment on this passage"]'
    assert.equal(await twoLines(page, commentBox, "comment"), "comment one\ntwo")
    await raiseKeyboard(page)
    await new Promise((r) => setTimeout(r, 400))
    // The sheet's footer holds the act (TranscriptComments, its SheetKeyboardFooter).
    const add = await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>("[data-comment-save]")!
      const r = button.getBoundingClientRect()
      return { bottom: r.bottom, hit: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("[data-comment-save]") === button }
    })
    assert.ok(add.bottom <= 844 - 336 && add.hit, `Add comment is above the keyboard and tappable: ${JSON.stringify(add)}`)
    await shot(page, "phone-comment")
    // Saved over an empty prompt box, the comment is what the bar's Send carries, as the desktop's does: Send
    // stands where the resting Done was, and holding it offers the comment as a fork or an aside.
    await page.tap("[data-comment-save]")
    await page.waitForSelector('[data-pending-comments="1"]', { visible: true })
    assert.equal(await page.$eval(composer, (el) => (el as HTMLTextAreaElement).value), "")
    const sendWithComment = await (await page.waitForSelector("[data-phone-send]:not([disabled])", { visible: true }))!.boundingBox()
    await page.touchscreen.touchStart(sendWithComment!.x + sendWithComment!.width / 2, sendWithComment!.y + sendWithComment!.height / 2)
    await new Promise((r) => setTimeout(r, 900))
    await page.touchscreen.touchEnd()
    await page.waitForSelector("[data-send-hold-menu]", { visible: true })
    const offered = await page.$$eval("[data-send-hold-menu] [data-send-action]", (rows) => rows.map((row) => `${row.getAttribute("data-send-action")}${(row as HTMLButtonElement).disabled ? " (disabled)" : ""}`))
    assert.deepEqual(offered.filter((row) => !row.startsWith("now")), ["fork", "aside"])
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector("[data-send-hold-menu]"))
    await page.tap("[data-phone-send]")
    await until("the comment alone was sent from the phone", async () => (await received(idle)).includes("comment one"))
    await page.close()

    // ── a tablet, which draws the desktop's boxes ──────────────────────────────────────────────────────
    page = await open(TABLET, `${boardUrl}?thread=${asking}`)
    const answer = 'textarea[data-surface="questionAnswer"]'
    assert.equal(await twoLines(page, answer, "tablet"), "tablet one\ntwo")
    assert.equal(await twoLines(page, composer, "tablet"), "tablet one\ntwo")
    await shot(page, "tablet-thread")
    // A keyboard attached: ⌘⏎ is still a send.
    await page.focus(composer)
    await page.keyboard.down("Meta")
    await page.keyboard.press("Enter")
    await page.keyboard.up("Meta")
    await until("⌘⏎ sent from a touch screen", async () => (await received(asking)).includes("tablet one\\ntwo"))
    await page.close()

    // ── the desktop, where nothing moved ───────────────────────────────────────────────────────────────
    page = await open(DESKTOP, `${boardUrl}?thread=${idle}`)
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), false)
    await page.waitForSelector(composer, { visible: true })
    await page.focus(composer)
    await page.keyboard.type("desktop one")
    await page.keyboard.down("Shift")
    await page.keyboard.press("Enter")
    await page.keyboard.up("Shift")
    await page.keyboard.type("two")
    await page.keyboard.press("Enter")
    await until("Enter sent on a desktop, Shift-Enter made the line", async () => (await received(idle)).includes("desktop one\\ntwo"))
    assert.equal(await page.$eval(composer, (el) => (el as HTMLTextAreaElement).value), "")
    await page.close()

    // A touch-screen laptop's primary pointer is its trackpad: hasTouch without a coarse pointer sends.
    page = await open(DESKTOP, `${boardUrl}?thread=${idle}`)
    const cdp = await page.createCDPSession()
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "fine" }, { name: "any-pointer", value: "coarse" }] })
    await page.waitForSelector(composer, { visible: true })
    await page.focus(composer)
    await page.keyboard.type("laptop one")
    await page.keyboard.press("Enter")
    await until("Enter sent on a touch-screen laptop", async () => (await received(idle)).includes("laptop one"))
    await page.close()

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

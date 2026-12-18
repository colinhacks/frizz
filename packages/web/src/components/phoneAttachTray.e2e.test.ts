import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

// FRIZZ_PHONE_ATTACH_TRAY_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_PHONE_ATTACH_TRAY_E2E_URL

// THE PHONE'S ATTACH TRAY (lib/attachTray.ts): the + puts a tray in the keyboard's place, and the composer's
// tool row never moves for the keyboard going down behind it or coming back over it. Headless Chrome has no
// keyboard, so this raises one the way a phone's does, by shortening the visual viewport (as
// phoneNewThreadPan.e2e.test.ts does), and lowers it a moment after the + is tapped, as iOS does once the
// prompt lets go. The tool row's top is sampled on every animation frame through each hand-off, and must stay
// within 1px. Both phone layouts: the new-thread page, and a thread's reply bar.
//
// What it cannot show is iOS itself: the real keyboard's timing, the real pickers, and whether Safari raises
// the keyboard when the prompt is tapped. Those are for a phone.

const KEYBOARD_VISUAL_HEIGHT = 500 // a 344px keyboard on a 390x844 screen
const KEYBOARD = 844 - KEYBOARD_VISUAL_HEIGHT

const LAYOUTS = [
  {
    name: "the new-thread page",
    url: "dispatch-composer-profile-fixture.html?phone",
    prompt: "[data-phone-new-thread] textarea",
    toolRow: "[data-phone-tool-row]",
  },
  {
    name: "a thread's reply bar",
    url: "phone-composer-bar-fixture.html",
    prompt: "[data-phone-composer=bar] textarea",
    toolRow: "[data-phone-composer-toolbar]",
  },
] as const

for (const layout of LAYOUTS) {
  test(`on ${layout.name}, the attach tray takes the keyboard's place and the tool row never moves`, {
    skip: !baseUrl,
    timeout: 120_000,
  }, async () => {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    const browser = await launchHeadless()
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()) })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-attach-tray-"))
    const png = path.join(dir, "screenshot.png")
    fs.writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAF0lEQVR42mNk+M/wn4EIwDiqEF3hKAUAxvcH/eKt6jkAAAAASUVORK5CYII=", "base64"))

    try {
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
      await page.evaluateOnNewDocument(() => {
        const w = window as unknown as { keyboard: boolean; visualHeight: number; pan: number; samples: number[]; sampling: boolean }
        w.keyboard = false
        w.visualHeight = 500
        w.pan = 0
        w.samples = []
        w.sampling = false
        const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "height")!
        Object.defineProperty(VisualViewport.prototype, "height", { configurable: true, get() { return w.keyboard ? w.visualHeight : height.get!.call(this) } })
        // iOS pans the visual viewport to show the caret while the keyboard is up, and the pan ends with it.
        const offsetTop = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "offsetTop")!
        Object.defineProperty(VisualViewport.prototype, "offsetTop", { configurable: true, get() { return w.keyboard ? w.pan : offsetTop.get!.call(this) } })
      })
      await page.goto(`${baseUrl}/${layout.url}`, { waitUntil: "networkidle0" })
      await page.waitForSelector(layout.prompt)

      // `visualHeight`: what is left of the 844px screen above the keyboard while it is up. `pan`: how far iOS
      // has panned the visual viewport down the page to show the caret, while it is up.
      const keyboard = async (up: boolean, visualHeight = KEYBOARD_VISUAL_HEIGHT, pan = 0) => {
        await page.evaluate((up, visualHeight, pan) => {
          const w = window as unknown as { keyboard: boolean; visualHeight: number; pan: number }
          w.keyboard = up
          w.visualHeight = visualHeight
          w.pan = pan
          window.visualViewport!.dispatchEvent(new Event("resize"))
        }, up, visualHeight, pan)
      }
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      const toolRowTop = () => page.$eval(layout.toolRow, (el) => el.getBoundingClientRect().top)
      const tray = () => page.evaluate(() => {
        const el = document.querySelector<HTMLElement>("[data-attach-tray]")
        if (!el) return null
        return {
          height: el.getBoundingClientRect().height,
          focused: document.activeElement === el,
          rows: [...el.querySelectorAll<HTMLElement>("[data-attach-tray-row]")].map((row) => row.dataset.attachTrayRow),
          labels: [...el.querySelectorAll<HTMLElement>("[data-attach-tray-row]")].map((row) => row.innerText.trim()),
        }
      })
      const spacer = () => page.evaluate(() => document.querySelector<HTMLElement>("[data-keyboard-spacer]")?.getBoundingClientRect().height ?? 0)
      const attach = () => page.$eval("[data-phone-attach]", (el) => ({ closes: el.getAttribute("data-phone-attach") === "close", expanded: el.getAttribute("aria-expanded"), focused: document.activeElement === el }))
      const promptFocused = () => page.$eval(layout.prompt, (el) => document.activeElement === el)
      // The tray and what rides with it slide on animations of their own (PhoneAttachTray TRAY_SLIDE).
      const waitForRise = () => page.waitForFunction(() =>
        Boolean(document.querySelector("[data-attach-tray]:not([data-attach-tray-moving])"))
          && !document.getAnimations().some((a) => a.id === "attach-tray-slide"), { timeout: 2_000 })
      // Every frame's top of the tool row, from now until `stop`.
      const sample = async () => {
        await page.evaluate((selector) => {
          const w = window as unknown as { samples: number[]; sampling: boolean }
          w.samples = []
          w.sampling = true
          const tick = () => {
            if (!w.sampling) return
            const el = document.querySelector(selector)
            if (el) w.samples.push(el.getBoundingClientRect().top)
            requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        }, layout.toolRow)
        return async () => page.evaluate(() => {
          const w = window as unknown as { samples: number[]; sampling: boolean }
          w.sampling = false
          return w.samples
        })
      }
      const assertStill = (samples: number[], top: number, what: string) => {
        assert.ok(samples.length > 10, `${what}: sampled ${samples.length} frames`)
        const worst = Math.max(...samples.map((s) => Math.abs(s - top)))
        assert.ok(worst <= 1, `${what}: the tool row moved ${worst.toFixed(1)}px (frames: ${samples.map((s) => s.toFixed(0)).join(",")})`)
      }

      // ── No keyboard measured yet: the tray guesses 40% of the screen, and rises to it as a keyboard would,
      // carrying the tool row up over several frames rather than in one.
      // Read the real transforms at 60 Hz, not at whatever intervals the test machine can deliver
      // animation frames (a stall can skip the entire steep part of the curve). Read at window bubble,
      // after React has mounted the open bar's own +: it must turn too rather than arrive turned.
      const opening = await page.evaluateHandle((selector) => {
        const samples = { tops: [] as number[], turns: [] as number[] }
        const initial = document.querySelector(selector)
        if (initial) samples.tops.push(initial.getBoundingClientRect().top)
        window.addEventListener("click", () => {
          const row = document.querySelector(selector)!
          const icon = document.querySelector("[data-phone-attach] svg")!
          const slides = document.getAnimations().filter((a) => a.id === "attach-tray-slide")
          const motion = [...slides, ...icon.getAnimations()]
          for (let ms = 0; ms <= 600; ms += 1000 / 60) {
            for (const animation of motion) animation.currentTime = ms
            samples.tops.push(row.getBoundingClientRect().top)
            samples.turns.push(parseFloat(getComputedStyle(icon).rotate) || 0)
          }
        }, { once: true })
        return samples
      }, layout.toolRow)
      await page.tap("[data-phone-attach]")
      await waitForRise()
      {
        const { turns, tops } = await opening.jsonValue()
        await opening.dispose()
        assert.equal(turns[turns.length - 1], 45, "the + ends as an ×")
        assert.ok(turns.some((turn) => turn > 1 && turn < 44), `the + turns through the frames between (${turns.map((t) => t.toFixed(0)).join(",")})`)
        tops.push(await toolRowTop())
        const frames = tops.filter((top, i, all) => i === 0 || top !== all[i - 1])
        const steps = frames.slice(1).map((top, i) => frames[i]! - top)
        assert.ok(steps.length >= 8, `the tool row rose over ${steps.length} frames (${frames.join(",")})`)
        assert.ok(steps.every((step) => step > 0), `and only ever up (${frames.join(",")})`)
        assert.ok(Math.max(...steps) < 80, `with no frame a jump (${frames.join(",")})`)
      }
      const guessed = await tray()
      assert.equal(guessed?.height, 338, "with no keyboard measured, the tray is 40% of an 844px screen")
      assert.equal(guessed?.focused, true, "the tray takes the focus")

      // Escape folds an empty reply bar, replacing its toolbar button with a different +. Enter on that
      // button has to work without a tap. Once a file has been picked the bar no longer folds.
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"))
      assert.equal((await attach()).focused, true, "the + keeps focus across the fold")
      await page.keyboard.press("Enter")
      await waitForRise()

      // A hidden tab can outlast the fall's timeout. Deliver the old finish after the next opening: only
      // that opening's own animation may close it.
      await page.tap("[data-phone-attach]")
      const oldFall = await page.evaluateHandle(() => {
        const slides = document.getAnimations().filter((a) => a.id === "attach-tray-slide")
        for (const slide of slides) slide.pause()
        return slides[0]!
      })
      await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"), { timeout: 2_000 })
      await page.tap("[data-phone-attach]")
      await oldFall.evaluate((fall) => fall.finish())
      await oldFall.dispose()
      await waitForRise()
      assert.equal((await tray())?.focused, true, "a late finish cannot dismiss a new opening")

      // With reduced motion the child finishes in the same commit as the Escape. The resting + still
      // replaces the toolbar's, and the next Enter still opens the tray.
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
      await page.keyboard.press("Escape")
      assert.equal(await tray(), null, "reduced motion closes without waiting for an animation")
      assert.equal((await attach()).focused, true, "the + keeps focus across the immediate fold")
      await page.keyboard.press("Enter")
      assert.equal(await page.evaluate(() => document.getAnimations().filter((a) => a.id === "attach-tray-slide").length), 0)
      await page.tap("[data-phone-attach]")
      assert.equal(await tray(), null)
      await page.emulateMediaFeatures([])
      await page.tap("[data-phone-attach]")
      await waitForRise()

      // Back to typing with no keyboard coming (a hardware keyboard): the tray goes after its timeout.
      await page.tap(layout.prompt)
      await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"), { timeout: 2_000 })

      // ── A tap outside the composer closes the tray, as it would have put the keyboard away. What is over the
      // composer, or part of it, is not outside: the model sheet its tool row opens, that sheet's scrim, and the
      // tray's own rows.
      const trayUp = async () => Boolean(await page.$("[data-attach-tray]"))
      await page.tap("[data-phone-attach]")
      await waitForRise() // tap the chip where the tool row lands
      await page.tap("[data-phone-profile-chip]")
      await page.waitForSelector("[data-mobile-model-sheet]")
      await wait(300)
      await page.tap("[data-mobile-model-row]")
      await wait(150)
      assert.equal(await trayUp(), true, "a tap inside the model sheet leaves the tray up")
      await page.touchscreen.tap(195, 30) // the sheet's scrim, above it
      await page.waitForFunction(() => !document.querySelector("[data-mobile-model-sheet]"), { timeout: 2_000 })
      await wait(150)
      assert.equal(await trayUp(), true, "the tap that puts the model sheet away leaves the tray up")
      {
        const [chooser] = await Promise.all([page.waitForFileChooser(), page.tap("[data-attach-tray-row=files]")])
        await chooser.cancel()
      }
      const trayBox = await page.$eval("[data-attach-tray]", (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.bottom - 20 } })
      await page.touchscreen.tap(trayBox.x, trayBox.y) // the tray under its rows
      await wait(150)
      assert.equal(await trayUp(), true, "a row's picker and the tray's own space leave the tray up")
      if (layout.name === "a thread's reply bar") {
        // The transcript: a link in it is followed, as under the keyboard, and the bar folds to its row.
        await page.tap("[data-fixture-transcript-link]")
        await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"), { timeout: 2_000 })
        assert.equal(await page.evaluate(() => location.hash), "#run-4821", "the tap that closed the tray still followed the link")
        assert.equal(await page.$eval("[data-phone-composer=bar]", (el) => el.hasAttribute("data-phone-composer-open")), false, "an empty bar folds once the tray is gone")
      } else {
        // Anything outside the composer, e.g. the page's header. The page stays open.
        const header = await page.$eval("[data-phone-new-thread] header", (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width * 0.55, y: r.y + r.height / 2 } })
        await page.touchscreen.tap(header.x, header.y)
        await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"), { timeout: 2_000 })
        assert.ok(await page.$("[data-phone-new-thread]"), "the tap closed the tray, not the page")
      }
      assert.equal(await spacer(), 0, "the slot goes back to no keyboard")

      // ── The keyboard is up, and the + is tapped.
      await page.tap(layout.prompt)
      await keyboard(true)
      await page.waitForFunction((h) => document.querySelector<HTMLElement>("[data-keyboard-spacer]")?.getBoundingClientRect().height === h, {}, KEYBOARD)
      await wait(100)
      const top = await toolRowTop()
      let stop = await sample()
      await page.tap("[data-phone-attach]")
      // iOS takes the keyboard away a beat after the prompt lets go.
      await wait(60)
      assert.equal(await promptFocused(), false, "the + takes the focus off the prompt")
      await keyboard(false)
      await wait(400)
      assertStill(await stop(), top, "the + with the keyboard up")
      const opened = await tray()
      assert.equal(opened?.height, KEYBOARD, "the tray is the keyboard's height")
      // One row for iOS's own menu (library, camera and files), the camera with no menu, and the clipboard.
      assert.deepEqual(opened?.rows, ["files", "camera", "paste"])
      assert.deepEqual(opened?.labels, ["Photos and files", "Take photo", "Paste image"])
      assert.equal(await spacer(), 0, "the tray is the strip under the row, not an addition to it")
      assert.deepEqual(await attach(), { closes: true, expanded: "true", focused: false })
      const inputs = await page.$$eval("[data-attach-tray] input[type=file]", (els) => els.map((el) => ({
        accept: el.getAttribute("accept"),
        capture: el.getAttribute("capture"),
        multiple: (el as HTMLInputElement).multiple,
      })))
      assert.equal(inputs.length, 2)
      assert.ok(inputs[0]?.accept?.includes(".pdf") && inputs[0].accept.includes(".png"), "Photos and files takes the composer's own allowlist")
      assert.deepEqual({ ...inputs[0], accept: undefined }, { accept: undefined, capture: null, multiple: true }, "with no capture: iOS's menu, all three in one")
      assert.deepEqual(inputs[1], { accept: "image/*", capture: "environment", multiple: false })

      // ── A pick, through the photos and files row: the tray stays, says "Uploading…", the file is drawn where its
      // chip will land while it goes up, and the chip arrives.
      stop = await sample()
      const [chooser] = await Promise.all([page.waitForFileChooser(), page.tap("[data-attach-tray-row=files]")])
      await chooser.accept([png])
      await page.waitForFunction(() => document.querySelector<HTMLElement>("[data-attach-tray-row=files]")?.innerText.includes("Uploading…"))
      await page.waitForSelector('[data-attachment-pending][title="screenshot.png"]')
      await page.waitForSelector('[data-attachment-chip][title="screenshot.png"]')
      await wait(150)
      assertStill(await stop(), top, "a pick and its upload")
      assert.equal((await tray())?.labels[0], "Photos and files", "the row says what it is again once the upload is done")
      assert.equal((await tray())?.height, KEYBOARD, "the tray stays up after a pick")
      assert.equal(await promptFocused(), false, "the upload does not hand the slot back to a keyboard nobody asked for")

      // ── A paste, through the async clipboard: the image goes through the same intake.
      await page.evaluate(async () => {
        const blob = await (await fetch("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAF0lEQVR42mNk+M/wn4EIwDiqEF3hKAUAxvcH/eKt6jkAAAAASUVORK5CYII=")).blob()
        navigator.clipboard.read = async () => [new ClipboardItem({ "image/png": blob })]
      })
      await page.tap("[data-attach-tray-row=paste]")
      await page.waitForSelector('[data-attachment-chip][title="pasted.png"]')
      // A refused clipboard is a toast, not an error, and adds nothing.
      await page.waitForFunction(() => !document.querySelector<HTMLElement>("[data-attach-tray-row=paste]")?.innerText.includes("Uploading…"))
      await page.evaluate(() => {
        navigator.clipboard.read = async () => { throw new DOMException("denied", "NotAllowedError") }
      })
      await page.tap("[data-attach-tray-row=paste]")
      await wait(200)
      assert.equal(await page.$$eval('[data-attachment-chip][title="pasted.png"]', (els) => els.length), 1)

      // ── Back to typing: the prompt is tapped, the keyboard comes up over the tray, and the tray goes.
      stop = await sample()
      await page.tap(layout.prompt)
      assert.equal(await promptFocused(), true)
      await wait(120)
      await keyboard(true)
      await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"), { timeout: 2_000 })
      await wait(200)
      assertStill(await stop(), top, "the keyboard coming back")
      assert.equal(await spacer(), KEYBOARD, "the keyboard has the slot back")

      // ── The ×: the + with the tray open closes it. The tray falls away over several frames, the keyboard
      // stays down, and the slot goes back to no keyboard.
      await page.tap("[data-phone-attach]")
      await wait(60)
      await keyboard(false)
      await page.waitForSelector("[data-attach-tray]")
      assert.equal((await tray())?.height, KEYBOARD)
      await page.tap("[data-phone-attach]")
      assert.equal(await promptFocused(), false, "the × does not raise the keyboard")
      await wait(100)
      assert.ok(await page.$("[data-attach-tray]"), "the tray is still falling a few frames in")
      await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"), { timeout: 2_000 })
      await wait(50)
      assert.equal(await spacer(), 0, "the slot goes back to no keyboard")
      assert.deepEqual(await attach(), { closes: false, expanded: "false", focused: false }, "a tap leaves no focus ring on the +")

      // ── Escape closes the tray first, and nothing under it: the page stays open.
      await page.tap("[data-phone-attach]")
      await wait(60)
      await keyboard(false)
      await page.waitForSelector("[data-attach-tray]")
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"))
      if (layout.name === "the new-thread page") assert.ok(await page.$("[data-phone-new-thread]"), "Escape closed the tray, not the page")
      await wait(50)
      assert.deepEqual(await attach(), { closes: false, expanded: "false", focused: true }, "the focus goes back to the +")

      // ── Opened again while it falls, the tray takes the focus back from the +, so the next Escape is the
      // tray's again and not the page's.
      await page.tap("[data-phone-attach]")
      await waitForRise()
      await page.keyboard.press("Escape")
      // Place the finger deterministically. Resume at pointerdown, before the button sees it: a live
      // fall would otherwise carry the + away and deliver the click to the prompt underneath it.
      const touch = await page.$eval("[data-phone-attach]", (button) => {
        const slides = document.getAnimations().filter((a) => a.id === "attach-tray-slide")
        for (const slide of slides) {
          slide.pause()
          slide.currentTime = 80
        }
        window.addEventListener("pointerdown", () => slides.forEach((a) => a.play()), { capture: true, once: true })
        const r = button.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.top, moving: slides.length > 0 }
      })
      assert.ok(touch.moving, "the tray is falling")
      await page.touchscreen.touchStart(touch.x, touch.y)
      await wait(100)
      const heldTop = await page.$eval("[data-phone-attach]", (el) => el.getBoundingClientRect().top)
      assert.ok(Math.abs(heldTop - touch.top) < 0.5, "the + stays under the finger")
      await page.touchscreen.touchEnd()
      await waitForRise()
      assert.equal((await tray())?.focused, true, "the tray opened mid-fall has the focus")
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"))
      if (layout.name === "the new-thread page") assert.ok(await page.$("[data-phone-new-thread]"), "the second Escape closed the tray, not the page")

      // ── Closed while the keyboard is still up (opened over it, × tapped before it went down): the tray goes at
      // once, as it opened, and the keyboard holds the bar where it was. Falling, it lifted the bar by its
      // whole height above the keyboard.
      await page.tap(layout.prompt)
      await keyboard(true)
      await page.waitForFunction((h) => document.querySelector<HTMLElement>("[data-keyboard-spacer]")?.getBoundingClientRect().height === h, {}, KEYBOARD)
      await wait(100)
      {
        const held = await toolRowTop()
        const stopHeld = await sample()
        await page.tap("[data-phone-attach]")
        await page.waitForSelector("[data-attach-tray]")
        await wait(60)
        await page.tap("[data-phone-attach]")
        await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"), { timeout: 2_000 })
        await wait(300)
        assertStill(await stopHeld(), held, "the × with the keyboard still up")
      }
      await keyboard(false)
      await wait(100)

      // ── A keyboard measured short never clips the tray: its rows are its floor. An iPhone (2026-12-01) drew
      // two of the rows and clipped the rest; here the latched keyboard is a deliberate 120px, far under them.
      const TINY = 120
      await page.tap(layout.prompt)
      await keyboard(true, 844 - TINY)
      await page.waitForFunction((h) => document.querySelector<HTMLElement>("[data-keyboard-spacer]")?.getBoundingClientRect().height === h, {}, TINY)
      await wait(100)
      const tinyTop = await toolRowTop()
      stop = await sample()
      await page.tap("[data-phone-attach]")
      await wait(60)
      await keyboard(false)
      await page.waitForSelector("[data-attach-tray]")
      await wait(550)
      const risen = await stop()
      const fit = await page.evaluate(() => {
        const el = document.querySelector<HTMLElement>("[data-attach-tray]")!
        const box = el.getBoundingClientRect()
        const cs = getComputedStyle(el)
        const rows = [...el.querySelectorAll<HTMLElement>("[data-attach-tray-row]")].map((row) => {
          const r = row.getBoundingClientRect()
          return { key: row.dataset.attachTrayRow, top: r.top, bottom: r.bottom }
        })
        return { top: box.top, bottom: box.bottom, height: box.height, paddingBottom: parseFloat(cs.paddingBottom), viewport: window.innerHeight, rows }
      })
      assert.ok(fit.height > TINY, `the tray is taller than the ${TINY}px keyboard (${fit.height}px)`)
      assert.equal(fit.rows.length, 3)
      for (const row of fit.rows) {
        assert.ok(row.top >= fit.top && row.bottom <= fit.bottom - fit.paddingBottom, `the ${row.key} row is inside the tray, above its padding (${JSON.stringify(fit)})`)
        assert.ok(row.bottom <= fit.viewport, `the ${row.key} row is on screen (${JSON.stringify(fit)})`)
      }
      assert.ok(fit.bottom <= fit.viewport + 0.5, "the tray ends at the bottom of the screen, not past it")
      // The price of the floor: the row rises once, by what the tray adds over the keyboard, and then holds.
      const rise = fit.height - TINY
      assert.ok(Math.abs(risen[risen.length - 1]! - (tinyTop - rise)) <= 1, `the tool row sits on the tray (rose ${(tinyTop - risen[risen.length - 1]!).toFixed(1)}px, tray adds ${rise.toFixed(1)}px)`)

      // ── A viewport panned to the caret: the inset reads the keyboard LESS the pan, and the pan ends with the
      // keyboard. The tray is the keyboard's own height, not the inset's.
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"))
      const PAN = 90
      await page.tap(layout.prompt)
      await keyboard(true, KEYBOARD_VISUAL_HEIGHT, PAN)
      await page.waitForFunction((h) => document.querySelector<HTMLElement>("[data-keyboard-spacer]")?.getBoundingClientRect().height === h, {}, KEYBOARD - PAN)
      await wait(100)
      await page.tap("[data-phone-attach]")
      await wait(60)
      await keyboard(false)
      await page.waitForSelector("[data-attach-tray]")
      await wait(150)
      assert.equal((await tray())?.height, KEYBOARD, `the tray is the ${KEYBOARD}px keyboard, not the ${KEYBOARD - PAN}px strip it covered while panned`)

      if (layout.name === "a thread's reply bar") {
        // ── NOTHING IS LAID OUT WHILE THE TRAY MOVES: the transcript is resized when the bar opens, once more when
        // the tray has risen, and not between (a height animated per frame re-rendered a real thread's whole
        // transcript every frame). Closing, it is resized ONCE: the empty bar folds to its row as the fall starts,
        // not after it lands, which dropped the bar and the transcript by the toolbar's height in one frame.
        // Read at its tail, its last line rides up with the bar; on the way down it stays put as the bar folds
        // under it and then settles onto the folded bar, never moving away from it and never jumping.
        // A fresh page: a file was picked above, and a bar holding one never folds.
        await page.goto(`${baseUrl}/${layout.url}`, { waitUntil: "networkidle0" })
        await page.waitForSelector("[data-phone-attach]")
        await page.$eval("[data-fixture-transcript]", (el) => { el.scrollTop = el.scrollHeight })
        await wait(150)
        const ride = async (what: string) => {
          await page.evaluate(() => {
            const w = window as unknown as { rides: number[][]; riding: boolean }
            w.rides = []
            w.riding = true
            const tick = () => {
              if (!w.riding) return
              const transcript = document.querySelector<HTMLElement>("[data-fixture-transcript]")!
              const bar = document.querySelector<HTMLElement>("[data-phone-composer=bar]")!
              const moving = document.querySelector("[data-attach-tray-moving]") ? 1 : 0
              w.rides.push([transcript.clientHeight, bar.getBoundingClientRect().top - transcript.lastElementChild!.getBoundingClientRect().bottom, moving])
              requestAnimationFrame(tick)
            }
            requestAnimationFrame(tick)
          })
          await page.tap("[data-phone-attach]")
          await wait(700)
          const frames = await page.evaluate(() => {
            const w = window as unknown as { rides: number[][]; riding: boolean }
            w.riding = false
            return w.rides
          })
          const heights = frames.map(([height]) => height!)
          const changes = heights.filter((height, i) => i > 0 && height !== heights[i - 1]).length
          const opening = what === "opening"
          assert.ok(changes <= (opening ? 2 : 1), `${what}: the transcript was resized ${changes} times (${[...new Set(heights)].join(",")})`)
          // The frames of the motion itself, while the tray is marked moving. The first is read before the
          // transcript's tail-follow has answered the bar opening, so it is left out.
          const motion = frames.filter(([, , moving]) => moving).slice(1).map(([, gap]) => gap!)
          const gaps = motion.map((g) => g.toFixed(0)).join(",")
          assert.ok(motion.length > 8, `${what}: sampled ${motion.length} frames of motion`)
          if (opening) assert.ok(Math.max(...motion) - Math.min(...motion) <= 2, `${what}: the transcript's last line rode with the bar (gaps ${gaps})`)
          else {
            assert.ok(motion.every((gap, i) => i === 0 || gap <= motion[i - 1]! + 1), `${what}: the last line only ever closed on the bar (gaps ${gaps})`)
            assert.ok(Math.abs(motion[motion.length - 1]! - frames[frames.length - 1]![1]!) <= 1, `${what}: no jump once the tray is gone (gaps ${gaps}, settled ${frames[frames.length - 1]![1]})`)
          }
        }
        await ride("opening")
        assert.ok(await page.$("[data-attach-tray]"))
        await ride("closing")
        assert.equal(await page.$("[data-attach-tray]"), null)

        // ── A SHORT THREAD has room to spare under its last message: the transcript slides only as far as the
        // open layout will scroll it, which is not at all for one message and part of the way for six, and
        // its last frame of motion is where it settles.
        for (const messages of [1, 6]) {
          await page.goto(`${baseUrl}/${layout.url}?messages=${messages}`, { waitUntil: "networkidle0" })
          await page.waitForSelector("[data-phone-attach]")
          await page.evaluate(() => {
            const w = window as unknown as { lines: number[][]; lining: boolean }
            w.lines = []
            w.lining = true
            const tick = () => {
              if (!w.lining) return
              const last = document.querySelector<HTMLElement>("[data-fixture-transcript]")!.lastElementChild!
              w.lines.push([last.getBoundingClientRect().bottom, document.querySelector("[data-attach-tray-moving]") ? 1 : 0])
              requestAnimationFrame(tick)
            }
            requestAnimationFrame(tick)
          })
          await page.tap("[data-phone-attach]")
          await waitForRise()
          await wait(150)
          const lines = await page.evaluate(() => {
            const w = window as unknown as { lines: number[][]; lining: boolean }
            w.lining = false
            return w.lines
          })
          const moving = lines.filter(([, m]) => m).map(([bottom]) => bottom!)
          const settled = lines[lines.length - 1]![0]!
          const trace = lines.map(([bottom, m]) => `${bottom!.toFixed(0)}${m ? "" : "·"}`).join(",")
          assert.ok(moving.length > 8, `${messages} message(s): sampled ${moving.length} frames of motion`)
          assert.ok(Math.abs(moving[moving.length - 1]! - settled) <= 2, `${messages} message(s): no jump as the tray settles (${trace})`)
          if (messages === 1) assert.ok(Math.max(...lines.map(([b]) => b!)) - Math.min(...lines.map(([b]) => b!)) <= 1, `one message never moves (${trace})`)
        }

        // ── A Tab to one of the rows while the tray rises keeps that row: the tray takes the focus as it opens,
        // and not once more as it finishes.
        await page.keyboard.press("Escape")
        await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"))
        await page.tap("[data-phone-attach]")
        await wait(100)
        await page.keyboard.press("Tab")
        await waitForRise()
        await wait(50)
        assert.ok(await page.evaluate(() => document.activeElement?.hasAttribute("data-attach-tray-row")), "the row Tab reached mid-rise keeps the focus")
      }

      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
}

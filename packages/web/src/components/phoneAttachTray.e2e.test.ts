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
// the keyboard for the keyboard key's focus. Those are for a phone.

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
        const w = window as unknown as { keyboard: boolean; samples: number[]; sampling: boolean }
        w.keyboard = false
        w.samples = []
        w.sampling = false
        const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "height")!
        Object.defineProperty(VisualViewport.prototype, "height", { configurable: true, get() { return w.keyboard ? 500 : height.get!.call(this) } })
      })
      await page.goto(`${baseUrl}/${layout.url}`, { waitUntil: "networkidle0" })
      await page.waitForSelector(layout.prompt)

      const keyboard = async (up: boolean) => {
        await page.evaluate((up) => {
          (window as unknown as { keyboard: boolean }).keyboard = up
          window.visualViewport!.dispatchEvent(new Event("resize"))
        }, up)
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
      const attach = () => page.$eval("[data-phone-attach]", (el) => ({ label: el.getAttribute("aria-label"), expanded: el.getAttribute("aria-expanded"), focused: document.activeElement === el }))
      const promptFocused = () => page.$eval(layout.prompt, (el) => document.activeElement === el)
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

      // ── No keyboard measured yet: the tray guesses 40% of the screen.
      await page.tap("[data-phone-attach]")
      await page.waitForSelector("[data-attach-tray]")
      const guessed = await tray()
      assert.equal(guessed?.height, 338, "with no keyboard measured, the tray is 40% of an 844px screen")
      assert.equal(guessed?.focused, true, "the tray takes the focus")
      // Back to typing with no keyboard coming (a hardware keyboard): the tray goes after its timeout.
      await page.tap(layout.prompt)
      await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"), { timeout: 2_000 })

      // ── A tap outside the composer closes the tray, as it would have put the keyboard away. What is over the
      // composer, or part of it, is not outside: the model sheet its tool row opens, that sheet's scrim, and the
      // tray's own rows.
      const trayUp = async () => Boolean(await page.$("[data-attach-tray]"))
      await page.tap("[data-phone-attach]")
      await page.waitForSelector("[data-attach-tray]")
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
      assert.deepEqual(opened?.rows, ["photos", "camera", "files", "paste"])
      assert.deepEqual(opened?.labels, ["Photo library", "Take photo", "Choose file", "Paste image"])
      assert.equal(await spacer(), 0, "the tray is the strip under the row, not an addition to it")
      assert.deepEqual(await attach(), { label: "Show keyboard", expanded: "true", focused: false })
      const inputs = await page.$$eval("[data-attach-tray] input[type=file]", (els) => els.map((el) => ({
        accept: el.getAttribute("accept"),
        capture: el.getAttribute("capture"),
        multiple: (el as HTMLInputElement).multiple,
      })))
      assert.deepEqual(inputs.slice(0, 2), [
        { accept: "image/*", capture: null, multiple: true },
        { accept: "image/*", capture: "environment", multiple: false },
      ])
      assert.ok(inputs[2]?.accept && inputs[2].accept.includes(".pdf"), "Choose file takes the composer's own allowlist")

      // ── A pick, through the photo library row: the tray stays, says "Uploading…", and the chip arrives.
      stop = await sample()
      const [chooser] = await Promise.all([page.waitForFileChooser(), page.tap("[data-attach-tray-row=photos]")])
      await chooser.accept([png])
      await page.waitForFunction(() => document.querySelector<HTMLElement>("[data-attach-tray-row=photos]")?.innerText.includes("Uploading…"))
      await page.waitForSelector('[title="screenshot.png"]')
      await wait(150)
      assertStill(await stop(), top, "a pick and its upload")
      assert.equal((await tray())?.labels[0], "Photo library", "the row says what it is again once the upload is done")
      assert.equal((await tray())?.height, KEYBOARD, "the tray stays up after a pick")
      assert.equal(await promptFocused(), false, "the upload does not hand the slot back to a keyboard nobody asked for")

      // ── A paste, through the async clipboard: the image goes through the same intake.
      await page.evaluate(async () => {
        const blob = await (await fetch("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAF0lEQVR42mNk+M/wn4EIwDiqEF3hKAUAxvcH/eKt6jkAAAAASUVORK5CYII=")).blob()
        navigator.clipboard.read = async () => [new ClipboardItem({ "image/png": blob })]
      })
      await page.tap("[data-attach-tray-row=paste]")
      await page.waitForSelector('[title="pasted.png"]')
      // A refused clipboard is a toast, not an error, and adds nothing.
      await page.waitForFunction(() => !document.querySelector<HTMLElement>("[data-attach-tray-row=paste]")?.innerText.includes("Uploading…"))
      await page.evaluate(() => {
        navigator.clipboard.read = async () => { throw new DOMException("denied", "NotAllowedError") }
      })
      await page.tap("[data-attach-tray-row=paste]")
      await wait(200)
      assert.equal(await page.$$eval('[title="pasted.png"]', (els) => els.length), 1)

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

      // ── The keyboard key: the + with the tray open focuses the prompt inside the tap.
      await page.tap("[data-phone-attach]")
      await wait(60)
      await keyboard(false)
      await page.waitForSelector("[data-attach-tray]")
      assert.equal((await tray())?.height, KEYBOARD)
      stop = await sample()
      await page.tap("[data-phone-attach]")
      assert.equal(await promptFocused(), true, "the keyboard key focuses the prompt")
      await wait(80)
      await keyboard(true)
      await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"), { timeout: 2_000 })
      await wait(200)
      assertStill(await stop(), top, "the keyboard key")

      // ── Escape closes the tray first, and nothing under it: the page stays open.
      await page.tap("[data-phone-attach]")
      await wait(60)
      await keyboard(false)
      await page.waitForSelector("[data-attach-tray]")
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => !document.querySelector("[data-attach-tray]"))
      if (layout.name === "the new-thread page") assert.ok(await page.$("[data-phone-new-thread]"), "Escape closed the tray, not the page")
      await wait(50)
      assert.deepEqual(await attach(), { label: "Attach files", expanded: "false", focused: true }, "the focus goes back to the +")

      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
}

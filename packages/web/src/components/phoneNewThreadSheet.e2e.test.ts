import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

// A HOLD ON THE PHONE BOARD'S + (PhoneNewThreadSheet): a thread that starts with a picture. Real server, real
// board, real /attach.
//
//   · A tap on the + still opens a blank new-thread page, and no sheet.
//   · A hold opens the sheet, and no page: Photos and files, Take photo, Paste image.
//   · A cancelled pick leaves the sheet up, and opens nothing.
//   · A picked picture closes the sheet and opens the page, with the picture uploaded into the prompt box.
//   · A pasted one does the same.
//
// What it cannot show is iOS: its picker menu, its Paste callout. Those are for a phone.
//
//   nub scripts/adhoc-stack.mjs --port=<port> > stack.log 2>&1
//   FRIZZ_PHONE_NEW_THREAD_SHEET_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
const url = process.env.FRIZZ_PHONE_NEW_THREAD_SHEET_E2E_URL?.replace(/\/$/, "")

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAF0lEQVR42mNk+M/wn4EIwDiqEF3hKAUAxvcH/eKt6jkAAAAASUVORK5CYII="

test("a hold on the phone's + starts a thread with a picture", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-new-thread-sheet-"))
  const png = path.join(dir, "screenshot.png")
  fs.writeFileSync(png, Buffer.from(PNG, "base64"))
  try {
    await browser.defaultBrowserContext().overridePermissions(new URL(url!).origin, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"])
    const page = await browser.newPage()
    page.setDefaultTimeout(15_000)
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(url!, { waitUntil: "networkidle0" })
    await page.waitForSelector("[data-mobile-new-thread]")

    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const present = (selector: string) => page.$(selector).then(Boolean)
    const plus = await page.$eval("[data-mobile-new-thread]", (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
    const hold = async () => {
      await page.touchscreen.touchStart(plus.x, plus.y)
      await wait(600)
      await page.touchscreen.touchEnd()
    }
    // The page has arrived once it has slid all the way up and its prompt holds the focus (NewThreadDialog).
    const arrived = () => page.waitForFunction(() => {
      const prompt = document.querySelector("[data-phone-new-thread] textarea")
      const dialog = prompt?.closest("[role=dialog]")
      return document.activeElement === prompt && dialog?.getBoundingClientRect().top === 0 && dialog.getAnimations({ subtree: false }).length === 0
    })
    const closePage = async () => {
      await page.tap("[data-phone-new-thread-close]")
      await page.waitForFunction(() => !document.querySelector("[data-phone-new-thread]"))
      await wait(400)
    }
    const chips = () => page.$$eval("[data-phone-new-thread] [title] img", (imgs) => imgs.map((img) => img.closest("[title]")!.getAttribute("title")))
    const clearDraft = async () => {
      // The chips live in the draft, which outlives the page: remove each one, so the next case starts empty. Only
      // the ×: a chip whose thumbnail is a button opens a preview over the page.
      await page.$$eval("[data-phone-new-thread] button[aria-label^='Remove ']", (buttons) => buttons.forEach((b) => (b as HTMLButtonElement).click()))
      await page.waitForFunction(() => !document.querySelector("[data-phone-new-thread] [title] img"))
    }

    // ── A tap is a blank thread.
    await page.tap("[data-mobile-new-thread]")
    await arrived()
    assert.equal(await present("[data-new-thread-sheet]"), false, "a tap opens no sheet")
    assert.deepEqual(await chips(), [], "a tap's page starts with nothing attached")
    await closePage()

    // ── A hold is the sheet, and no page.
    await hold()
    await page.waitForSelector("[data-new-thread-sheet]")
    await wait(400)
    assert.equal(await present("[data-phone-new-thread]"), false, "the hold's lift opens no page")
    const rows = await page.$$eval("[data-new-thread-sheet-row]", (els) => els.map((el) => [el.getAttribute("data-new-thread-sheet-row"), (el as HTMLElement).innerText.trim()]))
    assert.deepEqual(rows, [["files", "Photos and files"], ["camera", "Take photo"], ["paste", "Paste image"]])

    // ── A cancelled pick leaves the sheet up.
    {
      const [chooser] = await Promise.all([page.waitForFileChooser(), page.tap("[data-new-thread-sheet-row=files]")])
      await chooser.cancel()
    }
    await wait(400)
    assert.equal(await present("[data-new-thread-sheet]"), true, "a cancelled pick leaves the sheet up")
    assert.equal(await present("[data-phone-new-thread]"), false, "a cancelled pick opens no page")

    // ── A pick opens the page with the picture.
    {
      const [chooser] = await Promise.all([page.waitForFileChooser(), page.tap("[data-new-thread-sheet-row=files]")])
      await chooser.accept([png])
    }
    await arrived()
    await page.waitForFunction(() => !document.querySelector("[data-new-thread-sheet]"))
    await page.waitForFunction(() => document.querySelector("[data-phone-new-thread] [title] img") !== null)
    const picked = await chips()
    assert.equal(picked.length, 1, `one chip: ${JSON.stringify(picked)}`)
    assert.match(picked[0]!, /\.png$/)
    await clearDraft()
    await closePage()

    // ── A paste does too.
    await page.evaluate(async () => {
      // A picture the browser drew, which its clipboard decodes before it takes it.
      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = 8
      canvas.getContext("2d")!.fillRect(0, 0, 8, 8)
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), "image/png"))
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })])
    })
    await hold()
    await page.waitForSelector("[data-new-thread-sheet]")
    await wait(400)
    await page.tap("[data-new-thread-sheet-row=paste]")
    await arrived()
    await page.waitForFunction(() => document.querySelector("[data-phone-new-thread] [title] img") !== null)
    assert.deepEqual((await chips()).map((name) => name?.endsWith(".png")), [true], "the pasted picture is attached")
    await clearDraft()
    await closePage()

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

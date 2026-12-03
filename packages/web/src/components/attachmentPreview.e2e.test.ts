import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// FRIZZ_ATTACHMENT_PREVIEW_E2E_URL=<vite origin> — `nub run test:e2e` sets it.
const baseUrl = process.env.FRIZZ_ATTACHMENT_PREVIEW_E2E_URL

// The picture attached, and what the page's /local-image requests are answered with: the fixture has no
// server to read the attached file from, and the tile falls back to a document tile on a 404.
const ICON = fileURLToPath(new URL("../../public/icon-192.png", import.meta.url))
const PNG = readFileSync(ICON)

// AN ATTACHED PICTURE CAN BE CHECKED AND DROPPED ON A PHONE (Composer.tsx AttachmentChip). A tap on the
// tile opens the lightbox viewer on it, closing the viewer leaves the new-thread page and its draft as they
// were, and the × is drawn without a hover, on a hit area a finger can take, and removes the picture.
test("on the phone's new-thread page, an attached picture previews on a tap and its × removes it", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))

  try {
    await page.setRequestInterception(true)
    page.on("request", (request) => {
      if (request.url().includes("/local-image?path=")) void request.respond({ status: 200, contentType: "image/png", body: PNG })
      else void request.continue()
    })
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone`, { waitUntil: "networkidle0" })
    const prompt = "[data-phone-new-thread] textarea"
    await page.waitForSelector(prompt)
    await page.waitForFunction(() => {
      const dialog = document.querySelector("[data-sheet-phase]:has([data-phone-new-thread])")
      return dialog?.getAttribute("data-sheet-phase") === "open" && dialog.getAnimations().length === 0
    })
    await page.type(prompt, "Why is the badge clipped?")
    await page.tap("[data-phone-attach]")
    const input = await page.waitForSelector("input[type=file]")
    // The fixture's /attach names it back as /tmp/frizz-att/icon-192.png, and the name makes it a picture.
    await input!.uploadFile(ICON)
    const chip = "[data-phone-new-thread] [data-attachment-chip]"
    await page.waitForFunction((chip) => {
      const img = document.querySelector<HTMLImageElement>(`${chip} img`)
      return !!img && img.complete && img.naturalWidth > 0
    }, {}, chip)
    await page.tap(prompt)

    const tile = await page.$eval(`${chip} button[aria-label^='Preview']`, (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, size: r.width }
    })
    assert.equal(tile.size, 64, "the page draws the larger tile")
    await page.touchscreen.tap(tile.x, tile.y)
    await page.waitForSelector("[data-lightbox] [data-lightbox-stage] img", { visible: true })
    assert.match(await page.$eval("[data-lightbox] [data-lightbox-stage] img", (img) => (img as HTMLImageElement).src), /icon-192\.png/)

    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector("[data-lightbox]"))
    assert.ok(await page.$(chip), "closing the viewer leaves the new-thread page open with the picture")
    assert.equal(await page.$eval(prompt, (el) => (el as HTMLTextAreaElement).value), "Why is the badge clipped?")

    const remove = await page.$eval(`${chip} button[aria-label^='Remove']`, (el) => {
      const r = el.getBoundingClientRect()
      const hit = getComputedStyle(el, "::after")
      return {
        x: r.right - 1, y: r.top + 1,
        opacity: getComputedStyle(el).opacity,
        // The hit area: the button plus its `after:` inset on each side.
        hitSize: r.width - 2 * parseFloat(hit.left),
      }
    })
    assert.equal(remove.opacity, "1", "a touch screen draws the × without a hover")
    assert.ok(remove.hitSize >= 32, `the ×'s hit area is ${remove.hitSize}px`)
    await page.touchscreen.tap(remove.x, remove.y)
    await page.waitForFunction((chip) => !document.querySelector(chip), {}, chip)
    assert.equal(await page.$eval(prompt, (el) => (el as HTMLTextAreaElement).value), "Why is the badge clipped?", "removing the picture keeps the prose")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

import assert from "node:assert/strict"
import test from "node:test"

const baseUrl = process.env.FRIZZ_MARKDOWN_PICTURE_WIDTH_E2E_URL

// A real 1×1 PNG: the picture has to decode, or the missing-image handler swaps it for its path.
const PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)

test("a Markdown picture asks for its frame's width, a wider copy when the frame grows, and nothing when it shrinks", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const pageErrors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (error) => pageErrors.push(String(error)))
    // Wider than the widest copy (1920), so the HTML string's own URL, at the window's width, is the
    // original: the first request has to be the frame's copy, never that.
    await page.setViewport({ width: 2200, height: 900, deviceScaleFactor: 1 })
    const asked: string[] = []
    await page.setRequestInterception(true)
    page.on("request", (request) => {
      if (!request.url().includes("/local-image?path=")) return void request.continue()
      const w = new URL(request.url()).searchParams.get("w")
      asked.push(w ? `w=${w}` : "original")
      void request.respond({ status: 200, contentType: "image/png", body: PIXEL_PNG })
    })
    await page.goto(`${baseUrl}/markdown-picture-width-fixture.html`, { waitUntil: "domcontentloaded" })
    const picture = ".md-body img[data-local-path]"
    await page.waitForFunction((sel) => {
      const img = document.querySelector<HTMLImageElement>(sel)
      return !!img && img.complete && img.naturalWidth > 0
    }, {}, picture)
    const src = () => page.$eval(picture, (img) => new URL((img as HTMLImageElement).src).searchParams.get("w") ?? "original")
    const resize = async (px: number) => {
      await page.evaluate((px) => (window as Window & { __setColumnWidth?: (px: number) => void }).__setColumnWidth!(px), px)
      // A ResizeObserver delivers before the next paint; two frames covers it and the fetch it starts.
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    }
    assert.deepEqual(asked, ["w=320"], "a 320px column asks for the 320 copy, and the window-wide original is never fetched")

    await resize(700)
    await page.waitForFunction((sel) => document.querySelector<HTMLImageElement>(sel)!.complete, {}, picture)
    assert.equal(await src(), "800", "a frame grown to ~690px asks for the 800 copy")
    assert.deepEqual(asked, ["w=320", "w=800"])

    await resize(300)
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(await src(), "800", "a frame that shrinks keeps the wider copy it holds")
    assert.deepEqual(asked, ["w=320", "w=800"], "and asks for nothing")

    await resize(2100)
    await page.waitForFunction((sel) => document.querySelector<HTMLImageElement>(sel)!.complete, {}, picture)
    assert.equal(await src(), "original", "past the widest copy it asks for the original")
    assert.deepEqual(asked, ["w=320", "w=800", "original"])
    assert.deepEqual(pageErrors, [])
  } finally {
    await browser.close()
  }
})

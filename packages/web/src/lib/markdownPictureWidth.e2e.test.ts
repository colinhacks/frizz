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
    const sized: string[] = []
    await page.setRequestInterception(true)
    page.on("request", (request) => {
      if (!request.url().includes("/local-image?path=")) return void request.continue()
      if (request.url().includes("sized.png")) {
        sized.push(request.url())
        return void request.respond({ status: 200, contentType: "image/png", body: PIXEL_PNG })
      }
      const w = new URL(request.url()).searchParams.get("w")
      asked.push(w ? `w=${w}` : "original")
      void request.respond({ status: 200, contentType: "image/png", body: PIXEL_PNG })
    })
    await page.goto(`${baseUrl}/markdown-picture-width-fixture.html`, { waitUntil: "domcontentloaded" })
    const picture = "[data-column] > .md-body img[data-local-path]"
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

    // A picture whose size the server read has its box reserved, so it is lazy: nothing is asked for it
    // while it sits far below the fold, and scrolling to it fetches it into the box it already holds.
    const below = "[data-below] img[data-local-path]"
    const reserved = await page.$eval(below, (img) => ({ loading: img.getAttribute("loading"), ratio: (img as HTMLElement).style.aspectRatio }))
    assert.deepEqual(reserved, { loading: "lazy", ratio: "1200 / 800" })
    assert.equal(await page.$eval(picture, (img) => img.getAttribute("loading")), null, "a picture of no known size stays eager")
    assert.deepEqual(sized, [], "the reserved picture below the fold was fetched before it was scrolled to")
    const box = () => page.$eval(below, (img) => {
      const { width, height } = img.getBoundingClientRect()
      return { width: Math.round(width), height: Math.round(height) }
    })
    const held = await box()
    assert.ok(held.height > 0, `the reserved picture held no height before its file: ${held.width}×${held.height}`)
    await page.$eval(below, (img) => img.scrollIntoView())
    await page.waitForFunction((sel) => {
      const img = document.querySelector<HTMLImageElement>(sel)
      return !!img && img.complete && img.naturalWidth > 0
    }, {}, below)
    assert.equal(sized.length, 1, "scrolling to it fetched it once")
    assert.deepEqual(await box(), held, "the picture's arrival changed the box it held")
    assert.deepEqual(pageErrors, [])
  } finally {
    await browser.close()
  }
})

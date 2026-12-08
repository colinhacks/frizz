import assert from "node:assert/strict"
import test from "node:test"
import { crc32, deflateSync } from "node:zlib"

const baseUrl = process.env.FRIZZ_MARKDOWN_PICTURE_WIDTH_E2E_URL

// A real 1×1 PNG: the picture has to decode, or the missing-image handler swaps it for its path.
const PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)
// A real 600×1800 PNG, the portrait the fixture's BlockImage was told about. The frame here is past the
// widest copy, so it is asked for as the original, and an original's decoded size is the authority
// (lib/imageSizes learnLoadedImageSize): a smaller stand-in would correctly shrink the box on load.
const PORTRAIT_PNG = solidPng(600, 1800)

function solidPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, "latin1"), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 0, 0, 0, 0], 8) // 8-bit grayscale
  const row = Buffer.alloc(width + 1, 0x80)
  row[0] = 0 // no filter
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))])
}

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
    const portrait: string[] = []
    const attached: string[] = []
    await page.setRequestInterception(true)
    page.on("request", (request) => {
      if (!request.url().includes("/local-image?path=")) return void request.continue()
      if (request.url().includes("attached-portrait.png")) {
        attached.push(request.url())
        return void request.respond({ status: 200, contentType: "image/png", body: PORTRAIT_PNG })
      }
      if (request.url().includes("portrait.png")) {
        portrait.push(request.url())
        return void request.respond({ status: 200, contentType: "image/png", body: PORTRAIT_PNG })
      }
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
    assert.equal(await page.$eval(picture, (img) => img.getAttribute("loading")), "eager", "a picture of no known size stays eager")
    assert.deepEqual(sized, [], "the reserved picture below the fold was fetched before it was scrolled to")
    const box = (sel: string) => page.$eval(sel, (img) => {
      const { width, height } = img.getBoundingClientRect()
      return { width: Math.round(width), height: Math.round(height) }
    })
    const held = await box(below)
    assert.ok(held.height > 0, `the reserved picture held no height before its file: ${held.width}×${held.height}`)
    await page.$eval(below, (img) => img.scrollIntoView())
    await page.waitForFunction((sel) => {
      const img = document.querySelector<HTMLImageElement>(sel)
      return !!img && img.complete && img.naturalWidth > 0
    }, {}, below)
    assert.equal(sized.length, 1, "scrolling to it fetched it once")
    assert.deepEqual(await box(below), held, "the picture's arrival changed the box it held")

    // A BlockImage takes the same props (lib/imageSizes framedImageProps). A tall portrait is held at the
    // frame's 420px cap before it loads, so it arrives into the box it already holds.
    const block = "[data-below-block] img[data-local-path]"
    assert.equal(await page.$eval(block, (img) => img.getAttribute("loading")), "lazy")
    assert.deepEqual(portrait, [], "the reserved BlockImage was fetched before it was scrolled to")
    const blockHeld = await box(block)
    assert.equal(blockHeld.height, 420)
    await page.$eval(block, (img) => img.scrollIntoView())
    await page.waitForFunction((sel) => {
      const img = document.querySelector<HTMLImageElement>(sel)
      return !!img && img.complete && img.naturalWidth > 0
    }, {}, block)
    // A size the decode corrects re-renders the box, a frame after the load.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(portrait.length, 1, "scrolling to it fetched it once")
    assert.deepEqual(await box(block), blockHeld, "the BlockImage's arrival changed the box it held")

    // The same portrait as a photo in the human's own message, whose column shrinks to fit what it holds:
    // a percentage in the box's width reserved nothing there, so it drew 0×0 until its file arrived.
    const human = "[data-human-attachment] img[data-local-path]"
    assert.deepEqual(attached, [], "the attached photo was fetched before it was scrolled to")
    const humanHeld = await box(human)
    assert.deepEqual(humanHeld, { width: 140, height: 420 }, "the attached photo held no box before its file")
    await page.$eval(human, (img) => img.scrollIntoView())
    await page.waitForFunction((sel) => {
      const img = document.querySelector<HTMLImageElement>(sel)
      return !!img && img.complete && img.naturalWidth > 0
    }, {}, human)
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.deepEqual(await box(human), humanHeld, "the attached photo's arrival changed the box it held")
    assert.deepEqual(pageErrors, [])
  } finally {
    await browser.close()
  }
})

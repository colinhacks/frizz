import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { deflateSync } from "node:zlib"
import { resolveLocalImageRequest, type ServedLocalImage } from "./local-image-renditions.ts"
import { localImageEtag } from "./local-image.ts"
import { decodeRaster, encodePng, pngInfo } from "./raster.ts"

function scratch(t: { after: (fn: () => void) => void }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "frizz-picture-renditions-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, cacheDir: join(root, "cache") }
}

/** A screenshot-like picture: a noisy half (which no encoder can flatten) beside a flat one. */
function screenshot(width: number, height: number, seed = 1): Buffer {
  const rgba = new Uint8Array(width * height * 4)
  let state = seed
  for (let i = 0; i < width * height; i++) {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    const v = i % width < width / 2 ? (state >> 16) & 0xff : 200
    rgba.set([v, v, 120, 255], i * 4)
  }
  return encodePng({ width, height, rgba })
}

function chunk(type: string, body: Buffer): Buffer {
  // The CRC is not checked by the decoder, so a zero one keeps the fixture short.
  const out = Buffer.alloc(12 + body.length)
  out.writeUInt32BE(body.length, 0)
  out.write(type, 4, "latin1")
  body.copy(out, 8)
  return out
}

function withChunks(png: Buffer, chunks: Buffer[]): Buffer {
  // After the signature and the IHDR (8 + 25 bytes).
  return Buffer.concat([png.subarray(0, 33), ...chunks, png.subarray(33)])
}

function served(result: ServedLocalImage) {
  assert.equal(result.status, 200)
  if (result.status !== 200) throw new Error("unreachable")
  return result
}

test("a wide PNG asked for at a width is shrunk to it once, kept on disk, and named by its version and width", async (t) => {
  const { root, cacheDir } = scratch(t)
  const file = join(root, "shot.png")
  const original = screenshot(1200, 600)
  writeFileSync(file, original)

  const first = served(await resolveLocalImageRequest(file, null, "480", { cacheDir }))
  assert.equal(first.contentType, "image/png")
  assert.notEqual(first.file, file, "a copy, not the original")
  assert.ok(first.file.startsWith(cacheDir))
  assert.ok(first.size < original.length, `${first.size} < ${original.length}`)
  const copy = decodeRaster(readFileSync(first.file))!
  assert.deepEqual([copy.width, copy.height], [480, 240])
  assert.match(first.etag ?? "", /^W\/".+-w480\.r\d+"$/)

  // Answered from disk the second time: the same file, untouched, under the same tag.
  const second = served(await resolveLocalImageRequest(file, null, "480", { cacheDir }))
  assert.equal(second.file, first.file)
  assert.equal(second.etag, first.etag)

  // A width between two steps is the step above it, so nearby layouts share one copy.
  const snapped = served(await resolveLocalImageRequest(file, null, "500", { cacheDir }))
  assert.equal(decodeRaster(readFileSync(snapped.file))!.width, 640)
  assert.match(snapped.etag ?? "", /-w640\./)
})

test("a page that already holds a copy is answered by its tag, without the copy being made again", async (t) => {
  const { root, cacheDir } = scratch(t)
  const file = join(root, "shot.png")
  writeFileSync(file, screenshot(1200, 600))
  const made = served(await resolveLocalImageRequest(file, null, "480", { cacheDir }))
  rmSync(cacheDir, { recursive: true, force: true })
  const asked: string[] = []
  const revalidated = served(await resolveLocalImageRequest(file, null, "480", { cacheDir, fresh: (etag) => (asked.push(etag), etag === made.etag) }))
  assert.deepEqual(asked, [made.etag])
  assert.equal(revalidated.etag, made.etag)
  assert.deepEqual(readdirSync(root), ["shot.png"], "no copy made to answer a 304")
})

test("an original served because the copy could not be written carries its own tag, not the copy's, so the copy is fetched once the cache recovers", async (t) => {
  const { root, cacheDir } = scratch(t)
  const file = join(root, "shot.png")
  writeFileSync(file, screenshot(1200, 600))
  // A cache that cannot be written: a file where its directory should be.
  writeFileSync(cacheDir, "")
  const fallback = served(await resolveLocalImageRequest(file, null, "480", { cacheDir }))
  assert.equal(fallback.file, file, "the original is served")
  assert.equal(fallback.etag, localImageEtag(fallback), "the original's own tag, not the copy's for a browser to hold it under")

  // Recovered: the copy, under its tag.
  rmSync(cacheDir)
  const copy = served(await resolveLocalImageRequest(file, null, "480", { cacheDir }))
  assert.notEqual(copy.file, file)
  assert.match(copy.etag ?? "", /-w480\./)
  assert.notEqual(copy.etag, fallback.etag, "so the original's tag is not answered 304 for the copy")
})

test("an original that is the answer at a width keeps the tag even when its verdict cannot be kept", async (t) => {
  const { root, cacheDir } = scratch(t)
  const file = join(root, "narrow.png")
  // Narrower than the width asked: the original IS the answer there, whether or not the cache can say so.
  writeFileSync(file, screenshot(400, 300))
  writeFileSync(cacheDir, "")
  const verdict = served(await resolveLocalImageRequest(file, null, "480", { cacheDir }))
  assert.equal(verdict.file, file)
  assert.match(verdict.etag ?? "", /-w480\./)
})

test("concurrent asks for one copy make it once", async (t) => {
  const { root, cacheDir } = scratch(t)
  const file = join(root, "shot.png")
  writeFileSync(file, screenshot(1000, 500))
  const answers = await Promise.all(Array.from({ length: 4 }, () => resolveLocalImageRequest(file, null, "320", { cacheDir })))
  assert.equal(new Set(answers.map((answer) => served(answer).file)).size, 1)
  assert.deepEqual(readdirSync(cacheDir).filter((name) => name.endsWith(".png")).length, 1)
})

test("no usable width is the plain route: the original, byte ranges and all, under the original's own tag", async (t) => {
  const { root, cacheDir } = scratch(t)
  const file = join(root, "shot.png")
  const original = screenshot(1200, 600)
  writeFileSync(file, original)
  for (const width of [undefined, null, "", "abc", "0", "-5", "5000"]) {
    const plain = served(await resolveLocalImageRequest(file, null, width, { cacheDir }))
    assert.equal(plain.file, file, String(width))
    assert.equal(plain.etag, localImageEtag(plain), String(width))
  }
  assert.equal((await resolveLocalImageRequest(file, "bytes=0-9", null, { cacheDir })).status, 206)
  // With a width, a range is ignored: a copy's bytes are not the original's.
  assert.equal((await resolveLocalImageRequest(file, "bytes=0-9", "480", { cacheDir })).status, 200)
  assert.equal((await resolveLocalImageRequest(join(root, "missing.png"), null, "480", { cacheDir })).status, 404)
})

test("never enlarged, never re-encoded from a format it cannot read: the original is served", async (t) => {
  const { root, cacheDir } = scratch(t)
  const small = join(root, "small.png")
  writeFileSync(small, screenshot(300, 200))
  const kept = served(await resolveLocalImageRequest(small, null, "480", { cacheDir }))
  assert.equal(kept.file, small)
  assert.ok(kept.etag, "still tagged, so a reopened thread revalidates it")

  const photo = join(root, "photo.jpg")
  writeFileSync(photo, Buffer.from("ffd8ffe000104a464946", "hex"))
  const jpeg = served(await resolveLocalImageRequest(photo, null, "480", { cacheDir }))
  assert.equal(jpeg.file, photo)
  assert.equal(jpeg.contentType, "image/jpeg")
  // Under its own tag, as the plain route answers it, so a URL with a width revalidates it too (Pullfrog on
  // #222, b20bbe6: a matching tag was answered 200 with the whole JPEG).
  assert.equal(jpeg.etag, localImageEtag(jpeg))

  // An APNG: shrinking would decode its first frame and drop the animation.
  const animated = join(root, "animated.png")
  writeFileSync(animated, withChunks(screenshot(1200, 600), [chunk("acTL", Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]))]))
  assert.equal(pngInfo(readFileSync(animated))?.animated, true)
  assert.equal(served(await resolveLocalImageRequest(animated, null, "480", { cacheDir })).file, animated)
})

test("a copy keeps the original's color chunks, so a Display P3 screenshot is not drawn as sRGB", async (t) => {
  const { root, cacheDir } = scratch(t)
  const file = join(root, "p3.png")
  const profile = chunk("iCCP", Buffer.concat([Buffer.from("Display P3\0\0", "latin1"), deflateSync(Buffer.from("not a real profile"))]))
  writeFileSync(file, withChunks(screenshot(1200, 600), [profile]))
  const copy = served(await resolveLocalImageRequest(file, null, "480", { cacheDir }))
  assert.notEqual(copy.file, file)
  assert.deepEqual(pngInfo(readFileSync(copy.file))?.colorChunks, [profile])
})

test("a copy no smaller than the original is not kept: the original is served, and that verdict is remembered", async (t) => {
  const { root, cacheDir } = scratch(t)
  // A 1-bit palette PNG of random pixels: 1/32 of a byte per pixel, which averaging into RGBA grays undoes.
  const width = 1600
  const height = 400
  const rows: Buffer[] = []
  let state = 7
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width / 8)
    for (let i = 1; i < row.length; i++) {
      state = (state * 1103515245 + 12345) & 0x7fffffff
      row[i] = (state >> 16) & 0xff
    }
    rows.push(row)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 1
  header[9] = 3
  const png = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("PLTE", Buffer.from([0, 0, 0, 255, 255, 255])),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ])
  const file = join(root, "bits.png")
  writeFileSync(file, png)
  const first = served(await resolveLocalImageRequest(file, null, "800", { cacheDir }))
  assert.equal(first.file, file)
  assert.deepEqual(readdirSync(cacheDir).map((name) => name.replace(/^.*\./, "")), ["orig"])
  assert.equal(served(await resolveLocalImageRequest(file, null, "800", { cacheDir })).file, file)
})

test("a picture retaken at the same path gets a new copy and a new tag, and the old copy is dropped", async (t) => {
  const { root, cacheDir } = scratch(t)
  const file = join(root, "shot.png")
  writeFileSync(file, screenshot(1200, 600, 1))
  const before = served(await resolveLocalImageRequest(file, null, "480", { cacheDir }))
  writeFileSync(file, screenshot(1200, 600, 2))
  utimesSync(file, new Date(), new Date(Date.now() + 5000))
  const after = served(await resolveLocalImageRequest(file, null, "480", { cacheDir }))
  assert.notEqual(after.etag, before.etag)
  assert.notEqual(after.file, before.file)
  assert.deepEqual(readdirSync(cacheDir), [after.file.replace(/^.*\//, "")])
})

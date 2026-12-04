import assert from "node:assert/strict"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { TranscriptMessage } from "@frizz/shared"
import { imagePathFor, projectTranscriptImageSizes, readImageSize } from "./image-size.ts"
import { localImageEtag, localImageNotModified, resolveLocalImage } from "./local-image.ts"

function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(33)
  b.writeUInt32BE(0x89504e47, 0)
  b.writeUInt32BE(0x0d0a1a0a, 4)
  b.writeUInt32BE(13, 8)
  b.write("IHDR", 12, "latin1")
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

function gif(width: number, height: number): Buffer {
  const b = Buffer.alloc(13)
  b.write("GIF89a", 0, "latin1")
  b.writeUInt16LE(width, 6)
  b.writeUInt16LE(height, 8)
  return b
}

function webp(chunk: "VP8X" | "VP8L" | "VP8 ", width: number, height: number): Buffer {
  const b = Buffer.alloc(40)
  b.write("RIFF", 0, "latin1")
  b.write("WEBP", 8, "latin1")
  b.write(chunk, 12, "latin1")
  if (chunk === "VP8X") {
    b.writeUIntLE(width - 1, 24, 3)
    b.writeUIntLE(height - 1, 27, 3)
  } else if (chunk === "VP8L") {
    b[20] = 0x2f
    b.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 21)
  } else {
    b.writeUInt16LE(width, 26)
    b.writeUInt16LE(height, 28)
  }
  return b
}

// SOI, an optional APP1 Exif segment carrying an orientation, a big APP2 to push the frame past the first
// read, then SOF0.
function jpeg(width: number, height: number, opts: { orientation?: number; padding?: number } = {}): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])]
  if (opts.orientation) {
    const tiff = Buffer.alloc(8 + 2 + 12 + 4)
    tiff.write("II", 0, "latin1")
    tiff.writeUInt16LE(42, 2)
    tiff.writeUInt32LE(8, 4)
    tiff.writeUInt16LE(1, 8)
    tiff.writeUInt16LE(0x0112, 10)
    tiff.writeUInt16LE(3, 12)
    tiff.writeUInt32LE(1, 14)
    tiff.writeUInt16LE(opts.orientation, 18)
    const payload = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff])
    const head = Buffer.from([0xff, 0xe1, 0, 0])
    head.writeUInt16BE(payload.length + 2, 2)
    parts.push(head, payload)
  }
  let padding = opts.padding ?? 0
  while (padding > 0) {
    const length = Math.min(padding, 65533)
    const head = Buffer.from([0xff, 0xe2, 0, 0])
    head.writeUInt16BE(length + 2, 2)
    parts.push(head, Buffer.alloc(length))
    padding -= length
  }
  const sof = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 0, 0, 0, 3])
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  parts.push(sof, Buffer.alloc(12))
  return Buffer.concat(parts)
}

function dir(t: { after: (fn: () => void) => void }): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "frizz-image-size-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test("every format the gallery shows is sized from its header", (t) => {
  const root = dir(t)
  const cases: [string, Buffer, [number, number] | null][] = [
    ["a.png", png(2880, 1800), [2880, 1800]],
    ["a.gif", gif(320, 240), [320, 240]],
    ["x.webp", webp("VP8X", 1500, 989), [1500, 989]],
    ["l.webp", webp("VP8L", 680, 504), [680, 504]],
    ["v.webp", webp("VP8 ", 1382, 418), [1382, 418]],
    ["a.jpg", jpeg(1200, 800), [1200, 800]],
    // Stored landscape and marked to turn a quarter: the browser draws it portrait, and so must the box.
    ["rotated.jpg", jpeg(4032, 3024, { orientation: 6 }), [3024, 4032]],
    ["upright.jpg", jpeg(4032, 3024, { orientation: 3 }), [4032, 3024]],
    // A frame header 200KB in, past the first read, behind a camera's metadata.
    ["deep.jpg", jpeg(640, 480, { padding: 200_000 }), [640, 480]],
    ["junk.png", Buffer.from("not a picture at all, just words"), null],
    ["empty.png", Buffer.alloc(0), null],
  ]
  for (const [name, bytes, size] of cases) {
    writeFileSync(join(root, name), bytes)
    assert.deepEqual(readImageSize(join(root, name)), size, name)
  }
  assert.equal(readImageSize(join(root, "missing.png")), null)
})

test("a path is resolved to what the board resolves the same text to", () => {
  const base = { dir: "/repo", home: "/Users/me" }
  assert.equal(imagePathFor("/tmp/a.png", base), "/tmp/a.png")
  assert.equal(imagePathFor("/tmp/a%20b.png", base), "/tmp/a b.png")
  assert.equal(imagePathFor("shots/a.png", base), "/repo/shots/a.png")
  assert.equal(imagePathFor("./shots/a.png", base), "/repo/shots/a.png")
  assert.equal(imagePathFor("~/Desktop/a.jpeg", base), "/Users/me/Desktop/a.jpeg")
  assert.equal(imagePathFor("file:///tmp/a.webp", base), "/tmp/a.webp")
  assert.equal(imagePathFor("/tmp/a.png.", base), "/tmp/a.png")
  assert.equal(imagePathFor("/tmp/a.png#zoom", base), "/tmp/a.png")
  assert.equal(imagePathFor("https://example.com/a.png", base), null)
  assert.equal(imagePathFor("//cdn/a.png", base), null)
  assert.equal(imagePathFor("/tmp/a.txt", base), null)
  assert.equal(imagePathFor("shots/a.png", { dir: "", home: "" }), null)
})

test("each message carries the sizes of the pictures it shows, and nothing else changes", (t) => {
  const root = dir(t)
  writeFileSync(join(root, "before.png"), png(1440, 900))
  writeFileSync(join(root, "after.png"), png(390, 844))
  writeFileSync(join(root, "sent.png"), png(100, 50))
  const message = (text: string, extra: Partial<TranscriptMessage> = {}): TranscriptMessage => ({ role: "assistant", text, tools: [], ...extra })
  const plain = message("No pictures here.")
  const messages = [
    plain,
    message(`Fixed.\n\n\`\`\`lightbox\n${root}/before.png  Before: the old one\nafter.png  After\n${root}/gone.png\n\`\`\``),
    message(`![shot](${root}/before.png) and a link to (${root}/after.png).`),
    message("", { tools: [{ name: "SendUserFile", sentImages: [join(root, "sent.png")] }] }),
  ]
  const out = projectTranscriptImageSizes(messages, { dir: root, home: "/nowhere" })
  assert.equal(out[0], plain)
  assert.deepEqual(out[1].imageSizes, { [join(root, "before.png")]: [1440, 900], [join(root, "after.png")]: [390, 844] })
  assert.deepEqual(out[2].imageSizes, { [join(root, "before.png")]: [1440, 900], [join(root, "after.png")]: [390, 844] })
  assert.deepEqual(out[3].imageSizes, { [join(root, "sent.png")]: [100, 50] })
  // A transcript with no picture is handed back as it came.
  assert.equal(projectTranscriptImageSizes([plain], { dir: root, home: "" })[0], plain)
})

test("a picture asked for again with its tag answers 304, until the file changes", (t) => {
  const root = dir(t)
  const file = join(root, "shot.png")
  writeFileSync(file, png(10, 10))
  const first = resolveLocalImage(file)
  assert.equal(first.status, 200)
  if (first.status !== 200) return
  const etag = localImageEtag(first)
  assert.equal(localImageNotModified(first, etag), true)
  assert.equal(localImageNotModified(first, `W/"other", ${etag}`), true)
  assert.equal(localImageNotModified(first, undefined), false)
  // Retaken at the same path: a new size, a new tag, the new bytes.
  writeFileSync(file, Buffer.concat([png(20, 10), Buffer.alloc(100)]))
  const retaken = resolveLocalImage(file)
  assert.equal(retaken.status, 200)
  if (retaken.status !== 200) return
  assert.notEqual(localImageEtag(retaken), etag)
  assert.equal(localImageNotModified(retaken, etag), false)
  // A range is never answered 304: a video seeks with ranges, and each one needs its bytes.
  const ranged = resolveLocalImage(file, "bytes=0-3")
  assert.equal(ranged.status, 206)
  if (ranged.status === 206) assert.equal(localImageNotModified(ranged, localImageEtag(ranged)), false)
})

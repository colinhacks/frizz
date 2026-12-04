import { closeSync, openSync, readSync, statSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { parseLightboxLine, type TranscriptMessage } from "@frizz/shared"
import { resolveLocalImage } from "./local-image.ts"

// A PICTURE IS DRAWN AT ITS OWN SHAPE ON ITS FIRST FRAME. The transcript draws every picture a worker shows
// — a ```lightbox gallery, a bare path on its own line, a SendUserFile delivery — from /local-image, and a
// screenshot there is the full-size file, often megabytes. Until it arrived the browser had no shape for
// it: a gallery tiled it at a guessed 16:10 and a lone picture was 0px tall, and each one that landed
// re-laid its message out. On a thread opened at its tail every one of those moved the text the reader
// had landed on (2026-12-04: "I always see a lag and jump in the layout in my scroll position").
//
// The shape is in the file's first bytes, so the server reads it there and ships it with the message
// (`imageSizes`, keyed by the absolute path the browser resolves the same text to), and the browser lays
// each picture out at its real shape before a byte of it has downloaded. A path the server cannot place —
// one that names nothing, a relative path it resolves differently, a format it does not read — has no
// entry, and that picture is laid out the way it always was, once it loads.
//
// A size says a file exists, so it reaches a reader only for a file that reader may open: a read-and-answer
// session is sent the sizes of the files /local-image would serve it (remote-reads.ts), and no others
// (`mayRead`, below; the live push filters per socket in app-socket.ts).

/** Width and height as the browser DRAWS the picture: a JPEG's EXIF rotation already applied. */
export type ImageSize = [width: number, height: number]

const HEADER = 64 * 1024
// A JPEG's frame header follows its metadata segments; a camera's EXIF with an embedded thumbnail can
// push it past the first read, so the marker walk reads on, segment by segment, up to here.
const JPEG_SCAN_LIMIT = 1024 * 1024

function readAt(fd: number, position: number, length: number): Buffer {
  const buf = Buffer.alloc(length)
  const n = readSync(fd, buf, 0, length, position)
  return buf.subarray(0, n)
}

/** The size the browser draws the image at `file`, from its header; null for anything it cannot read. */
export function readImageSize(file: string): ImageSize | null {
  let fd: number
  try {
    fd = openSync(file, "r")
  } catch {
    return null
  }
  try {
    const head = readAt(fd, 0, HEADER)
    return pngSize(head) ?? gifSize(head) ?? webpSize(head) ?? jpegSize(fd, head)
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

const positive = (w: number, h: number): ImageSize | null => (w > 0 && h > 0 ? [w, h] : null)

function pngSize(b: Buffer): ImageSize | null {
  // Signature, then the IHDR chunk: length(4) "IHDR"(4) width(4) height(4).
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString("latin1", 12, 16) !== "IHDR") return null
  return positive(b.readUInt32BE(16), b.readUInt32BE(20))
}

function gifSize(b: Buffer): ImageSize | null {
  if (b.length < 10 || b.toString("latin1", 0, 4) !== "GIF8") return null
  return positive(b.readUInt16LE(6), b.readUInt16LE(8))
}

function webpSize(b: Buffer): ImageSize | null {
  if (b.length < 30 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WEBP") return null
  const chunk = b.toString("latin1", 12, 16)
  if (chunk === "VP8X") return positive(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3))
  if (chunk === "VP8L") {
    const bits = b.readUInt32LE(21)
    return positive(1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff))
  }
  if (chunk === "VP8 ") return positive(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff)
  return null
}

// The JPEG marker walk: each segment is FF <marker> <length:2> <payload>, until a start-of-frame
// (C0–CF, less the DHT/JPG/DAC markers C4, C8, CC) whose payload is precision(1) height(2) width(2).
// An APP1 Exif segment on the way may say the picture is stored rotated, which the browser applies.
function jpegSize(fd: number, head: Buffer): ImageSize | null {
  if (head.length < 4 || head[0] !== 0xff || head[1] !== 0xd8) return null
  let pos = 2
  let orientation = 1
  let buf = head
  let bufStart = 0
  const bytes = (at: number, length: number): Buffer => {
    if (at >= bufStart && at + length <= bufStart + buf.length) return buf.subarray(at - bufStart, at - bufStart + length)
    bufStart = at
    buf = readAt(fd, at, Math.max(length, 4096))
    return buf.subarray(0, length)
  }
  while (pos < JPEG_SCAN_LIMIT) {
    const marker = bytes(pos, 4)
    if (marker.length < 4 || marker[0] !== 0xff) return null
    const type = marker[1]
    // Fill bytes before a marker.
    if (type === 0xff) {
      pos += 1
      continue
    }
    const length = marker.readUInt16BE(2)
    if (length < 2) return null
    if (type >= 0xc0 && type <= 0xcf && type !== 0xc4 && type !== 0xc8 && type !== 0xcc) {
      const frame = bytes(pos + 4, 5)
      if (frame.length < 5) return null
      const size = positive(frame.readUInt16BE(3), frame.readUInt16BE(1))
      if (!size) return null
      return orientation >= 5 && orientation <= 8 ? [size[1], size[0]] : size
    }
    if (type === 0xe1) orientation = exifOrientation(bytes(pos + 4, length - 2)) ?? orientation
    // Start of scan or end of image before any frame header: nothing to read.
    if (type === 0xda || type === 0xd9) return null
    pos += 2 + length
  }
  return null
}

function exifOrientation(seg: Buffer): number | null {
  if (seg.length < 14 || seg.toString("latin1", 0, 6) !== "Exif\0\0") return null
  const tiff = seg.subarray(6)
  const little = tiff.toString("latin1", 0, 2) === "II"
  const u16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at))
  const u32 = (at: number) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at))
  const ifd = u32(4)
  if (ifd + 2 > tiff.length) return null
  const count = u16(ifd)
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > tiff.length) return null
    if (u16(entry) === 0x0112) return u16(entry + 8)
  }
  return null
}

// One stat per path per few seconds, whatever the push rate: the live push re-projects a thread's latest
// window on every byte the worker writes, and a screenshot retaken at the same path has to show its new
// shape. The size itself is read again only when the file's mtime or length moved.
interface Known {
  checkedAt: number
  mtimeMs: number
  bytes: number
  size: ImageSize | null
}
const known = new Map<string, Known>()
const KNOWN_MAX = 4000
const RECHECK_MS = 2000

/** The drawn size of the image the browser would ask /local-image for at `path`, or null. */
export function localImageSize(path: string, now = Date.now()): ImageSize | null {
  const hit = known.get(path)
  if (hit && now - hit.checkedAt < RECHECK_MS) return hit.size
  const served = resolveLocalImage(path)
  if (served.status !== 200 || !served.contentType.startsWith("image/")) {
    known.delete(path)
    return null
  }
  let mtimeMs: number
  try {
    mtimeMs = statSync(served.file).mtimeMs
  } catch {
    return null
  }
  const size = hit && hit.mtimeMs === mtimeMs && hit.bytes === served.size ? hit.size : readImageSize(served.file)
  known.delete(path)
  known.set(path, { checkedAt: now, mtimeMs, bytes: served.size, size })
  if (known.size > KNOWN_MAX) known.delete(known.keys().next().value!)
  return size
}

const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp)$/i
// Cheap gate before any split: a message naming no image never pays for the scan.
const MAY_NAME_IMAGE = /\.(?:png|jpe?g|gif|webp)/i
// What ends a path in prose: whitespace and the punctuation Markdown wraps one in (`code`, (link),
// <autolink>, [label], "quotes").
const PATH_BREAK = /[\s()<>[\]"'`|]+/
// Bounds a pathological message: past this many candidates the rest are laid out on load.
const MAX_CANDIDATES = 64

function decode(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/**
 * The absolute path the browser resolves `token` to (web lib/markdownTargets: resolveRelativeLocalPath,
 * then localMarkdownTarget), or null for anything it would not ask /local-image for.
 */
export function imagePathFor(token: string, base: { dir: string; home: string }): string | null {
  const raw = token.replace(/[.,;:!?]+$/u, "").replace(/[?#].*$/u, "")
  if (!IMAGE_EXT.test(raw)) return null
  if (/^file:\/\//i.test(raw)) {
    try {
      const url = new URL(raw)
      return url.hostname && url.hostname !== "localhost" ? null : decode(url.pathname)
    } catch {
      return null
    }
  }
  // A Windows drive path, as the board takes one (web markdownTargets WINDOWS_ABSOLUTE_PATH), before the
  // scheme test below reads its drive letter as a URL scheme.
  if (/^[a-z]:[\\/]/i.test(decode(raw))) return decode(raw)
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//")) return null
  const path = decode(raw)
  if (path.startsWith("/")) return path
  if (path === "~" || path.startsWith("~/")) return base.home ? join(base.home, path.slice(2)) : null
  if (!base.dir || !isAbsolute(base.dir)) return null
  return join(base.dir, path)
}

/**
 * Every image a message's text and tool pictures name that the server can size, by resolved path. A path
 * is read two ways: each line through the gallery's own line grammar (a ```lightbox entry, or a bare path
 * line, either of which may hold spaces), and each whitespace-separated token, for a path in a sentence.
 * `mayRead` keeps only the files the reader may open.
 */
export function messageImageSizes(message: TranscriptMessage, base: { dir: string; home: string }, mayRead?: (path: string) => boolean): Record<string, ImageSize> | undefined {
  const paths = new Set<string>()
  for (const tool of message.tools) {
    for (const sent of tool.sentImages ?? []) paths.add(sent)
    // A screenshot or an image Read, drawn in its collapsed card (web ChatView ToolImageCard).
    if (tool.outputImage) paths.add(tool.outputImage)
  }
  const add = (raw: string) => {
    const path = imagePathFor(raw, base)
    if (path) paths.add(path)
  }
  if (MAY_NAME_IMAGE.test(message.text)) {
    for (const line of message.text.split("\n")) {
      if (paths.size >= MAX_CANDIDATES) break
      if (!MAY_NAME_IMAGE.test(line)) continue
      const entry = parseLightboxLine(line)
      if (entry) add(entry.target)
      for (const token of line.split(PATH_BREAK)) if (MAY_NAME_IMAGE.test(token)) add(token)
    }
  }
  let out: Record<string, ImageSize> | undefined
  for (const path of paths) {
    if (mayRead && !mayRead(path)) continue
    const size = localImageSize(path)
    if (size) (out ??= {})[path] = size
  }
  return out
}

/**
 * Fill in `imageSizes` on every message that names a picture the server can size. Returns the input
 * array unchanged when none does, so a transcript with no pictures costs one regex test per message.
 */
export function projectTranscriptImageSizes(messages: readonly TranscriptMessage[], base: { dir: string; home: string }, mayRead?: (path: string) => boolean): TranscriptMessage[] {
  let changed = false
  const out = messages.map((message) => {
    if (message.kind === "event") return message
    const imageSizes = messageImageSizes(message, base, mayRead)
    if (!imageSizes) return message
    changed = true
    return { ...message, imageSizes }
  })
  return changed ? out : (messages as TranscriptMessage[])
}

/**
 * A message's sizes cut to the files a confined reader may open, as JSON: for a live push already encoded
 * for every reader (app-socket.ts), where only a message that carries sizes is re-encoded.
 */
export function confineImageSizesJson(json: string, mayRead: (path: string) => boolean): string {
  if (!json.includes('"imageSizes"')) return json
  const message = JSON.parse(json) as TranscriptMessage
  const sizes = message.imageSizes
  if (!sizes) return json
  const kept = Object.fromEntries(Object.entries(sizes).filter(([path]) => mayRead(path)))
  if (Object.keys(kept).length === Object.keys(sizes).length) return json
  const { imageSizes: _dropped, ...rest } = message
  return JSON.stringify(Object.keys(kept).length ? { ...rest, imageSizes: kept } : rest)
}

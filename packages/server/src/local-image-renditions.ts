import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { snapLocalImageWidth } from "@frizz/shared/local-image-widths"
import { frizzPaths } from "./frizz-paths.ts"
import { localImageEtag, resolveLocalImage, type LocalImageFile, type LocalImageResult } from "./local-image.ts"
import { decodePngAsync, encodePngAsync, MAX_DECODE_PIXELS, pngInfo, rasterDimensions, resizeToAsync } from "./raster.ts"

// SHRUNKEN COPIES OF A WORKER'S SCREENSHOTS — `/local-image?path=…&w=<device px>`.
//
// A transcript draws a screenshot at a fraction of its size: a gallery tile on a phone is ~160 CSS px
// wide, ~480 device px at 3x, and the file is a 2,880px capture of a desktop. Measured 2026-12-04 on a
// phone-sized page, opening a thread with five pictures downloaded 5.6 MB of PNG to fill five tiles. The
// page now names the width it needs (snapped to LOCAL_IMAGE_WIDTHS, so one picture has a handful of
// copies however many layouts ask) and this answers with a copy that wide, made once and kept on disk
// under Frizz's cache root, where every byte of it can be regenerated. The viewer still asks for the
// original, which is what a picture opened full screen and zoomed is for.
//
// The ORIGINAL is served instead — the same bytes `/local-image?path=` answers — whenever a copy would not
// help: a file no wider than the width asked (this never enlarges), anything but a still PNG (a JPEG, a
// GIF, a WebP and an animated PNG pass through untouched: raster.ts decodes none of them, and a worker's
// screenshot is a PNG), a picture past the decoder's 4096² cap (a full-page capture), and a copy that came
// out no smaller than the file, which a flat, well-compressed original can be. A verdict for the original is
// kept on disk as an empty `.orig` file beside the copies, so each picture is weighed once.
//
// The same machinery as the project icons' renditions (icon-renditions.ts, raster.ts), and no image
// dependency: raster.ts says why. What differs is the size of the work. A 2,880×1,800 capture takes ~100ms
// to decode and ~60ms to shrink on an M1 Max, and the process doing it is the one answering every request
// (the restart supervisor serves this route for the main user), so copies are made ONE AT A TIME, and the
// decode, the shrink and the encode each yield to the event loop every ~10ms of work (raster.ts
// decodePngAsync); in one piece each, a 4096² capture held the thread for ~500ms.

/** Bump to remake every copy on the machine — a better filter, a different encoding. */
export const PICTURE_RENDITION_VERSION = 1

/**
 * The copies kept, oldest dropped first. A copy is ~50–700 KB, so this is at most a few hundred MB, and a
 * board's working set — the pictures of the threads someone actually opens — is far smaller.
 */
export const PICTURE_RENDITIONS_KEPT = 400

/**
 * The largest file a copy is made from. A screenshot is 1–8 MB and a 4096² one at most ~65 MB; a PNG past
 * this is padded with chunks no picture needs, and is served as it is rather than read into memory whole.
 */
export const MAX_PICTURE_SOURCE_BYTES = 64 * 1024 * 1024

export function pictureRenditionDir(): string {
  return join(frizzPaths().cache, "picture-renditions")
}

/** What `/local-image` answers: the resolver's own verdicts, or a file to stream with the tag that names it. */
export type ServedLocalImage = Exclude<LocalImageResult, LocalImageFile> | (LocalImageFile & { etag?: string })

/**
 * `/local-image`, from its query, for both HTTP callers (app.ts and restart-supervisor.ts, which must
 * answer alike). Without a usable `w` it is resolveLocalImage, byte ranges and all, and a whole answer
 * carries the original's tag (localImageEtag). With one, a PNG is
 * answered whole — a picture is never asked for in ranges, and a copy's bytes are not the original's —
 * with an `etag` naming this version of the file at this width, so a reopened thread revalidates its tiles
 * rather than downloading them again.
 */
export async function resolveLocalImageRequest(
  rawPath: string | undefined,
  range: string | null | undefined,
  width: string | null | undefined,
  options: { restore?: (path: string) => boolean; cacheDir?: string; fresh?: (etag: string) => boolean } = {},
): Promise<ServedLocalImage> {
  const snapped = width ? snapLocalImageWidth(Number(width)) : undefined
  if (snapped === undefined) {
    const plain = resolveLocalImage(rawPath, range, options.restore)
    // The original's own validator, which a whole answer can be revalidated against (a range never is).
    return plain.status === 200 ? { ...plain, etag: localImageEtag(plain) } : plain
  }
  const original = resolveLocalImage(rawPath, null, options.restore)
  if (original.status !== 200) return original
  // Not a PNG, so no copy: the original whole, under its own tag, as the plain route would answer it.
  if (original.contentType !== "image/png") return { ...original, etag: localImageEtag(original) }
  const etag = renditionEtag(original, snapped)
  // The tag names the file's version and the width, not the copy, so a page that already holds this one is
  // answered 304 by the caller without the copy being made again: copies are pruned, and a reopened thread
  // revalidating its tiles would otherwise remake every one that was.
  if (options.fresh?.(etag)) return { ...original, etag }
  const served = await pictureRendition(original, snapped, options.cacheDir ?? pictureRenditionDir())
  // The original standing in for a copy that could not be made this time (a full or read-only cache, a file
  // rewritten mid-read) is not what this tag names: tagged, a browser would hold it and be answered 304 by
  // `fresh` for as long as the file stands, long after the cache recovered. Under the original's own tag, as
  // the plain route answers it, it is revalidated as the original, and asked for again once a copy exists.
  if (served === FAILED) return { ...original, etag: localImageEtag(original) }
  return { ...served, etag }
}

// Weak: it names the file's version and the width asked rather than the bytes. The bytes for one version at
// one width are always the same (the copy, or the original when no copy beats it), so a 304 is never stale.
function renditionEtag(original: LocalImageFile, width: number): string {
  return `W/"${original.size.toString(36)}-${Math.floor(original.mtimeMs).toString(36)}-w${width}.r${PICTURE_RENDITION_VERSION}"`
}

/** A path's share of a copy's name: copies of one file are found, and dropped, by it. */
function pathKey(file: string): string {
  return createHash("sha256").update(file).digest("hex").slice(0, 16)
}

/** A copy that could not be made this time, rather than an original that is the answer at this width. */
const FAILED = Symbol("copy failed")

/** What making a copy came to: the copy's file, the original as the verdict (`.orig`), or FAILED. */
type Made = string | "original" | typeof FAILED

const making = new Map<string, Promise<Made>>()
let queue: Promise<unknown> = Promise.resolve()

/**
 * The copy of `original` at `width`; `original` itself when no copy is the better answer; FAILED when a copy
 * could not be made this time, which the caller answers with the original, untagged.
 */
async function pictureRendition(original: LocalImageFile, width: number, dir: string): Promise<LocalImageFile | typeof FAILED> {
  const key = pathKey(original.file)
  // The file's identity is its path, size and mtime: a picture a worker retakes at the same path is a new
  // copy, and the stale one is dropped when that copy is written.
  const version = `${key}-${original.size.toString(36)}-${Math.floor(original.mtimeMs).toString(36)}`
  const stem = `${version}-w${width}.v${PICTURE_RENDITION_VERSION}`
  const copy = join(dir, `${stem}.png`)
  const kept = fileSize(copy)
  if (kept !== undefined) return asPng(original, copy, kept)
  if (existsSync(join(dir, `${stem}.orig`))) return original
  let made = making.get(stem)
  if (!made) {
    const job = queue.then(() => makeRendition(original, width, dir, key, version, stem))
    queue = job.catch(() => undefined)
    made = job.catch((): Made => FAILED).finally(() => making.delete(stem))
    making.set(stem, made)
  }
  const file = await made
  if (file === "original") return original
  // Pruned between its write and this read: there is no copy to serve this time.
  const size = file === FAILED ? undefined : fileSize(file)
  return file !== FAILED && size !== undefined ? asPng(original, file, size) : FAILED
}

function asPng(original: LocalImageFile, file: string, size: number): LocalImageFile {
  return { status: 200, contentType: "image/png", file, size, mtimeMs: original.mtimeMs, start: 0, end: size - 1 }
}

function fileSize(file: string): number | undefined {
  try {
    const stat = statSync(file)
    return stat.isFile() && stat.size > 0 ? stat.size : undefined
  } catch {
    return undefined
  }
}

async function makeRendition(original: LocalImageFile, width: number, dir: string, key: string, version: string, stem: string): Promise<Made> {
  if (original.size > MAX_PICTURE_SOURCE_BYTES) return "original"
  const bytes = await readFile(original.file)
  // Rewritten between the stat and the read: answer with the original, and keep nothing under a name that
  // no longer describes the file.
  if (bytes.length !== original.size) return FAILED
  const png = await shrink(bytes, width)
  try {
    mkdirSync(dir, { recursive: true })
    // The copies of an older version of this file are dead: no tag a page holds names them any more.
    for (const name of readdirSync(dir)) if (name.startsWith(`${key}-`) && !name.startsWith(`${version}-`)) rmSync(join(dir, name), { force: true })
    const target = join(dir, png ? `${stem}.png` : `${stem}.orig`)
    // Renamed into place, so a concurrent reader sees the whole file or none of it.
    const partial = `${target}.${process.pid}.tmp`
    writeFileSync(partial, png ?? "")
    renameSync(partial, target)
    prune(dir)
    return png ? target : "original"
  } catch {
    // A read-only or full cache: the original is served, and the copy is tried again next time. A verdict
    // for the original is still the answer at this width, kept or not.
    return png ? FAILED : "original"
  }
}

/** The copy's bytes, or undefined when the original is the better answer. */
async function shrink(bytes: Buffer, width: number): Promise<Buffer | undefined> {
  const info = pngInfo(bytes)
  const size = rasterDimensions(bytes)
  if (!info || info.animated || !size || size.width <= width || size.width * size.height > MAX_DECODE_PIXELS) return undefined
  const image = await decodePngAsync(bytes)
  if (!image) return undefined
  const small = await resizeToAsync(image, width, Math.max(1, Math.round((image.height * width) / image.width)))
  const png = await encodePngAsync(small, info.colorChunks)
  return png.length < bytes.length ? png : undefined
}

function prune(dir: string): void {
  const names = readdirSync(dir).filter((name) => !name.endsWith(".tmp"))
  if (names.length <= PICTURE_RENDITIONS_KEPT) return
  const aged = names.map((name) => {
    try {
      return { name, at: statSync(join(dir, name)).mtimeMs }
    } catch {
      return { name, at: 0 }
    }
  }).sort((a, b) => a.at - b.at)
  for (const { name } of aged.slice(0, names.length - PICTURE_RENDITIONS_KEPT)) rmSync(join(dir, name), { force: true })
}

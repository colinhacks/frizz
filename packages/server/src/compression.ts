import { createHash } from "node:crypto"
import { promisify } from "node:util"
import { brotliCompress, brotliCompressSync, constants, gzip, gzipSync } from "node:zlib"

/**
 * Response compression for the RPC surface, and the quick copy of a static file.
 *
 * Measured on this project's real board payload (472 threads, 780 KB of JSON), which is what every
 * page load fetches and what made a remote board feel slow — the server answered in 11 ms and then
 * pushed 780 KB up a home connection through the tunnel:
 *
 *   gzip  q6   159 KB    8.6 ms   4.9x
 *   br    q4   150 KB    5.6 ms   5.2x     <- chosen
 *   br    q11  124 KB   940.1 ms  6.3x     <- better ratio, absurd for a per-request path
 *
 * Brotli at q4 beats gzip q6 on BOTH size and time, so it is preferred when the client accepts it.
 * q11 is the trap: the extra 26 KB costs almost a second of CPU on every request.
 *
 * STATIC FILES ARE THE OTHER CASE, and they get the opposite answer. A built asset never changes under
 * its URL, so it is compressed once per server and the result is cached (index.ts `encodedStatic`):
 * q11's cost is paid once per file, not per request, and every byte it saves is saved on every cold
 * load after it. Measured on the web build of 2026-12-18 (72 compressible files, 6.0 MB):
 *
 *   br   q4   1,712 KB      45 ms   whole build; the entry chunk 501 KB
 *   br   q11  1,434 KB   5,582 ms   whole build; the entry chunk 412 KB (-18%), ~2 s of it alone
 *   gzip q6   1,720 KB
 *   gzip q9   1,715 KB      97 ms   next to nothing, but next to free as well
 *
 * So a static file is served from `compressMax` once that has run, and from `compress` until it has:
 * the quick copy answers at once, the small one is made off the event loop (libuv's pool, one file at
 * a time) and replaces it in the cache when it is done, and no request ever waits on q11. A boot starts
 * on the files the shell names (index.ts `warmStaticCompression`); any other file starts when it is
 * first asked for.
 *
 * Precompressing at build time was the other way to get there, and it would also cover the reload
 * that races a restart. It was not taken because every `.br` beside its file ships in the npm tarball,
 * where it cannot be compressed again: +1.4 MB on a 4.0 MB frizz-server download, paid by every
 * install on every update, to save bytes that only a browser on a slow link feels. That browser is
 * rarely the one that reloads in the seconds after a restart, which is the only window this misses.
 *
 * Deliberately NOT applied to the SSE stream. Compressing a long-lived event stream buffers frames
 * until the compressor decides to flush, which turns a live board into a stuttering one — the exact
 * failure this is supposed to fix, moved somewhere worse.
 */

/** Below this, framing and CPU cost more than the bytes saved. */
export const MIN_COMPRESS_BYTES = 1024

export type ContentEncoding = "br" | "gzip"

/**
 * Which encoding to use, honouring the client's list and its `q=0` refusals.
 *
 * `identity;q=0` and `*;q=0` are real things a client can say, and ignoring them means sending an
 * encoding that was explicitly refused.
 */
export function negotiateEncoding(acceptEncoding: string | undefined | null): ContentEncoding | null {
  if (!acceptEncoding) return null
  const offers = new Map<string, number>()
  for (const part of acceptEncoding.split(",")) {
    const [name, ...params] = part.trim().split(";")
    if (!name) continue
    const q = params
      .map((p) => /^\s*q=([0-9.]+)\s*$/i.exec(p))
      .find(Boolean)
    offers.set(name.trim().toLowerCase(), q ? Number(q[1]) : 1)
  }
  const wildcard = offers.get("*")
  const accepted = (name: ContentEncoding): boolean => {
    const explicit = offers.get(name)
    if (explicit !== undefined) return explicit > 0
    return wildcard !== undefined && wildcard > 0
  }
  if (accepted("br")) return "br"
  if (accepted("gzip")) return "gzip"
  return null
}

/** Compress at the measured sweet spot for each encoding. */
export function compress(body: Uint8Array, encoding: ContentEncoding): Uint8Array<ArrayBuffer> {
  const out = encoding === "br"
    ? brotliCompressSync(body, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: 4,
          // Telling brotli the input size lets it size its window instead of guessing.
          [constants.BROTLI_PARAM_SIZE_HINT]: body.byteLength,
        },
      })
    : gzipSync(body, { level: 6 })
  // Copy out of Node's Buffer (whose ArrayBufferLike is not a plain ArrayBuffer) so this is a valid
  // BodyInit for the web Response the middleware builds.
  return Uint8Array.from(out)
}

const brotliCompressAsync = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

/**
 * The smallest copy each encoding makes, for a body compressed once and served many times (a static
 * file). Never on a per-request path: brotli q11 costs ~1 s per MB. It runs on libuv's thread pool, so
 * the event loop is free while it does.
 */
export async function compressMax(body: Uint8Array, encoding: ContentEncoding): Promise<Uint8Array<ArrayBuffer>> {
  const out = encoding === "br"
    ? await brotliCompressAsync(body, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
          [constants.BROTLI_PARAM_SIZE_HINT]: body.byteLength,
        },
      })
    : await gzipAsync(body, { level: constants.Z_BEST_COMPRESSION })
  return Uint8Array.from(out)
}

/** Is this response worth compressing, and safe to? */
export function shouldCompress(headers: Headers, byteLength: number): boolean {
  if (byteLength < MIN_COMPRESS_BYTES) return false
  // Never double-encode something already encoded upstream.
  if (headers.has("content-encoding")) return false
  const type = headers.get("content-type") ?? ""
  // Event streams are excluded by path too, but a belt-and-braces check keeps a future route from
  // silently acquiring a buffering compressor.
  if (type.includes("text/event-stream")) return false
  return /json|text\/|javascript|xml|svg/i.test(type)
}

/**
 * An RPC answer's validator: weak, over the UNCOMPRESSED body, so a br and a gzip copy of one answer
 * revalidate alike. SHA-1 for speed (~1 GB/s here, 2 ms on a 2 MB board against ~13 ms of brotli it
 * saves on a match); it is a cache key on the caller's own data, not a security boundary.
 */
export function rpcEtag(body: Uint8Array): string {
  return `W/"${createHash("sha1").update(body).digest("base64url")}"`
}

/** `If-None-Match` names this tag (weak comparison, as RFC 9110 has for that header), or `*`. */
export function etagMatches(ifNoneMatch: string | undefined | null, etag: string): boolean {
  if (!ifNoneMatch) return false
  const bare = (tag: string) => tag.trim().replace(/^W\//, "")
  return ifNoneMatch.split(",").some((tag) => tag.trim() === "*" || bare(tag) === bare(etag))
}

/** Store it, but ask the server every time: an answer is never served from cache unchecked. */
export const RPC_CACHE_CONTROL = "private, no-cache"

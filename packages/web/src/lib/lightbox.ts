// The ```lightbox fence: a worker lists image and video files, one per line, and Frizz renders them as
// ONE gallery the human can click through (components/Lightbox.tsx) instead of a stack of full-width
// frames — in the transcript, and on every card and reader that renders a worker's Markdown. It is THE
// way a worker shows the human a picture: a picture a tool returned folds into the collapsed tool digest
// (lib/toolActivity.isToolActivityException), and only a fence puts one in front of the human.
//
//   ```lightbox
//   /tmp/shots/before.png  Before the fix
//   /tmp/shots/after.png   After the fix
//   /tmp/shots/flow.webm   The whole flow, recorded
//   ```
//
// A line is a path and, optionally, a caption after it (the grammar is @frizz/shared lightbox-lines.ts,
// which the server reads too, to size the same files). The grammar is deliberately FORGIVING, because a
// worker writes it from memory and the shapes it reaches for are all unambiguous: a bare path, a
// backticked path, a list item, and the Markdown image the worker contract already teaches
// (`![caption](/abs/shot.png)`). A caption may lead with a separator (`—`, `-`, `|`, `:`) and may be
// quoted; both are stripped. Paths with spaces work — a macOS "Screen Shot … at 1.23.45 PM.png" is the
// common case — because the path ends at the first image or video extension, not at the first space.
//
// Pure string logic, no DOM: the splitter in imagePaths.ts runs it during render and the tests run it
// under `node --test`. RESOLVING a path to a file the image proxy will serve happens in
// `resolveLightboxPath`, against the project root, exactly as a Markdown link's destination does.

import { parseLightboxBody, type LightboxEntry } from "@frizz/shared"
import { basename } from "./paths.ts"
import { isProxiedVideoPath, localImageUrlForTarget, localMarkdownTarget, resolveRelativeLocalPath } from "./markdownTargets.ts"

export { parseLightboxBody, type LightboxEntry }

/**
 * One picture — or video (isLightboxVideo) — the overlay can show: an absolute path the image proxy
 * serves, what its header calls it, and the caption it draws under it.
 */
export interface LightboxImage {
  path: string
  /**
   * What the viewer's header calls the picture: the entry's title, else the file's own name. Never the
   * caption, which the viewer draws under the picture instead, so the header does not say it twice.
   */
  label: string
  /** True when `label` is a title — prose — rather than a file name, which is set in mono. */
  titled: boolean
  /** The worker's caption, drawn under the picture in the viewer as it is under the picture's tile. */
  caption?: string
  /**
   * The project of the surface it was opened from (its <ProjectScope>), so the viewer asks for the file at
   * the URL that surface used (lib/markdownTargets localImageUrl). Absent on a project's own page.
   */
  project?: string
}

/**
 * The absolute path a lightbox entry names, when it is an image or a video the `/local-image` proxy can
 * serve — else null. A relative target resolves against the project root and a `~` one against the server's
 * home, the same bases a Markdown link uses (lib/localPathBase.ts), so a worker can name a screenshot
 * under `.frizz/threads/<id>/` exactly as it typed it into the shell.
 */
export function resolveLightboxPath(target: string, base: { dir: string; home: string }): string | null {
  const absolute = resolveRelativeLocalPath(target, base.dir, base.home) ?? target
  const local = localMarkdownTarget(absolute)
  if (!local?.filePath) return null
  return localImageUrlForTarget(local) || isProxiedVideoPath(local.filePath) ? local.filePath : null
}

/**
 * A lightbox entry for a path that is already a file's own, such as a picture the human attached. A target
 * is read as a link (resolveLightboxPath), which drops a `#…` or `?…` tail and decodes percent escapes, so
 * a file named `design#2.png` or `50%.png` named nothing. Escaping those three gives the file back intact.
 */
export function lightboxEntryForPath(path: string): LightboxEntry {
  return { target: path.replace(/[%#?]/g, (ch) => encodeURIComponent(ch)) }
}

/** A lightbox entry that plays rather than shows: the gallery draws its first frame, the viewer plays it. */
export function isLightboxVideo(path: string): boolean {
  return isProxiedVideoPath(path)
}

/** What a tile calls a picture: the worker's caption, else its title, else the file's own name. */
export function lightboxLabel(entry: LightboxEntry, path: string | null): string {
  return entry.caption ?? entry.title ?? basename(path ?? entry.target)
}

/** The viewer's picture for a gallery entry the proxy serves at `path`. */
export function lightboxImage(entry: LightboxEntry, path: string): LightboxImage {
  const image: LightboxImage = entry.title
    ? { path, label: entry.title, titled: true }
    : { path, label: basename(path), titled: false }
  if (entry.caption) image.caption = entry.caption
  return image
}

/**
 * The name a download saves the picture under: the file's own name, which an untitled picture's label
 * already is — the one a tool's picture was copied from, not the hash-named cache copy it is served from
 * (lightboxImageFor). A titled picture's title is prose, so it saves under its file's name.
 */
export function lightboxFileName(image: LightboxImage): string {
  return image.titled ? basename(image.path) : image.label
}

// Text that names a file rather than describing one: what the sanitizer writes into an empty alt
// (`target.display`, the path as written), what a bare picture line carries (its basename), and what a
// tool's picture card writes (`Read: shots/board.png`).
const NAMES_A_FILE = /\.(?:png|jpe?g|gif|webp|mp4|m4v|webm|mov)$/i

/**
 * The overlay's picture for an image the transcript drew some other way — a bare path line (BlockImage),
 * a Markdown image, a tool's picture card — from its `<img>`'s path and alt text. The alt is the caption
 * when an author wrote one (`![The settings page](/abs/x.png)`); alt text that only names a file is not
 * a caption. Either way the header calls the picture by its file's name, and that name is the ALT's
 * when the alt names one, not the served path's: a tool's picture is served from a hash-named cache
 * copy, and its alt names the file it was.
 */
export function lightboxImageFor(path: string, alt: string | null | undefined): LightboxImage {
  const text = alt?.trim() ?? ""
  if (text !== "" && !NAMES_A_FILE.test(text)) return { path, label: basename(path), titled: false, caption: text }
  return { path, label: basename(text || path), titled: false }
}

import type { QueryClient } from "@tanstack/react-query"
import { fileRpc, localFileUrl } from "./consoleProjects.ts"
import { isPlainLeftClick } from "./standaloneThreadRoute.ts"
import { isThreadPageAddress, openPageInPlace, interactivePagesOn, threadPageHref } from "./pageRoute.ts"
import { standaloneThreadSlug } from "./standaloneThreadRoute.ts"
import { openLightbox, pushMarkdownDrawer, showToast, store, topThreadSlug } from "../store.ts"
import { copyTextToClipboard } from "./clipboard.ts"
import { lightboxImageFor } from "./lightbox.ts"
import { installLocalFileDragOut } from "./localFileDrag.ts"
import { localFileQuery } from "./localFileQuery.ts"
import { browserShowsPdf, isLightboxPath, isLocalHtmlFile, isLocalMarkdownFile, isLocalPdfFile, localImageUrl } from "./markdownTargets.ts"
import { basename } from "./paths.ts"
import { PICTURE_PENDING } from "../components/ImageFrame.tsx"
import { endPictureWait, holdPictureWait } from "./picturePending.ts"
import { isMobileViewport } from "./mobile.ts"

// One delegated listener covers every sanitized markdown surface (chat, the doc drawer, and
// drawers). It never follows file:// or an accidental same-origin pathname: only explicit data
// attributes emitted by markdown.ts reach the server's canonical-path allowlist gate.
export function installLocalFileLinkInterceptor(client?: QueryClient): () => void {
  readCache = client ?? null
  const handler = (event: MouseEvent) => {
    if (event.button !== 0 || event.defaultPrevented) return
    const source = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-local-path]") : null
    const path = source?.dataset.localPath
    if (!source || !path) return
    // A link to an HTML page is the browser's to follow (lib/markdown.ts mints it with the served
    // page's href and `target="_blank"`), like any other link: the same tab opening on a click as on
    // ⌘-click or the context menu's "Open link in new tab". On a phone a tap opens it in place.
    if (source instanceof HTMLAnchorElement && source.dataset.localImage !== "true" && isLocalHtmlFile(path)) {
      if (isPlainLeftClick(event) && isThreadPageAddress(source.pathname) && openPageInPlace(`${source.pathname}${source.search}${source.hash}`)) event.preventDefault()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (source.dataset.localImage === "true") openPicture(source, path)
    else openLocalPath(path)
  }
  document.addEventListener("click", handler)
  // A markdown file link is a span with the button role (lib/markdown.ts says why), so it gets a
  // button's keys here: Enter and Space activate it as a click would.
  const keys = (event: KeyboardEvent) => {
    if ((event.key !== "Enter" && event.key !== " ") || event.defaultPrevented || event.repeat) return
    const source = event.target instanceof HTMLElement && event.target.matches('[role="button"][data-local-path]') ? event.target : null
    if (!source) return
    event.preventDefault()
    source.click()
  }
  document.addEventListener("keydown", keys)
  const failed = imageFailureHandler()
  // `error` does NOT bubble, so the delegated listener has to run in the CAPTURE phase.
  document.addEventListener("error", failed, true)
  // Nor does `load`: a Markdown picture that has arrived, or failed, stops drawing its placeholder.
  document.addEventListener("load", pictureSettled, true)
  document.addEventListener("error", pictureSettled, true)
  // `animationstart` does bubble: a Markdown picture's placeholder goes onto the shared clock as it starts.
  document.addEventListener("animationstart", pictureWaiting)
  // The same elements drag out as their files, into Finder, Mail, Notes (lib/localFileDrag.ts).
  const removeDragOut = installLocalFileDragOut()
  return () => {
    document.removeEventListener("click", handler)
    document.removeEventListener("keydown", keys)
    document.removeEventListener("error", failed, true)
    document.removeEventListener("load", pictureSettled, true)
    document.removeEventListener("error", pictureSettled, true)
    document.removeEventListener("animationstart", pictureWaiting)
    removeDragOut()
  }
}

// A markdown screenshot whose file is gone — a /tmp shot that was cleaned up, a removed worktree,
// a path from another machine. `/local-image` 404s, and Chrome then paints its own broken-image glyph
// beside the alt text, which reads as a rendering fault in Frizz rather than as a missing file. Swap the
// dead <img> for the plain path, exactly as BlockImage's onError fallback does for the React-rendered
// case — nothing is silently swallowed, and the replacement holds one stable line instead of the
// zero-height-then-glyph box that made the whole message reflow.
//
// One delegated listener for the same reason the click handler is delegated: prose is injected as raw
// sanitized HTML on several surfaces (chat, question cards, fence cards, doc and plan drawers),
// so there is no React element to hang an onError on.
//
// SCOPED TO THOSE SURFACES ON PURPOSE. `data-local-image` is also carried by BlockImage's <img>, which
// React owns and which already has its own onError fallback; swapping that node out from under React
// would corrupt the tree it thinks it is reconciling. `.md-body`/`.md-inline` are set only by our own
// components around sanitized markdown, so they mark exactly the images React does NOT manage.
function imageFailureHandler(): (event: Event) => void {
  return (event) => {
    const img = event.target
    if (!(img instanceof HTMLImageElement) || img.dataset.localImage !== "true") return
    if (!img.closest(".md-body, .md-inline")) return
    const path = img.dataset.localPath ?? img.getAttribute("src") ?? ""
    const missing = document.createElement("span")
    missing.className = "md-image-missing font-mono-keep"
    missing.textContent = path
    // The author's alt text is the only description of what the picture showed; keep it reachable.
    if (img.alt && img.alt !== path) missing.title = img.alt
    // Take the FRAME with it when there is one (markdown.ts frames block images). Replacing only the
    // `<img>` would leave a bordered, matted box standing around a line of muted path text — a frame
    // advertising a picture that isn't there. BlockImage drops its frame on the same failure.
    ;(img.closest(".md-image-frame") ?? img).replaceWith(missing)
  }
}

// A Markdown picture is an HTML string (lib/markdown.ts frameImage), with no React element to hold whether
// it has loaded, so it carries its placeholder class until this takes it off (ImageFrame PICTURE_PENDING).
// Not scoped to the Markdown surfaces, unlike the failure handler: a picture React draws drops the class
// from its own state in the same event, so taking it off here first changes nothing React then writes,
// and a Markdown picture on a surface nobody listed never breathes on after it has landed. A failure clears
// it too: the failure handler above swaps out only pictures on the Markdown surfaces it names, and a dead
// picture anywhere else (or one from outside the project) would otherwise breathe forever.
function pictureSettled(event: Event): void {
  const img = event.target
  if (!(img instanceof HTMLImageElement) || !img.classList.contains(PICTURE_PENDING)) return
  img.classList.remove(PICTURE_PENDING)
  if (img.dataset.localPath) endPictureWait(img.dataset.localPath)
}

// A Markdown picture's placeholder, on the same clock as every other picture's (lib/picturePending.ts),
// keyed by its path as React's pictures key theirs. Only a picture named by `data-local-path`: a gallery
// tile's picture carries none, and keyed by its URL instead, a remount that asked for another size of the
// same file started a second wait and rewound the fade the tile's own ref had just put back (a gallery
// narrowed from rows to a strip on a 2× screen, colinhacks/frizz#293's review). A tile's wait is its own.
function pictureWaiting(event: Event): void {
  const img = event.target
  if (!(img instanceof HTMLImageElement) || !img.classList.contains(PICTURE_PENDING) || !img.dataset.localPath) return
  holdPictureWait(img, img.dataset.localPath)
}

// A picture opens in Frizz's own viewer (components/Lightbox.tsx) — a screenshot a worker drew as a
// bare path line (BlockImage) or as Markdown, on any surface — with every other picture of the same
// message beside it, so a turn's screenshots page like a ```lightbox gallery's. The message is the
// transcript's `data-frizz-msg` root; a card or a reader, which hold one message, is its `.md-body`. A
// LINK to a picture names one picture, so it opens alone.
function openPicture(source: HTMLElement, path: string): void {
  if (!(source instanceof HTMLImageElement)) {
    openLightbox([lightboxImageFor(path, source.textContent)], 0)
    return
  }
  const scope = source.closest("[data-frizz-msg]") ?? source.closest(".md-body, .md-inline")
  const pictures = scope ? [...scope.querySelectorAll<HTMLImageElement>('img[data-local-image="true"][data-local-path]')] : [source]
  // Each at the URL its own surface drew it from (`data-local-project`, lib/markdownTargets localImageUrl).
  const opened = pictures.map((img) => {
    const image = lightboxImageFor(img.dataset.localPath!, img.alt)
    return img.dataset.localProject ? { ...image, project: img.dataset.localProject } : image
  })
  openLightbox(opened, Math.max(pictures.indexOf(source), 0))
}

// Use Frizz's own viewer only for files it can display. Leave other links to the system. By kind:
//
//   · Markdown → the reader, rendered (a drawer; the split panel on /full).
//   · a picture or a video → the lightbox, which shows and plays exactly what `/local-image` serves.
//   · a PDF → the reader, in the browser's own PDF viewer; on a phone, the phone's own (a new tab). A
//     desktop browser that would download PDFs rather than show them has no viewer to lend, so there
//     a PDF goes to the desktop opener like any other binary file.
//   · an HTML page → a new tab of THIS browser, at every width, which the server serves the page to
//     in a sandbox (server/local-file.ts HTML_PAGE_CSP): the browser is the only thing that shows a
//     page as its author meant (maintainer 2026-11-02, of a worker's options page that a wide /full
//     window drew as source). It went to the desktop opener until 2026-11-30, which hands a page to
//     whichever browser the OS calls the default — Safari, for someone running Frizz in Chrome — and
//     never reached a phone at all, where it opened as source. Opened with a thread on screen, it opens in
//     Frizz's frame for that thread, where the reader comments on it (components/PageFeedbackPage.tsx).
//   · anything else → wherever the board sends code on this surface. On the desktop board that is the
//     desktop opener, as it always was. Where the surface is the reader's SOURCE view — the /full split
//     panel, a phone — the server's read decides first: text opens the reader, and a binary file falls
//     through to the desktop opener, or on a phone downloads, which is the phone's own "open".
//
// The decision lives HERE, in the one place every local-path activation passes through, rather than in
// each producer — markdown links, resolved inline-code paths, attachment chips, the Codex file rows,
// the tool-header path links and the /full rail all get the same routing from this single function.
// `image` is the lightbox's own way OUT, its "Open in default viewer": the file goes to the desktop's
// image viewer rather than back into the lightbox.
//
// Components that own their own click (PathLink, whose row swallows the event before it can reach the
// delegated listener below) call this directly; everything that only tags itself `data-local-path`
// arrives through the interceptor.
export function openLocalPath(path: string, image = false): void {
  if (image) {
    // ON A PHONE the desktop opener is the wrong machine (it launches on the computer Frizz runs on), so
    // the browser — the phone's own viewer — opens the picture through the route that already serves it.
    if (isMobileViewport()) window.open(localImageUrl(path), "_blank", "noopener")
    else void open(path, true)
    return
  }
  if (isLocalMarkdownFile(path)) return pushMarkdownDrawer(path)
  if (isLightboxPath(path)) return openLightbox([lightboxImageFor(path, null)], 0)
  if (isLocalPdfFile(path)) {
    // Synchronously, inside the tap: a phone's browser blocks a window opened after an await.
    if (isMobileViewport()) window.open(localFileUrl(path), "_blank", "noopener")
    else if (browserShowsPdf()) pushMarkdownDrawer(path)
    else void open(path, false)
    return
  }
  if (isLocalHtmlFile(path)) {
    // Synchronously, inside the click: a browser blocks a window opened after an await. No referrer,
    // like the Markdown link's `rel="noopener noreferrer"`: the page's script would read the thread's
    // URL off `document.referrer`.
    const thread = interactivePagesOn() ? topThreadSlug() ?? standaloneThreadSlug() : null
    if (thread && openPageInPlace(threadPageHref(thread, path))) return
    window.open(thread ? threadPageHref(thread, path) : localFileUrl(path), "_blank", "noopener,noreferrer")
    return
  }
  if (!store.splitFileViewer && !isMobileViewport()) {
    void open(path, false)
    return
  }
  void openAsSource(path)
}

// The query client the readers share, set at install, so this read IS the reader's: a text file opens
// onto a warm cache (and a rail row's hover prewarm makes the read itself free). A page that installs
// no client — a fixture — reads once without caching, and the reader reads again on mount.
let readCache: QueryClient | null = null

// How long a click waits for the read before it opens the reader anyway: under the placeholder's 250ms
// delay (components/Skeleton.tsx), so a fast read still decides where the file goes before anything is
// drawn, and a slow one opens the reader on its placeholder at once.
const SOURCE_OPEN_WAIT_MS = 200

async function openAsSource(path: string): Promise<void> {
  const read = localFileQuery(path)
  // Gone, or outside the gate: the reader says so in the gate's own words, as it always has.
  const binary = (readCache ? readCache.fetchQuery(read) : read.queryFn()).then((file) => file.binary, () => false)
  // A SLOW READ OPENS THE READER FIRST (2026-12-07). The click waited for the whole read to learn whether the
  // file is text, so on a slow connection it looked dead until the file arrived, and the reader's placeholder
  // never showed. Past the wait it opens now; a file that turns out not to be text lands there as the
  // reader's notice, and still goes where a binary file goes.
  const early = await Promise.race([binary, new Promise<null>((resolve) => setTimeout(() => resolve(null), SOURCE_OPEN_WAIT_MS))])
  if (early === null) {
    pushMarkdownDrawer(path)
    if (await binary) sendBinary(path)
    return
  }
  if (!early) return pushMarkdownDrawer(path)
  sendBinary(path)
}

/** A file Frizz cannot show: the phone downloads it, the desktop hands it to its default app. */
function sendBinary(path: string): void {
  if (isMobileViewport()) download(path)
  else void open(path, false)
}

// A same-origin `download` anchor rather than a navigation: an attachment that 404s must not take the
// page with it. It carries no `data-local-path`, so the interceptor above lets its click through.
function download(path: string): void {
  const anchor = document.createElement("a")
  anchor.href = localFileUrl(path)
  anchor.download = basename(path)
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}

async function open(path: string, image: boolean) {
  try {
    await settleLocalOpen(await fileRpc(path).openLocalFile({ path, ...(image ? { image: true } : {}) }))
  } catch (error) {
    showToast(`Could not open local file: ${(error as Error).message.slice(0, 100)}`)
  }
}

/**
 * What the page owes the reader after the server answered an open: the path on the clipboard when
 * the preference is Copy, and a word when the server showed a file it would not open. A file that runs
 * when opened is revealed instead (server `runsWhenOpened`), and a file manager window with no
 * explanation reads as the click having gone wrong.
 */
export async function settleLocalOpen(result: { action: "opened" | "copy"; path: string; revealed?: boolean }): Promise<void> {
  if (result.action === "copy") {
    await copyTextToClipboard(result.path)
    showToast("Copied local path")
  } else if (result.revealed) {
    showToast("Showing this file in its folder. Opening it would run it.")
  }
}

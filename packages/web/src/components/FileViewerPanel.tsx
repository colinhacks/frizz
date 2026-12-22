import { useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { closeFilePanel, addContextItem, store } from "../store.ts"
import { draftKey, draftStore, useProjectDir, useThreadSessionId } from "../lib/drafts.ts"
import { joinComposerValue, splitComposerValue } from "../lib/imagePaths.ts"
import { useHomeDir, useLiveLocalFile } from "../hooks.ts"
import { useInnerHtml } from "../lib/innerHtml.ts"
import { LOCAL_FILE_POLL_MS, localFileQuery } from "../lib/localFileQuery.ts"
import { highlightedSource } from "../lib/localFileHighlight.ts"
import { useLocalFileCodeLinks } from "../lib/localFileCode.ts"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { splitFrontmatter } from "../lib/frontmatter.ts"
import { browserShowsPdf, isLocalMarkdownFile, isLocalPdfFile, localFileDir } from "../lib/markdownTargets.ts"
import { basename, tildePath } from "../lib/paths.ts"
import { contextChipLabel, insertTokenIntoProse, locateInSource, uniqueToken } from "../lib/composerContext.ts"
import { matchesShortcut } from "../lib/shortcuts.ts"
import { BinaryFileNotice, Frontmatter, FOOTER_STYLE, OpenAction, PdfView } from "./MarkdownDrawer.tsx"
import { useMermaidIslands } from "./CodexRichOutput.tsx"
import { useLightboxIslands } from "./Lightbox.tsx"
import { FileCommentLayer, fileCommentAttrs } from "./TranscriptComments.tsx"
import { SheetHeader } from "./ui/SheetHeader.tsx"
import { DocumentSkeleton, PdfSkeleton, SOURCE_TYPE_CLASS, SourceSkeleton } from "./SheetSkeleton.tsx"

// The /full page's SPLIT file viewer: the same built-in markdown reader as MarkdownDrawer, framed as
// a PANEL BESIDE the thread instead of a sheet over it — on /full the transcript is the whole point,
// and covering it to read a file defeated the page. Two additions over the drawer reader:
//
//   · a Rendered ⇄ Source toggle (the source view shows the file verbatim, frontmatter included);
//   · ⌘I over a selection in EITHER view stages that selection as a context item on the thread's
//     composer — an `@file:line` chip inline in the prose at the caret (see lib/composerContext.ts).
//
// A rendered Markdown file takes comments as well, in both readers, through the button over a selection: a
// comment is a remark ON a passage, where a chip is a passage named in a sentence.
//
// Line numbers for a source-view selection are exact (character offsets against the raw text); for a
// rendered-view selection they are best-effort (whitespace-insensitive unique match), because the
// markdown pipeline re-wraps and re-writes what the DOM shows.

// The character offset of (node, offsetInNode) within `root`, by summing every text node before it.
// The source <pre> renders one string child, but browsers MAY split large text on parse — walking is
// what keeps the offset right either way.
function charOffsetIn(root: Element, node: Node, offset: number): number | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let total = 0
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if (current === node) return total + offset
    total += current.textContent?.length ?? 0
  }
  // An element-node boundary (triple-click selections end on one): count text fully before it.
  if (node instanceof Element && root.contains(node)) {
    const inner = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let sum = 0
    for (let current = inner.nextNode(); current; current = inner.nextNode()) {
      const pos = node.compareDocumentPosition(current)
      if (pos & Node.DOCUMENT_POSITION_PRECEDING || node.contains(current)) sum += current.textContent?.length ?? 0
    }
    return sum
  }
  return null
}

function lineOfOffset(raw: string, offset: number): number {
  let line = 1
  const end = Math.min(offset, raw.length)
  for (let i = 0; i < end; i++) if (raw.charCodeAt(i) === 10) line++
  return line
}

export function FileViewerPanel({ slug, path, active }: { slug: string; path: string; active: boolean }) {
  // Markdown reads through the reader gate (`.md` only) and renders; anything else reads through the
  // text gate — the same roots since 2026-09-03 — and is source, full stop, unless that gate calls it
  // binary: a PDF then shows in the browser's own viewer, and anything else says Frizz cannot show it
  // (a click never opens one here — lib/local-file-links.ts). The read itself lives in
  // lib/localFileQuery so the rail can PREWARM it on hover through the identical key.
  //
  // LIVE while open: the server watches the file and the socket invalidates this query on every save
  // (useLiveLocalFile), so the panel follows a worker's edits as they land. The poll is the fallback
  // for a socket that is not up; data stays on screen across a refetch, so neither path flickers.
  const markdown = isLocalMarkdownFile(path)
  // A PDF in a browser with no viewer to lend falls to the binary notice below, as the file it then is.
  const pdf = isLocalPdfFile(path) && browserShowsPdf()
  const live = useLiveLocalFile(path)
  const body = useQuery({ ...localFileQuery(path), refetchInterval: live ? false : LOCAL_FILE_POLL_MS })
  // Canonical path from the server (symlinks resolved) — the base for relative links, the label, and
  // the path stamped on context items, exactly as in MarkdownDrawer.
  const resolved = body.data?.path ?? path
  const raw = body.data?.markdown ?? ""
  const { front, body: source } = splitFrontmatter(markdown ? raw : "")
  const [view, setView] = useState<"rendered" | "source">(markdown ? "rendered" : "source")
  const baseDir = localFileDir(resolved)
  const html = useMarkdownHtml(source, { baseDir, asDocument: true })
  const inner = useInnerHtml(html)
  // Highlighted ONLY when the source view is actually showing, and memoised across mounts by
  // localFileQuery: a markdown file opens rendered, and hljs over its raw text was a blocking task
  // nothing displayed. A hover on the rail's file row has usually already paid for this.
  const sourceHtml = useInnerHtml(useMemo(() => (view === "source" ? highlightedSource(resolved, raw) : ""), [raw, resolved, view]))
  const renderedRef = useRef<HTMLDivElement>(null)
  const sourceRef = useRef<HTMLPreElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  useLocalFileCodeLinks(renderedRef, html)
  // A ```lightbox fence renders as the gallery it is in the transcript, against the document's directory.
  const galleries = useLightboxIslands(renderedRef, html, baseDir)
  // And a ```mermaid fence as the diagram it is there.
  const diagrams = useMermaidIslands(renderedRef, html)
  const title = basename(resolved)
  const homeDir = useHomeDir()

  // ⌘I / Ctrl-I: stage the current selection (when it lives inside this panel) as a context item —
  // splicing its `@file:line` token into the draft AT THE CARET — then FOCUS the composer
  // (maintainer 2026-08-31). A textarea keeps its own caret across blur, so the reference lands exactly where the
  // writer was typing (2026-09-02), and prose can interleave with references —
  // `… @guide.md:3 like so, and @guide.md:16 like this` — which is what lets the agent tie each
  // comment to its selection. A bare ⌘I with no selection just focuses the box. Window-level,
  // capture-phase: the selection owns no focusable element, so a local key handler would never see
  // the chord.
  const projectDir = useProjectDir()
  const sessionId = useThreadSessionId(slug)
  useEffect(() => {
    // Covered readers stay mounted, but only the visible one owns the selection shortcut.
    if (!active) return
    // The thread a file opens beside: the pane's, at any width, or a phone's full-screen page. Only the
    // full-screen page's was read until 2026-11-11, so in the pane the reference went in with no caret.
    const composerTextarea = () => document.querySelector<HTMLTextAreaElement>("[data-pane-thread] textarea, main[data-standalone-thread] textarea")
    // The caret the reference belongs at, in PROSE coordinates (the textarea's value IS the draft's
    // prose — attachments live on trailing lines the composer peels off). A never-touched textarea
    // reports 0/0; that means "no caret yet", and the reference belongs at the END of what was
    // already typed, not in front of it.
    function caretIn(ta: HTMLTextAreaElement | null, prose: string): number {
      if (!ta) return prose.length
      const untouched = document.activeElement !== ta && ta.selectionStart === 0 && ta.selectionEnd === 0 && ta.value.length > 0
      return untouched ? prose.length : Math.min(ta.selectionStart ?? prose.length, prose.length)
    }
    function onKey(e: KeyboardEvent) {
      if (!matchesShortcut(e, "comment")) return
      const root = rootRef.current
      const selection = window.getSelection()
      const range = selection && !selection.isCollapsed && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
      const inPanel = !!(root && range && root.contains(range.commonAncestorContainer))
      const text = inPanel ? selection!.toString() : ""
      if (!inPanel || !text.trim()) {
        // No stageable selection: the chord still lands the writer in the prompt box.
        e.preventDefault()
        e.stopPropagation()
        const ta = composerTextarea()
        if (!ta) return
        if (document.activeElement !== ta && ta.selectionStart === 0 && ta.selectionEnd === 0 && ta.value.length > 0) {
          ta.setSelectionRange(ta.value.length, ta.value.length)
        }
        ta.focus()
        return
      }
      e.preventDefault()
      e.stopPropagation()
      // Exact lines when the selection sits in the verbatim <pre>; best-effort otherwise.
      let lines: { startLine: number; endLine: number } | null = null
      const pre = sourceRef.current
      if (pre && pre.contains(range!.commonAncestorContainer)) {
        const start = charOffsetIn(pre, range!.startContainer, range!.startOffset)
        const end = charOffsetIn(pre, range!.endContainer, range!.endOffset)
        if (start !== null && end !== null) {
          lines = { startLine: lineOfOffset(raw, Math.min(start, end)), endLine: lineOfOffset(raw, Math.max(0, Math.max(start, end) - 1)) }
        }
      } else {
        lines = locateInSource(raw, text)
      }
      const ta = composerTextarea()
      const key = draftKey.followUp(projectDir, slug, sessionId)
      const { prose, attachments } = splitComposerValue(draftStore.get(key))
      // The token is the chip's own label behind an `@` — what the human reads in the box is the
      // reference itself, not a number pointing at one.
      const token = uniqueToken(contextChipLabel({ path: resolved, ...(lines ?? {}) }), store.composerContext[slug] ?? [], prose)
      const spliced = insertTokenIntoProse(prose, caretIn(ta, prose), token)
      draftStore.set(key, joinComposerValue(spliced.prose, attachments.map((attachment) => attachment.path)))
      addContextItem(slug, { token, path: resolved, text, ...(lines ?? {}) })
      // Collapsing the selection is the acknowledgment — the reference appearing in the composer is
      // the payload, and a still-highlighted range invites a second ⌘I that would stage a duplicate.
      selection!.removeAllRanges()
      // The caret goes just past the new reference — but only after React commits the new draft into
      // the controlled textarea; setting it against the old value would clamp or drift.
      requestAnimationFrame(() => {
        const el = composerTextarea()
        if (!el) return
        el.setSelectionRange(spliced.caret, spliced.caret)
        el.focus()
      })
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [active, slug, resolved, raw, projectDir, sessionId])

  return (
    <div ref={rootRef} data-file-viewer-panel className="flex h-full min-h-0 flex-col">
      <SheetHeader
        title={title}
        // Written from `~`, as the rail beneath writes the row that opened it. Display only: links and
        // context items keep the canonical `resolved`.
        subtitle={tildePath(resolved, homeDir)}
        subtitlePath
        onClose={closeFilePanel}
        actions={
          // The active segment's fill must contrast the HEADER it sits on (bg-panel) — an earlier
          // bg-panel fill was invisible there and the state read only from text brightness. A
          // non-markdown file has no rendered form, so it gets no toggle.
          // No frame around the pair: the reader draws no borders, only fills (OpenAction), and the lit
          // segment's fill is what says which view is on. `-mr-0.5` puts "Source" 22px of ink from the
          // panel's right edge, mirroring the X's 21.75 at the left (measured 2026-10-29); it read 24.
          !markdown ? null : <div className="-mr-0.5 flex shrink-0 items-center gap-0.5 text-[11px] font-medium" role="group" aria-label="File view">
            {(["rendered", "source"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setView(mode)}
                aria-pressed={view === mode}
                className={`rounded px-2 py-0.5 transition-colors ${view === mode ? "bg-hover-strong text-fg" : "text-muted hover:text-fg"}`}
              >
                {mode === "rendered" ? "Rendered" : "Source"}
              </button>
            ))}
          </div>
        }
      />
      {/* A PDF's frame fills the body edge to edge; its viewer scrolls and pads itself. Keyed by the view:
          a line of the source sits nowhere near the same offset rendered, so the other view opens at its
          top rather than at an unrelated place. */}
      <div key={view} ref={setScroller} className={`flex-1 min-h-0 ${pdf && body.data ? "flex flex-col" : "overflow-y-auto px-5 py-4"}`}>
        {pdf && body.data ? (
          <PdfView path={resolved} revision={body.data.modifiedAt} title={title} />
        ) : body.isLoading ? (
          // A PDF's viewer mounts only once this read lands, so its page stands in until then.
          pdf ? <PdfSkeleton label="Loading file" /> : view === "source" ? <SourceSkeleton label="Loading file" /> : <DocumentSkeleton label="Loading file" />
        ) : body.error ? (
          <div className="text-[13px] text-danger-90">Couldn’t read this file: {(body.error as Error).message}</div>
        ) : body.data?.binary ? (
          <BinaryFileNotice />
        ) : view === "source" ? (
          raw ? (
            // Highlighted through the same hljs pipeline as every transcript code body (lib/codeBody);
            // the grammar comes from the filename. The invariant codeBody.test pins — highlighted
            // markup carries the SAME TEXT — is what keeps the ⌘I char-offset walk exact over the
            // added spans. `hljs` on the element is what the palette hangs off (styles.css).
            <pre
              ref={sourceRef}
              className={`hljs whitespace-pre-wrap break-words bg-transparent ${SOURCE_TYPE_CLASS} text-fg/90`}
              style={{ tabSize: 2 }}
              dangerouslySetInnerHTML={sourceHtml}
            />
          ) : (
            <div className="text-[13px] text-muted">This file is empty.</div>
          )
        ) : html ? (
          <>
            {front && <Frontmatter source={front} />}
            <div ref={renderedRef} {...fileCommentAttrs(resolved)} className="md-body" dangerouslySetInnerHTML={inner} />
            {active && <FileCommentLayer slug={slug} path={resolved} root={scroller} chord={false} />}
            {galleries}
            {diagrams}
          </>
        ) : (
          <div className="text-[13px] text-muted">This file is empty.</div>
        )}
        {!body.isLoading && !body.error && body.data?.truncated && (
          <p className="mt-4 border-t border-border/60 pt-3 text-[12px] text-muted">
            This file is too long to render in full — everything above the cut is shown. Open it to read the rest.
          </p>
        )}
      </div>
      <div
        className="shrink-0 flex items-center justify-between gap-3 border-t border-border/60 bg-panel px-5 pt-3"
        style={FOOTER_STYLE}
      >
        {/* A PDF's text lives in the viewer's own frame, out of this page's selection, so ⌘I cannot stage it. */}
        {pdf || body.data?.binary ? <span /> : <span className="min-w-0 truncate text-[11px] text-muted-70">Select text and press ⌘I to add it to the chat</span>}
        <OpenAction path={resolved} />
      </div>
    </div>
  )
}

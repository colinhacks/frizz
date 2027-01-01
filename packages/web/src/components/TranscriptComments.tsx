import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react"
import { smoothScrollIntoView } from "../lib/smoothScroll.ts"
import { createPortal } from "react-dom"
import { ChevronDown, ChevronRight, ChevronUp, MessageSquare, MessageSquarePlus, Trash2 } from "lucide-react"
import type { TranscriptEdit } from "@frizz/shared"
import { Popover, PopoverAnchor, PopoverContent, POPOVER_COLLISION_PADDING } from "./ui/Popover.tsx"
import { boxKey, shouldSubmitStagedEnter } from "../lib/composerKeyboard.ts"
import { matchesShortcut } from "../lib/shortcuts.ts"
import { useTouchPrimary } from "../lib/touch.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { usePresence } from "../lib/presence.ts"
import { PresenceFrame } from "./ui/PresenceFrame.tsx"
import { ThreadSlugContext, TranscriptOverlayContext } from "../lib/threadContexts.ts"
import { noteTyping } from "../lib/typing.ts"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { MobileBottomSheet, SHEET_BUTTON, SHEET_BUTTON_QUIET, SHEET_BUTTON_SOLID, SheetKeyboardFooter } from "./MobileBottomSheet.tsx"
import { draftKey, draftStore, useDraft, useProjectDir } from "../lib/drafts.ts"
import {
  COMMENT_UI_ATTR,
  COMMENTABLE_ATTR,
  DIFF_COPY_ATTR,
  DIFF_EDIT_ATTR,
  DIFF_ROW_ATTR,
  diffEditKey,
  diffGroupIn,
  diffLocationLabel,
  diffRowsRange,
  diffSelection,
  findPassage,
  diagramCopyOf,
  diagramLocationLabel,
  inTranscriptOrder,
  isDiagramLocation,
  isEditOf,
  messageEditKeys,
  messageEdits,
  messageProseText,
  normalizePassage,
  offsetsToRange,
  pageSourceId,
  parseStoredComments,
  rangeToDiffRows,
  rangeToOffsets,
  readDiffRows,
  resolveComment,
  sentCommentEdit,
  sentEditPath,
  serializeStoredComments,
  trimOffsets,
  type DiffCommentLine,
  type SentComment,
  type SentEdit,
  type TranscriptComment,
  buildMessageWithComments,
} from "../lib/transcriptComments.ts"
import { askAside } from "../lib/aside.ts"
import type { LocalPathBase } from "../lib/localPathBase.ts"
import { openPageInPlace, threadPageHref, useInteractivePages } from "../lib/pageRoute.ts"
import { isPlainLeftClick } from "../lib/standaloneThreadRoute.ts"
import { contextDisplayPath } from "../lib/composerContext.ts"
import { openLocalPath } from "../lib/local-file-links.ts"
import { isLocalHtmlFile } from "../lib/markdownTargets.ts"
import { basename, isRooted, joinLike } from "../lib/paths.ts"
import { useLocalPathBase } from "../lib/useMarkdown.ts"
import { offersFork } from "../lib/forkDividers.ts"
import { useThreadSnapshot, type ChatMessage } from "../hooks.ts"
import { coalesceToolActivityMessages } from "../lib/toolActivity.ts"
import type { HidesAwaiting } from "../lib/fenceBlocks.ts"
import { fitTextareaHeight } from "../lib/textareaHeight.ts"
import { NO_AUTOFILL } from "../lib/autofill.ts"

// INLINE COMMENTS, DRAWN. lib/transcriptComments.ts says what a comment is and what a send carries; this
// draws them on a thread's surface: the Comment button over a selection in an agent message, the highlight
// each pending comment leaves on its passage, the card that writes a comment and shows and edits one left
// (a note in the margin where there is room), the count on the line above the prompt box, and the quotes
// in a sent bubble.
//
// ONE CONTROLLER PER SURFACE (useTranscriptCommentsController, called by useThreadSurface), so the pane,
// the drawer and the full-screen page each get it from the shell (ThreadSurface.tsx). The comments
// themselves live in the draft store, so every surface showing a thread shows the same ones.
//
// THE LINES OF AN EDIT take comments through the same controller and the same layer: the Edit card
// (DiffBlock) draws a line number as a button that opens the card on its row, tints its commented rows
// itself (a Highlight would paint only the code's text, not the row), and opens itself, and the fold of
// tool rows it is in, while it holds a pending comment. Everything else (the card, its place in the
// margin or under the lines, hover, ⌘I, the Comment button over a selection of code, the count, the
// arrows, the send) is the passage's own path, with a Range over the rows standing in for the passage's.

/** A comment being written, before it is added: a passage, or an edit's rows. */
export type Draft = Omit<TranscriptComment, "id" | "text">

export interface TranscriptComments {
  /** Set in a reader: a new comment there is on the reader's file rather than on a message (FileCommentLayer). */
  onFile?(comment: Omit<TranscriptComment, "id">): Omit<TranscriptComment, "id">
  /** The thread the comments are on. */
  slug: string
  /** The pending comments, in transcript order. */
  comments: readonly TranscriptComment[]
  /** The comment being written, whose card is open. */
  draft: Draft | null
  /** Open the card that writes a comment on a passage or on an edit's rows, in place of any other. */
  startDraft(from: Draft): void
  /** Close the card being written, keeping nothing; given the draft a card was opened for, only that one, so
   *  a sheet that finishes closing after another card has opened leaves the new one be. */
  cancelDraft(which?: Draft): void
  /** Whether the open card's words have changed: a stray click keeps such a card, and a shift-click on a
   *  line number extends only an untouched one. */
  dirty: { current: boolean }
  add(comment: Omit<TranscriptComment, "id">): void
  update(id: string, text: string): void
  remove(id: string): void
  clear(): void
  /** Hand every pending comment to a send, in transcript order, and stop holding them. */
  take(): TranscriptComment[]
  /** A send that failed gives its comments back. */
  restore(comments: readonly TranscriptComment[]): void
  /** The comment whose words are showing, and whether a click pinned it open (hover did not). */
  focus: Focus
  setFocus(next: Focus): void
  /** Show the next or previous pending comment: scroll to its passage and pin its words open. */
  nav(dir: 1 | -1): void
  /** Show one pending comment: scroll to its passage and pin its words open. */
  show(id: string): void
  /** A passage is selected that a comment can be taken on. The phone's bar offers the button for it. */
  selectionReady: boolean
  /** Start a comment on the selected passage. */
  /** How to start a comment on the passage selected NOW: held by a press, so the comment is still taken on
   *  that passage when a tap clears the selection on its way up. */
  holdSelection(): (() => void) | null
  /** The layer says what is selected, and how to start a comment on it. */
  bindSelection(start: (() => void) | null): void
  /** A bar offering the Comment button is on screen (PhoneCommentsLine), so the layer draws none over the
   *  selection. */
  selectionBar: boolean
  mountSelectionBar(): () => void
  /** Scroll to a passage a SENT comment quoted, and light it for a moment. */
  revealQuote(quote: string): void
  /** The same for the rows of an edit a sent comment quoted: its location and its rows, and the message
   *  that sent them (`sentIn`), since the edit they were written on is the newest before it to hold them. */
  revealLines(at: SentLines & { sentIn?: string }): void
  /** The latest scroll request the layer has to act on. */
  reveal: Reveal | null
}

export interface Focus { id: string | null; pinned: boolean }
type SentLines = { quote: string; lines: readonly Pick<DiffCommentLine, "sign" | "text">[] }
/** A request to show a sent comment's rows names the one edit to look in (`sentCommentEdit`), or none. */
type Reveal = { seq: number } & ({ id: string } | { quote: string } | { lines: SentLines; edit: SentEdit | null })

const NO_FOCUS: Focus = { id: null, pinned: false }
const TranscriptCommentsContext = createContext<TranscriptComments | null>(null)
export const TranscriptCommentsProvider = TranscriptCommentsContext.Provider

/** The surface's comments, or null outside a thread's surface (a fixture, a mockup). */
export function useTranscriptComments(): TranscriptComments | null {
  return useContext(TranscriptCommentsContext)
}

let idSeq = 0
export const newCommentId = () => `c${Date.now().toString(36)}${(idSeq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** Keep the previous list while it holds the same comments in the same order, so a transcript delta
 *  that moves nothing re-renders nothing that reads the list. */
function useStableList(next: TranscriptComment[]): TranscriptComment[] {
  const previous = useRef(next)
  const same = previous.current.length === next.length && previous.current.every((c, i) => c === next[i])
  if (!same) previous.current = next
  return previous.current
}

export function useTranscriptCommentsController(slug: string, messages: readonly ChatMessage[], hidesAwaiting: HidesAwaiting): TranscriptComments {
  const projectDir = useProjectDir()
  const key = draftKey.comments(projectDir, slug)
  const [raw] = useDraft(key)
  const stored = useMemo(() => parseStoredComments(raw), [raw])
  const comments = useStableList(useMemo(() => inTranscriptOrder(stored, messages), [stored, messages]))
  const transcript = useRef({ messages, hidesAwaiting })
  transcript.current = { messages, hidesAwaiting }
  const [focus, setFocus] = useState<Focus>(NO_FOCUS)
  const [reveal, setReveal] = useState<Reveal | null>(null)
  const startRef = useRef<(() => void) | null>(null)
  const [selectionReady, setSelectionReady] = useState(false)
  const [bars, setBars] = useState(0)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [dirty] = useState(() => ({ current: false }))
  // Every write reads the store first: another tab, or another surface of this thread, may have written
  // since this render.
  const write = useCallback((change: (list: TranscriptComment[]) => TranscriptComment[]) => {
    draftStore.set(key, serializeStoredComments(change(parseStoredComments(draftStore.get(key)))))
  }, [key])
  const commentsRef = useRef(comments)
  commentsRef.current = comments
  const focusRef = useRef(focus)
  focusRef.current = focus
  return useMemo<TranscriptComments>(() => ({
    slug,
    comments,
    draft,
    startDraft: (from) => {
      setDraft(from)
      setFocus(NO_FOCUS)
      window.getSelection()?.removeAllRanges()
    },
    cancelDraft: (which) => setDraft((was) => (which && was !== which ? was : null)),
    dirty,
    add: (comment) => write((list) => [...list, { ...comment, id: newCommentId() }]),
    update: (id, text) => write((list) => list.map((c) => (c.id === id ? { ...c, text } : c))),
    remove: (id) => {
      write((list) => list.filter((c) => c.id !== id))
      setFocus((f) => (f.id === id ? NO_FOCUS : f))
    },
    clear: () => {
      draftStore.clear(key)
      setFocus(NO_FOCUS)
    },
    take: () => {
      const taken = inTranscriptOrder(parseStoredComments(draftStore.get(key)), transcript.current.messages)
      draftStore.clear(key)
      setFocus(NO_FOCUS)
      return taken
    },
    restore: (back) => write((list) => [...back.filter((c) => !list.some((kept) => kept.id === c.id)), ...list]),
    focus,
    setFocus,
    // The transcript's own. A comment on an HTML page is reached at the page (PageCommentLinks).
    nav: (dir) => {
      const list = commentsRef.current.filter((c) => !c.page)
      if (!list.length) return
      const at = list.findIndex((c) => c.id === focusRef.current.id)
      const next = list[at < 0 ? (dir > 0 ? 0 : list.length - 1) : (at + dir + list.length) % list.length]
      setFocus({ id: next.id, pinned: true })
      setReveal((r) => ({ seq: (r?.seq ?? 0) + 1, id: next.id }))
    },
    show: (id) => {
      setFocus({ id, pinned: true })
      setReveal((r) => ({ seq: (r?.seq ?? 0) + 1, id }))
    },
    revealQuote: (quote) => setReveal((r) => ({ seq: (r?.seq ?? 0) + 1, quote })),
    revealLines: ({ sentIn, ...lines }) => {
      // Looked for in the list the cards are DRAWN from, where a run's tool-only messages are merged under
      // its first (lib/toolActivity coalesceToolActivityMessages), so the edit found names the message and
      // key its card carries (DiffCommentScope). Read off the raw messages it named the message the edit
      // arrived in, which no card is drawn for once a run has more than one: a sent comment on any edit
      // after a run's first message lit nothing (2026-12-08).
      const { messages, hidesAwaiting } = transcript.current
      const edit = sentCommentEdit(coalesceToolActivityMessages(messages, hidesAwaiting).map((entry) => entry.message), sentIn, lines)
      setReveal((r) => ({ seq: (r?.seq ?? 0) + 1, lines, edit }))
    },
    reveal,
    selectionReady,
    holdSelection: () => startRef.current,
    bindSelection: (start) => {
      startRef.current = start
      setSelectionReady(start !== null)
    },
    selectionBar: bars > 0,
    mountSelectionBar: () => {
      setBars((n) => n + 1)
      return () => setBars((n) => n - 1)
    },
  }), [slug, comments, draft, dirty, focus, reveal, write, key, selectionReady, bars])
}

// ── a Markdown file in a reader ──
// A report the agent wrote takes the same comments its messages do, in the drawer and in the panel beside the
// thread: the file's body is one more commentable passage, and the comments join the thread's own list, marked
// with the file (`page`, lib/transcriptComments.ts), so its count, its send and its bubble carry them.

const NO_MESSAGES: readonly ChatMessage[] = []
const NOTHING_HIDDEN: HidesAwaiting = () => [false, false]

/** Marks a reader's rendered body as what a comment on `path` is anchored in. */
export const fileCommentAttrs = (path: string) => ({ [COMMENTABLE_ATTR]: "", "data-frizz-msg": pageSourceId(path) })

/** The comments on one Markdown file, drawn over a reader's body. `root` is the reader's scroller. */
export function FileCommentLayer(props: { slug: string; path: string; root: HTMLElement | null; chord?: boolean }): ReactElement | null {
  return useInteractivePages() ? <OpenFileComments {...props} /> : null
}

function OpenFileComments({ slug, path, root, chord }: { slug: string; path: string; root: HTMLElement | null; chord?: boolean }): ReactElement {
  const projectDir = useProjectDir()
  const thread = useTranscriptCommentsController(slug, NO_MESSAGES, NOTHING_HIDDEN)
  const comments = useStableList(thread.comments.filter((c) => c.page?.path === path))
  const controller = useMemo<TranscriptComments>(() => {
    const onFile: TranscriptComments["onFile"] = (comment) => {
      const body = root && messageIn(root, comment.sourceId)
      const range = body ? offsetsToRange(body, comment.start, comment.end) : null
      const heading = body && range ? headingBefore(body, range) : undefined
      return { ...comment, page: { path, file: contextDisplayPath(path, projectDir), kind: "text", selector: "", ...(heading ? { heading } : {}) } }
    }
    return { ...thread, comments, onFile, add: (comment) => thread.add(onFile(comment)) }
  }, [thread, comments, path, projectDir, root])
  return <CommentLayer root={root} controller={controller} chord={chord} />
}

/** The heading a passage reads under, or none for a passage that is one. */
function headingBefore(body: Element, range: Range): string | undefined {
  if (elementOf(range.startContainer)?.closest("h1, h2, h3, h4, h5, h6")) return undefined
  const before = [...body.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter((heading) => range.comparePoint(heading, 0) < 0)
  return before.at(-1)?.textContent?.trim() || undefined
}

// ── painting: the CSS Custom Highlight API ──────────────────────────────────────────────────────────────
// One registry for the document (CSS.highlights is per-document), fed by every surface's layer, so a
// thread open in the pane and a drawer at once paints both.

const HIGHLIGHTS = typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined"
type Paint = { soft: Range[]; active: Range[] }
const paints = new Map<symbol, Paint>()
function repaint(): void {
  if (!HIGHLIGHTS) return
  const all = [...paints.values()]
  const soft = new Highlight(...all.flatMap((p) => p.soft))
  const active = new Highlight(...all.flatMap((p) => p.active))
  active.priority = 1
  CSS.highlights.set("frizz-comment", soft)
  CSS.highlights.set("frizz-comment-active", active)
}

function elementOf(node: Node | null): Element | null {
  return node ? (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement) : null
}

function messageIn(root: HTMLElement, sourceId: string): Element | null {
  return root.querySelector(`[${COMMENTABLE_ATTR}][data-frizz-msg="${CSS.escape(sourceId)}"]`)
}

const resolveIn = (message: Element | null, comment: TranscriptComment) => (message ? resolveComment(message, comment) : null)

/** Marks an Edit card's line-number button (DiffBlock). */
export const DIFF_GUTTER_ATTR = "data-diff-gutter"

/** The Range over a comment's rows, while an Edit card draws them: in the copy asked for (`inCopy`, see
 *  the layer's DIFF_COPY_ATTR) where both draw them. */
function resolveRows(root: HTMLElement, at: Pick<TranscriptComment, "sourceId" | "start" | "end" | "diff">, inCopy: boolean): Range | null {
  const group = at.diff ? diffGroupIn(root, at.sourceId, at.diff.editKey, inCopy) : null
  return group ? diffRowsRange(group, at.start, at.end) : null
}

/**
 * Where a sent comment's rows are drawn now: in the group of the edit they were written on
 * (`sentCommentEdit`), and only while it is one of the file the location names. Where the rows stand in it
 * twice (two `}`), the run the location's line numbers name; without numbers to tell them apart, the first.
 */
function findSentRows(root: HTMLElement, edit: SentEdit, sent: SentLines, inCopy: boolean): HTMLElement[] | null {
  const group = diffGroupIn(root, edit.sourceId, edit.editKey, inCopy)
  const path = sentEditPath(sent.quote)
  if (!group || !path || !isEditOf(group.getAttribute("data-diff-file") ?? "", path)) return null
  const rows = [...group.querySelectorAll<HTMLElement>(`[${DIFF_ROW_ATTR}]`)]
  const read = readDiffRows(group, 0, rows.length)
  const n = sent.lines.length
  let first = -1
  for (let i = 0; i + n <= read.length; i++) {
    if (!sent.lines.every((line, k) => read[i + k].sign === line.sign && read[i + k].text === line.text)) continue
    if (diffLocationLabel(path, read.slice(i, i + n)) === sent.quote) return rows.slice(i, i + n)
    if (first < 0) first = i
  }
  return first < 0 ? null : rows.slice(first, first + n)
}

/** A passage, or an edit's rows, a new comment is being written on. */
type Selected = Draft

/**
 * The selection, when it is a passage this surface can take a comment on: inside one agent message's
 * prose, in this surface. A selection that runs on into another message's prose is not one passage.
 * Code selected inside one edit of an Edit card is that edit's rows, from the first it takes a character
 * of to the last.
 */
function readSelection(root: HTMLElement, projectDir: string | null | undefined): Selected | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (elementOf(range.startContainer)?.closest(`[${COMMENT_UI_ATTR}]`)) return null
  // One edit's rows, in its message or in a turn's list outside it: the group names its message itself. A
  // selection that runs out of the edit takes the passage path below, as it always has.
  const group = elementOf(range.startContainer)?.closest(`[${DIFF_EDIT_ATTR}]`)
  if (group && root.contains(group) && group.contains(range.endContainer)) {
    const rows = rangeToDiffRows(group, range)
    return rows ? diffSelection(group, rows[0], rows[1], projectDir) : null
  }
  const message = elementOf(range.startContainer)?.closest(`[${COMMENTABLE_ATTR}]`)
  if (!message || !root.contains(message)) return null
  const sourceId = message.getAttribute("data-frizz-msg")
  if (!sourceId) return null
  const endMessage = elementOf(range.endContainer)?.closest(`[${COMMENTABLE_ATTR}]`)
  if (endMessage && endMessage !== message && rangeToOffsets(endMessage, range)) return null
  const offsets = rangeToOffsets(message, range)
  if (!offsets) return null
  const text = messageProseText(message)
  const [start, end] = trimOffsets(text, offsets)
  if (end <= start) return null
  return { sourceId, start, end, quote: normalizePassage(text.slice(start, end)) }
}

/** A virtual anchor over a Range the layer keeps current, for a Radix popover. */
function useRangeAnchor(read: () => Range | null) {
  const readRef = useRef(read)
  readRef.current = read
  const [anchor] = useState(() => ({
    current: {
      getBoundingClientRect: () => readRef.current()?.getBoundingClientRect() ?? new DOMRect(),
      get contextElement() {
        return elementOf(readRef.current()?.startContainer ?? null) ?? undefined
      },
    },
  }))
  return anchor
}

const HOVER_CLOSE_MS = 180
const FLASH_MS = 1600

// THE CARD IS A NOTE IN THE MARGIN where the window has room for one: beside the passage, right of the
// thread's column, over the artifacts rail when that is showing (maintainer 2026-11-18). The pane's 720 column leaves the rail's 340 at 1440, room for the card; at 1280, and in the
// drawer, the column runs to the window's edge, and the card opens under the passage instead.
const CARD_WIDTH = 300
const MARGIN_GAP = 16
const BELOW_GAP = 6
// The card's first line of words sits this far below its top edge (its 1px border, 10px padding and half
// its 19px line), so in the margin that line is centred on the passage's first line.
const CARD_FIRST_LINE_CENTRE = 20.5

type Placement = "margin" | "below"
function placementIn(root: HTMLElement, coarse: boolean): Placement {
  if (coarse) return "below"
  const room = window.innerWidth - POPOVER_COLLISION_PADDING - (root.getBoundingClientRect().right + MARGIN_GAP)
  return room >= CARD_WIDTH ? "margin" : "below"
}

/**
 * The card's anchor in the margin: the passage's first line, run out to the column's edge, so the card
 * stands right of the column on the passage's line. Its edge stays a pixel inside the column, and its
 * height is the line's: Radix hides a card whose anchor is clipped away, and a rect on the scroller's own
 * edge, or above the line, read as clipped while the passage was in view.
 */
function marginRect(range: Range, root: HTMLElement): DOMRect {
  const line = range.getClientRects()[0] ?? range.getBoundingClientRect()
  const top = line.top + line.height / 2 - CARD_FIRST_LINE_CENTRE
  const right = root.getBoundingClientRect().right - 1
  return new DOMRect(line.left, top, Math.max(1, right - line.left), line.bottom - top)
}

/** The card's virtual anchor: its passage, or the passage's line out to the column's edge in the margin.
 *  The layer sets `placement` on each render; Radix reads the rect every frame. */
function useCardAnchor(root: HTMLElement | null, read: () => Range | null) {
  const live = useRef({ root, read })
  live.current = { root, read }
  const [anchor] = useState(() => {
    const self = {
      placement: "below" as Placement,
      current: {
        getBoundingClientRect: (): DOMRect => {
          const range = live.current.read()
          if (!range) return new DOMRect()
          return self.placement === "margin" && live.current.root ? marginRect(range, live.current.root) : range.getBoundingClientRect()
        },
        get contextElement() {
          return elementOf(live.current.read()?.startContainer ?? null) ?? undefined
        },
      },
    }
    return self
  })
  return anchor
}

/** Points on the way from a passage to its card, so the pointer can cross the prose between them. */
function convexHull(points: [number, number][]): [number, number][] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const half = (list: [number, number][]) => {
    const out: [number, number][] = []
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop()
      out.push(p)
    }
    out.pop()
    return out
  }
  return [...half(sorted), ...half([...sorted].reverse())]
}
function onTheWay(x: number, y: number, rects: DOMRect[]): boolean {
  const corners = rects.flatMap((r): [number, number][] => [[r.left - 2, r.top - 2], [r.right + 2, r.top - 2], [r.right + 2, r.bottom + 2], [r.left - 2, r.bottom + 2]])
  const hull = convexHull(corners)
  if (hull.length < 3) return false
  for (let i = 0; i < hull.length; i++) {
    const [ax, ay] = hull[i]
    const [bx, by] = hull[(i + 1) % hull.length]
    if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < 0) return false
  }
  return true
}

/**
 * THE LAYER, one per surface, mounted by ThreadSurface inside its root. It owns no comment: it reads the
 * surface's controller, paints, and draws the Comment button and the card.
 */
export function TranscriptCommentLayer({ root }: { root: HTMLElement | null }): ReactElement | null {
  return <CommentLayer root={root} controller={useTranscriptComments()} />
}

/** The layer over one root: a thread's transcript, or a reader's file (FileCommentLayer). */
function CommentLayer({ root, controller, chord = true }: {
  root: HTMLElement | null
  controller: TranscriptComments | null
  /** False where ⌘I over a selection already means something else (the file viewer's reference chips). */
  chord?: boolean
}): ReactElement | null {
  const layerThread = useThreadSnapshot(controller?.slug)
  const asideable = layerThread ? offersFork(layerThread) : false
  const coarse = useTouchPrimary()
  const projectDir = useProjectDir()
  const [paintKey] = useState(() => Symbol("transcript-comments"))
  const [selected, setSelected] = useState<Selected | null>(null)
  const [selecting, setSelecting] = useState(false)
  // The card being written is the controller's, so an Edit card can open one from a line number.
  const draft = controller?.draft ?? null
  const [flash, setFlash] = useState<Range | null>(null)
  const ranges = useRef(new Map<string, Range>())
  const draftRange = useRef<Range | null>(null)
  const selectedRange = useRef<Range | null>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const noController = useRef(false)
  const dirty = controller?.dirty ?? noController
  const comments = controller?.comments
  const focus = controller?.focus ?? NO_FOCUS
  const live = Boolean(root && controller && (comments!.length > 0 || draft || flash))
  // WHICH COPY OF AN EDIT A COMMENT'S CARD STANDS AT (2026-12-08). A turn's list of changed files draws its
  // edits again outside their messages (ChatView TurnChangesRow, marked DIFF_COPY_ATTR), and where both
  // copies are open (the stretch's fold opened, the run's digest and the card too, or a pending comment
  // opening both) one comment has two sets of rows. The layer still draws ONE card per comment, and the rows
  // tint in both. It stands at the copy the reader last pressed or focused rows in, so a line number clicked
  // in the list opens its card there rather than at a card off screen above; until they have, at the card in
  // its message, as before the list existed.
  const [inCopy, setInCopy] = useState(false)
  const inCopyRef = useRef(inCopy)
  inCopyRef.current = inCopy
  useEffect(() => {
    if (!root) return
    const note = (event: Event) => {
      const group = (event.target as Element | null)?.closest?.(`[${DIFF_EDIT_ATTR}]`)
      if (group && root.contains(group)) setInCopy(group.closest(`[${DIFF_COPY_ATTR}]`) !== null)
    }
    root.addEventListener("pointerdown", note, true)
    root.addEventListener("focusin", note, true)
    return () => {
      root.removeEventListener("pointerdown", note, true)
      root.removeEventListener("focusin", note, true)
    }
  }, [root])

  const paint = useCallback(() => {
    if (!root || !controller) return
    const next = new Map<string, Range>()
    const soft: Range[] = []
    const active: Range[] = []
    for (const comment of controller.comments) {
      // A diagram shows its own (TranscriptDiagram): it has no passage to paint.
      if (comment.diagram) continue
      const range = comment.diff ? resolveRows(root, comment, inCopy) : resolveIn(messageIn(root, comment.sourceId), comment)
      if (!range) continue
      next.set(comment.id, range)
      // An edit's rows tint themselves (DiffBlock): their Range is for pointing, placing and scrolling.
      if (comment.diff) continue
      ;(comment.id === focus.id ? active : soft).push(range)
    }
    ranges.current = next
    draftRange.current = null
    if (draft) {
      const message = draft.diff ? null : messageIn(root, draft.sourceId)
      const range = draft.diff ? resolveRows(root, draft, inCopy) : message && offsetsToRange(message, draft.start, draft.end)
      if (range) {
        draftRange.current = range
        if (!draft.diff) active.push(range)
      }
    }
    if (flash) active.push(flash)
    paints.set(paintKey, { soft, active })
    repaint()
  }, [root, controller, focus.id, draft, flash, paintKey, inCopy])

  useLayoutEffect(paint, [paint])
  useEffect(() => () => {
    paints.delete(paintKey)
    repaint()
  }, [paintKey])

  // THE PROSE CHANGES UNDER A COMMENT — a streamed message grows, a page of history loads, a message
  // re-renders its HTML — and a Range over replaced text nodes paints nothing. Re-resolve on the next
  // frame after any change in the surface, while there is anything to paint.
  useEffect(() => {
    if (!live || !root) return
    let frame = 0
    const observer = new MutationObserver(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        paint()
      })
    })
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [live, root, paint])

  // THE COMMENT BUTTON follows the selection, once the drag that is making it is over.
  //
  // A FINGER MAKES NO SUCH DRAG, so its press never hides the button. The browser's own long press and
  // handles make a touch selection, and an iPhone's handle sends a `pointerdown` with neither `pointerup`
  // nor `pointercancel` after it, so a button hidden on the press stayed hidden. Hiding it also cost the
  // TAP: Safari drops a tap whose press changed the page, so while a passage was selected, the button going
  // and coming back left every tap dead, with nothing clicked and the selection still there. Left alone,
  // what a tap clears and what a scroll keeps are the browser's own (iOS 27 Safari, 2026-11-30).
  useEffect(() => {
    if (!root || !controller) return
    const read = () => {
      const next = readSelection(root, projectDir)
      selectedRange.current = next ? window.getSelection()!.getRangeAt(0).cloneRange() : null
      setSelected((was) => (was && next && was.sourceId === next.sourceId && was.start === next.start && was.end === next.end && was.diff?.editKey === next.diff?.editKey ? was : next))
    }
    const down = (event: PointerEvent) => {
      if (event.pointerType !== "touch" && event.button === 0 && root.contains(event.target as Node)) setSelecting(true)
    }
    const up = () => {
      setSelecting(false)
      read()
    }
    document.addEventListener("selectionchange", read)
    document.addEventListener("pointerdown", down, true)
    document.addEventListener("pointerup", up, true)
    document.addEventListener("pointercancel", up, true)
    return () => {
      document.removeEventListener("selectionchange", read)
      document.removeEventListener("pointerdown", down, true)
      document.removeEventListener("pointerup", up, true)
      document.removeEventListener("pointercancel", up, true)
    }
  }, [root, controller, projectDir])

  const startDraft = useCallback((from: Selected) => {
    setSelected(null)
    controller?.startDraft(from)
  }, [controller])
  // A card opened from an Edit card's line number takes the place of the Comment button too.
  useEffect(() => {
    if (draft) setSelected(null)
  }, [draft])

  // The selection, told to the controller, so the phone's bar above the prompt box can offer the Comment
  // button (PhoneCommentsLine) where the layer would otherwise float one over the passage.
  const bindSelection = controller?.bindSelection
  useEffect(() => {
    if (!bindSelection) return
    bindSelection(selected && !draft ? () => startDraft(selected) : null)
  }, [bindSelection, selected, draft, startDraft])
  useEffect(() => () => bindSelection?.(null), [bindSelection])

  // ⌘I over a selection in the transcript opens the editor: the chord that already means "take this
  // selection into my message" in the file viewer.
  useEffect(() => {
    if (!root || !controller || !chord) return
    const onKey = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, "comment")) return
      const passage = readSelection(root, projectDir)
      if (!passage) return
      event.preventDefault()
      event.stopPropagation()
      startDraft(passage)
    }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [root, controller, startDraft, projectDir, chord])

  // POINTING AT A HIGHLIGHT shows its comment's card; a click on it, or into the card's box, pins it open.
  const hitTest = useCallback((x: number, y: number): string | null => {
    for (const [id, range] of ranges.current) {
      for (const box of range.getClientRects()) {
        if (x >= box.left - 1 && x <= box.right + 1 && y >= box.top - 1 && y <= box.bottom + 1) return id
      }
    }
    return null
  }, [])
  const setFocus = controller?.setFocus
  const focusRef = useRef(focus)
  focusRef.current = focus
  const cardRef = useRef<HTMLDivElement>(null)
  // The close a pointer leaving the passage schedules asks, when it fires, whether the card is under the
  // pointer: the card's own pointerenter cannot be what cancels it, because React makes that event out of
  // the browser's `pointerout`, which comes BEFORE the surface's native `pointerleave` — the card vanished
  // under every pointer on its way to it (2026-11-18, 20 of 20 sweeps).
  const scheduleClose = useCallback(() => {
    clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(() => {
      if (!focusRef.current.pinned && !cardRef.current?.matches(":hover")) setFocus?.(NO_FOCUS)
    }, HOVER_CLOSE_MS)
  }, [setFocus])
  const cancelClose = useCallback(() => clearTimeout(closeTimer.current), [])
  useEffect(() => () => clearTimeout(closeTimer.current), [])
  const hasComments = Boolean(comments?.length)
  useEffect(() => {
    if (!root || !setFocus || !hasComments || draft) return
    let frame = 0
    let last: PointerEvent | null = null
    // THE WHOLE PAGE'S POINTER, not the surface's: a card in the margin stands outside the surface, over
    // the artifacts rail, and the pointer crosses the column's last words and the rail to reach it. While
    // it is anywhere between the passage and its card, the card stays.
    const move = (event: PointerEvent) => {
      last = event
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (!last || last.buttons) return
        // A passage under the card is not under the pointer: the card covers the prose below it.
        const id = root.contains(last.target as Node) ? hitTest(last.clientX, last.clientY) : null
        root.toggleAttribute("data-comment-hover", id !== null)
        if (id) {
          cancelClose()
          if (!focusRef.current.pinned && focusRef.current.id !== id) setFocus({ id, pinned: false })
          return
        }
        const open = focusRef.current
        if (!open.id || open.pinned) return
        const passage = ranges.current.get(open.id)?.getBoundingClientRect()
        const card = cardRef.current?.getBoundingClientRect()
        if (passage && card && onTheWay(last.clientX, last.clientY, [passage, card])) cancelClose()
        else scheduleClose()
      })
    }
    // Out of the window altogether.
    const out = (event: PointerEvent) => {
      if (event.relatedTarget) return
      root.removeAttribute("data-comment-hover")
      if (focusRef.current.id && !focusRef.current.pinned) scheduleClose()
    }
    const click = (event: MouseEvent) => {
      // A card whose words are being changed keeps the pointer's clicks from opening another. A line
      // number under a commented row opens a NEW comment there (DiffBlock), not the one already on it.
      if (window.getSelection()?.isCollapsed === false || dirty.current) return
      if ((event.target as Element | null)?.closest?.(`[${DIFF_GUTTER_ATTR}]`)) return
      const id = hitTest(event.clientX, event.clientY)
      if (id) setFocus({ id, pinned: true })
    }
    document.addEventListener("pointermove", move, { passive: true })
    document.addEventListener("pointerout", out)
    root.addEventListener("click", click)
    return () => {
      cancelAnimationFrame(frame)
      root.removeAttribute("data-comment-hover")
      document.removeEventListener("pointermove", move)
      document.removeEventListener("pointerout", out)
      root.removeEventListener("click", click)
    }
  }, [root, setFocus, hasComments, draft, hitTest, cancelClose, scheduleClose, dirty])

  // A SCROLL REQUEST: the next/previous arrows, or a quote in a sent bubble.
  //
  // AN EDIT'S ROWS MAY NOT BE DRAWN YET: its card, and the fold of tool rows the card is in, open on the
  // request (useOpensForDiffComments), and the rows are painted a frame or two later. So a request for
  // rows looks again on each frame, for a moment, before it gives up.
  const reveal = controller?.reveal
  useEffect(() => {
    if (!reveal || !root) return
    const diagram = "id" in reveal
      ? root.querySelector(`[data-diagram-comment="${CSS.escape(reveal.id)}"]`)
      : "lines" in reveal && isDiagramLocation(reveal.lines.quote) ? sentDiagram(root, reveal.lines) : null
    if (diagram) return smoothScrollIntoView(diagram, { block: "center" })
    if ("lines" in reveal || ("id" in reveal && controller?.comments.find((c) => c.id === reveal.id)?.diff)) {
      let frame = 0
      let tries = 0
      let lit: HTMLElement[] = []
      let unlight: ReturnType<typeof setTimeout> | undefined
      const look = () => {
        frame = 0
        if ("id" in reveal) {
          const range = ranges.current.get(reveal.id)
          if (range) return smoothScrollIntoView(elementOf(range.startContainer), { block: "center" })
        } else {
          // No edit before the send holds the rows (an earlier page not loaded): nothing to look for.
          if (!reveal.edit) return
          const rows = findSentRows(root, reveal.edit, reveal.lines, inCopyRef.current)
          if (rows) {
            // The rows tint themselves for the moment the passage's flash would last.
            lit = rows
            for (const row of rows) row.setAttribute("data-comment-flash", "")
            unlight = setTimeout(() => lit.forEach((row) => row.removeAttribute("data-comment-flash")), FLASH_MS)
            return smoothScrollIntoView(rows[0], { block: "center" })
          }
        }
        if (++tries < 30) frame = requestAnimationFrame(look)
      }
      look()
      return () => {
        cancelAnimationFrame(frame)
        clearTimeout(unlight)
        lit.forEach((row) => row.removeAttribute("data-comment-flash"))
      }
    }
    let range: Range | null = null
    if ("id" in reveal) range = ranges.current.get(reveal.id) ?? null
    else {
      // The newest message saying it: a quote is most often about what the agent said last.
      const messages = [...root.querySelectorAll(`[${COMMENTABLE_ATTR}]`)].reverse()
      for (const message of messages) {
        const at = findPassage(messageProseText(message), reveal.quote)
        range = at && offsetsToRange(message, at[0], at[1])
        if (range) break
      }
      if (range) setFlash(range)
    }
    smoothScrollIntoView(elementOf(range?.startContainer ?? null), { block: "center" })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one scroll per request, keyed by its seq
  }, [reveal?.seq])
  useEffect(() => {
    if (!flash) return
    const timer = setTimeout(() => setFlash(null), FLASH_MS)
    return () => clearTimeout(timer)
  }, [flash])

  const selectedAnchor = useRangeAnchor(() => selectedRange.current)
  const draftAnchor = useCardAnchor(root, () => draftRange.current)
  const focusAnchor = useCardAnchor(root, () => (focus.id ? ranges.current.get(focus.id) ?? null : null))
  // Margin or below is read again when the window changes width under an open card.
  const cardOpen = Boolean(draft || focus.id)
  const [, setWidth] = useState(0)
  useEffect(() => {
    if (!cardOpen) return
    const resize = () => setWidth(window.innerWidth)
    window.addEventListener("resize", resize)
    return () => window.removeEventListener("resize", resize)
  }, [cardOpen])

  if (!controller || !root) return null
  const open = focus.id && !draft ? controller.comments.find((c) => c.id === focus.id && !c.diagram) : undefined
  // ASK ASIDE ON A PASSAGE (2026-12-04, colinhacks/frizz#216): a new comment's words, with the passage
  // they are on, asked as a side question the thread never sees (lib/aside.ts) instead of left for the
  // next send. A Claude thread's only (offersFork). The card stays open until the server has taken the
  // question, and closes then (the sheet and the card below), as the answer opens. Refused (no finished
  // turn yet, the thread's limit), it is still open with the words in it, to ask again, add as a comment or
  // cancel: nothing is put back, so nothing can land on a card opened in the meantime. Never kept as a
  // comment by itself, which the next send would put in front of the thread.
  const askAsideOn = asideable && draft
    ? (text: string) => askAside(controller.slug, buildMessageWithComments("", [controller.onFile?.({ ...draft, text }) ?? { ...draft, text }]), { whenTaken: true })
    : undefined
  // A TOUCH SCREEN WRITES IN A SHEET, not a card hung off the passage: a card under the passage went
  // behind the keyboard the moment its box took focus, its 13px box made iOS zoom the page, and its
  // buttons were 26px. Only a TAP opens one there (`pinned`), since a finger has no hover to show one.
  if (coarse) {
    return (
      <>
        {!controller.selectionBar && <SelectionCommentButton open={Boolean(selected && !selecting && !draft)} anchor={selectedAnchor} chord={chord} onClose={() => setSelected(null)} onStart={() => selected && startDraft(selected)} />}
        <SheetPresence>
          {draft && (
            <CommentSheet
              key={`${draft.sourceId}:${draft.diff?.editKey ?? ""}:${draft.start}:${draft.end}`}
              quote={draft.quote}
              lines={draft.diff?.lines}
              subject={draft.diff ? linesSubject(root, draft, inCopy) : undefined}
              saved=""
              onClose={() => controller.cancelDraft(draft)}
              onSave={(text) => controller.add({ sourceId: draft.sourceId, start: draft.start, end: draft.end, quote: draft.quote, text, ...(draft.diff ? { diff: draft.diff } : {}) })}
              onAskAside={askAsideOn}
            />
          )}
        </SheetPresence>
        <SheetPresence>
          {open && focus.pinned && (
            <CommentSheet
              key={open.id}
              quote={open.quote}
              lines={open.diff?.lines}
              saved={open.text}
              onClose={() => controller.setFocus(NO_FOCUS)}
              onSave={(text) => controller.update(open.id, text)}
              onDelete={() => controller.remove(open.id)}
            />
          )}
        </SheetPresence>
      </>
    )
  }
  const placement = placementIn(root, coarse)
  draftAnchor.placement = placement
  focusAnchor.placement = placement
  const card = {
    side: placement === "margin" ? "right" : "bottom",
    align: "start",
    sideOffset: placement === "margin" ? MARGIN_GAP + 1 : BELOW_GAP,
    updatePositionStrategy: "always",
    // CARD_WIDTH, spelled out for Tailwind.
    className: "w-[min(300px,calc(100vw-24px))] px-3 py-2.5",
    "data-comment-placement": placement,
    [COMMENT_UI_ATTR]: "",
    onCloseAutoFocus: (event: Event) => event.preventDefault(),
    // A press elsewhere closes a card whose words are as they were, and keeps one being changed: Cancel or
    // Esc throws changes away, never a stray click.
    onInteractOutside: (event: Event) => {
      if (dirty.current) event.preventDefault()
      // An Edit card's line number opens or widens the card itself (DiffBlock), so its press must not
      // close the card first: a shift-click reads the card it widens.
      else if ((event.target as Element | null)?.closest?.(`[${DIFF_GUTTER_ATTR}]`)) event.preventDefault()
    },
  } as const
  const onDirty = (next: boolean) => {
    dirty.current = next
  }
  return (
    <>
      <SelectionCommentButton open={Boolean(selected && !selecting && !draft)} anchor={selectedAnchor} onClose={() => setSelected(null)} onStart={() => selected && startDraft(selected)} />

      {/* Each card's popover is mounted while it is open, and only then: closed, a Radix popover is still
          its root, popper, anchor, portal and presence, and this layer re-renders on every change to a
          running thread's transcript (the same reason as Tooltip.tsx). Nothing anchors to the popover
          itself, so mounting it open is the opening. */}
      {draft && (
        <Popover open onOpenChange={(next) => { if (!next) controller.cancelDraft() }}>
          <PopoverAnchor virtualRef={draftAnchor} />
          <PopoverContent {...card} data-comment-editor="">
            <CommentCard
              key={`${draft.sourceId}:${draft.diff?.editKey ?? ""}:${draft.start}:${draft.end}`}
              saved=""
              subject={draft.diff ? linesSubject(root, draft, inCopy) : undefined}
              onDirty={onDirty}
              onSave={(text) => {
                controller.add({ sourceId: draft.sourceId, start: draft.start, end: draft.end, quote: draft.quote, text, ...(draft.diff ? { diff: draft.diff } : {}) })
                controller.cancelDraft()
              }}
              onCancel={() => controller.cancelDraft()}
              onAskAside={askAsideOn && ((text) => askAsideOn(text).then((taken) => {
                if (taken) controller.cancelDraft(draft)
                return taken
              }))}
            />
          </PopoverContent>
        </Popover>
      )}

      {open && (
        <Popover open onOpenChange={(next) => { if (!next) controller.setFocus(NO_FOCUS) }}>
          <PopoverAnchor virtualRef={focusAnchor} />
          <PopoverContent
            {...card}
            ref={cardRef}
            hideWhenDetached
            data-comment-popover={open.id}
            onOpenAutoFocus={(event) => event.preventDefault()}
          >
            <CommentCard
              key={open.id}
              saved={open.text}
              onDirty={onDirty}
              // Clicking into the words is how they are edited, and it holds the card open: the pointer may
              // wander off while the hand is on the keyboard.
              onEngage={() => controller.setFocus({ id: open.id, pinned: true })}
              onSave={(text) => {
                controller.update(open.id, text)
                controller.setFocus(NO_FOCUS)
              }}
              onCancel={() => controller.setFocus(NO_FOCUS)}
              onDelete={() => controller.remove(open.id)}
            />
          </PopoverContent>
        </Popover>
      )}
    </>
  )
}

/** The Comment button over a selection: the desktop's, and a touch screen's wherever no bar above the
 *  prompt box offers one (PhoneCommentsLine). */
export function SelectionCommentButton({ open, anchor, chord = true, onClose, onStart }: {
  open: boolean
  chord?: boolean
  anchor: { readonly current: { getBoundingClientRect(): DOMRect; readonly contextElement: Element | undefined } }
  onClose: () => void
  onStart: () => void
}): ReactElement | null {
  const coarse = useTouchPrimary()
  // Mounted while it shows, as the cards' popovers are (TranscriptCommentLayer).
  if (!open) return null
  return (
    <Popover open onOpenChange={(next) => { if (!next) onClose() }}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        side={coarse ? "bottom" : "top"}
        sideOffset={coarse ? 12 : 6}
        updatePositionStrategy="always"
        hideWhenDetached
        className="p-0.5"
        data-comment-button=""
        {...{ [COMMENT_UI_ATTR]: "" }}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <button
          type="button"
          // ON THE PRESS, not the click: the selection must survive until it is read, and on a touch
          // screen the tap that ends on this button can clear it first. Enter or Space (a click with
          // no pointer behind it, `detail` 0) takes the keyboard's way.
          onPointerDown={(event) => {
            event.preventDefault()
            onStart()
          }}
          onClick={(event) => {
            if (event.detail === 0) onStart()
          }}
          className={`flex items-baseline gap-1.5 rounded-md font-medium text-fg/90 outline-none transition-colors hover:bg-panel-2 focus-visible:bg-panel-2 ${coarse ? "px-3 py-2 text-[14px]" : "px-2 py-1 text-[12px]"}`}
        >
          {/* On the cap band, by the browser's own reading of the font (the OpsCount idiom), so the
              icon, the word and the smaller ⌘I share one line of ink rather than three box centres. */}
          <span aria-hidden className="relative block h-[1em] w-[1em] shrink-0 self-baseline translate-y-[calc(0.5em_-_0.5cap)]">
            <span className="absolute inset-0 flex items-center justify-center"><MessageSquarePlus className="h-[1.1em] w-[1.1em]" strokeWidth={2} /></span>
          </span>
          Comment
          {!coarse && chord && <kbd className="ml-1 font-sans text-[10.5px] font-normal text-muted-60">⌘I</kbd>}
        </button>
      </PopoverContent>
    </Popover>
  )
}

/**
 * A COMMENT ON A TOUCH SCREEN: the card's words and buttons in the phone's bottom sheet, with the passage
 * quoted at its top so it stays in sight while the keyboard covers the transcript. The box is 16px, under
 * which iOS Safari zooms the page on focus (Composer's phone textarea is 16px for the same reason), and
 * the buttons are the sheet's 46px ones, riding the keyboard (SheetKeyboardFooter).
 *
 * It takes a history entry, so a phone's Back closes it before the thread under it, and every close goes
 * through that entry (lib/backDismiss). A tap on the scrim closes it only while its words are as they
 * were: Cancel throws changes away, never a stray tap, as the desktop card does.
 */
export function CommentSheet({ quote, lines, subject, saved, onSave, onDelete, onAskAside, onHeight, onClose }: {
  /** The passage, or for a comment on an edit's lines its location, with the rows under it. */
  quote: string
  lines?: readonly Pick<DiffCommentLine, "sign" | "text">[]
  subject?: Subject
  saved: string
  onSave: (text: string) => void
  onDelete?: () => void
  /** Ask the new comment aside instead (CommentCard). */
  onAskAside?: (text: string) => Promise<boolean>
  /** How tall the sheet stands, its keyboard's strip included, as it opens and whenever that changes; 0 once it goes. */
  onHeight?: (height: number) => void
  /** The sheet has closed. Unmount it. */
  onClose: () => void
}): ReactElement {
  const dismiss = useBackDismiss(onClose)
  const dirty = useRef(false)
  const isNew = !onDelete
  // Its laid-out height, which its slide into place does not change.
  const watchHeight = useCallback((body: HTMLElement | null) => {
    const sheet = onHeight && body?.closest<HTMLElement>("[data-comment-sheet]")
    if (!sheet) return
    const watch = new ResizeObserver(() => onHeight(sheet.offsetHeight))
    watch.observe(sheet)
    return () => {
      watch.disconnect()
      onHeight(0)
    }
  }, [onHeight])
  return (
    <MobileBottomSheet
      title={isNew ? "New comment" : "Comment"}
      onRequestClose={() => {
        if (dirty.current) return false
        dismiss()
      }}
      dataAttr="data-comment-sheet"
      scrollKey="comment"
    >
      <div ref={watchHeight} {...{ [COMMENT_UI_ATTR]: "" }}>
        {/* No heading: the quote and the box say what the sheet is, as the desktop card's do. */}
        {lines ? (
          // An edit's lines: the location, then the first three rows in mono, as a sent comment shows them.
          <div data-comment-sheet-quote className="mx-[18px] mt-1.5 border-l-2 border-accent/70 pl-2.5 text-[13.5px] leading-[19px] text-muted">
            <p className="truncate">{quote}</p>
            <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap font-mono text-[12px] leading-[17px] [overflow-wrap:anywhere]">{lines.map((line) => `${line.sign}${line.text}`).join("\n")}</p>
          </div>
        ) : (
          <p data-comment-sheet-quote className="mx-[18px] mt-1.5 line-clamp-2 border-l-2 border-accent/70 pl-2.5 text-[13.5px] leading-[19px] text-muted">{quote}</p>
        )}
        <CommentCard
          touch
          subject={subject}
          saved={saved}
          onDirty={(next) => { dirty.current = next }}
          onSave={(text) => dismiss(() => onSave(text))}
          onCancel={() => dismiss()}
          onDelete={onDelete && (() => dismiss(onDelete))}
          onAskAside={onAskAside && ((text) => onAskAside(text).then((taken) => {
            if (taken) dismiss()
            return taken
          }))}
        />
      </div>
    </MobileBottomSheet>
  )
}

// THE TWO ARROWS ARE ONE CONTROL, so they stand closer to each other than to the words either side. A
// 12px chevron paints 6px of its box, so on 20px squares the pair stood 13.00px apart in ink, as far as
// the label stood from the first (13.53) — four marks at one spacing, nothing grouped (scripts/ink-gaps.mjs,
// dsf 4, sans). On 14px squares: 8px between the arrows, 10px from the label, 12px to Discard.
const NAV_ICON = "flex h-5 w-3.5 items-center justify-center rounded text-muted-60 outline-none transition-colors enabled:hover:bg-panel-2 enabled:hover:text-fg focus-visible:bg-panel-2 disabled:opacity-40"

/** What a new comment on an edit's rows is about, as its card names it: by the numbers the card shows. */
export type Subject = { placeholder: string; label: string }
function linesSubject(root: HTMLElement, draft: Draft, inCopy: boolean): Subject {
  const group = draft.diff ? diffGroupIn(root, draft.sourceId, draft.diff.editKey, inCopy) : null
  const shown = group ? [...group.querySelectorAll(`[${DIFF_ROW_ATTR}]`)].slice(draft.start, draft.end).map((row) => row.getAttribute("data-diff-num")) : []
  const first = shown[0]
  const last = shown[shown.length - 1]
  const one = draft.end - draft.start === 1
  return {
    placeholder: one ? "Comment on this line…" : "Comment on these lines…",
    label: !first || !last ? (one ? "Comment on this line" : "Comment on these lines") : first === last ? `Comment on line ${first}` : `Comment on lines ${first}-${last}`,
  }
}

/**
 * THE CARD, one shape for a comment being written and one already left: its words in a box, and a footer
 * band under them. A comment's words are edited by clicking into them, with no Edit button (maintainer
 * 2026-11-18), so the band holds
 * Delete until the words change, and Cancel and Save once they have.
 */
export function CommentCard({ saved, subject, onSave, onCancel, onDelete, onAskAside, onDirty, onEngage, touch = false }: {
  /** Drawn in a touch screen's sheet (CommentSheet): 16px words in a box, and the sheet's 46px buttons. */
  touch?: boolean
  /** The words as they stand, "" for a new comment. */
  saved: string
  /** What a new comment is on, where it is not a passage: an edit's rows. */
  subject?: Subject
  onSave: (text: string) => void
  onCancel: () => void
  /** Absent for a new comment, which has nothing to delete. */
  onDelete?: () => void
  /** A new comment's other way out: asked aside, with its passage, instead of kept for the next send.
   *  Settles true once the server has taken the question (the card's owner closes it then), false if it
   *  refused, and the card stays as it is. */
  onAskAside?: (text: string) => Promise<boolean>
  onDirty: (dirty: boolean) => void
  onEngage?: () => void
}): ReactElement {
  const isNew = !onDelete
  // A comment goes with the next message, so writing one is writing to the thread (lib/typing).
  const slug = useContext(ThreadSlugContext)
  const [value, setValue] = useState(saved)
  const text = value.trim()
  const changed = text !== saved.trim()
  // An Ask aside on its way to the server: the card holds its words until it is taken, and asks once.
  const [asking, setAsking] = useState(false)
  const askAside = onAskAside && (() => {
    setAsking(true)
    void onAskAside(text).then((taken) => {
      if (!taken) setAsking(false)
    })
  })
  useEffect(() => {
    onDirty(changed)
    return () => onDirty(false)
  }, [changed, onDirty])
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    fitTextareaHeight(el, (collapsed) => Math.min(collapsed.scrollHeight, touch ? 160 : 220))
  }, [value, touch])
  // A new comment takes the caret; one shown because the pointer came by does not take it from the prompt box.
  useEffect(() => {
    const el = ref.current
    if (!el || !isNew) return
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the card opens
  }, [])
  const save = () => {
    if (text && changed && !asking) onSave(text)
  }
  const textarea = (className: string) => (
    <textarea
      ref={ref}
      value={value}
      rows={1}
      aria-label={isNew ? subject?.label ?? "Comment on this passage" : "Comment"}
      placeholder={isNew ? subject?.placeholder ?? "Comment on this passage…" : undefined}
      {...NO_AUTOFILL}
      // While an Ask aside is on its way the words are the question as sent: an edit then would be lost
      // when the server takes it and the card closes.
      readOnly={asking}
      onFocus={onEngage}
      onChange={(event) => {
        setValue(event.target.value)
        noteTyping(slug)
      }}
      onKeyDown={(event) => {
        // The surface's own keys (⌘⏎ is Send now there) are not this box's: React carries a portal's
        // events up the component tree, to the surface's root.
        event.stopPropagation()
        // Enter (or ⌘/Ctrl-Enter) presses the white button, as Enter does in every popover and dialog
        // (lib/dialogDefault.ts); Shift/Option-Enter make the newline, as in every box (2026-08-26). On a
        // touch screen Return is the newline (shouldSubmitStagedEnter), and the button sends.
        if (shouldSubmitStagedEnter(boxKey(event))) {
          event.preventDefault()
          save()
        }
      }}
      className={className}
    />
  )
  if (touch) {
    return (
      <div>
        <div className="px-[18px] pt-3">
          {textarea("block min-h-[66px] w-full resize-none rounded-[12px] border border-border-strong bg-bg px-3 py-2.5 text-[16px] leading-[22px] text-fg outline-none [overflow-wrap:anywhere] placeholder:text-muted focus:border-muted")}
        </div>
        <SheetKeyboardFooter dataAttr="data-comment-sheet-footer">
          {isNew && askAside && (
            <button type="button" data-comment-aside disabled={!text || asking} onClick={askAside} className={`${SHEET_BUTTON} -ml-2.5 px-2.5 font-medium text-fg/80 active:bg-hover focus-visible:bg-hover disabled:opacity-35`}>
              Ask aside
            </button>
          )}
          {onDelete && (
            <button type="button" data-comment-delete onClick={onDelete} className={`${SHEET_BUTTON} -ml-2.5 px-2.5 font-medium text-danger active:bg-hover focus-visible:bg-hover`}>
              Delete
            </button>
          )}
          <button type="button" onClick={onCancel} className={`${SHEET_BUTTON} ${SHEET_BUTTON_QUIET} ml-auto font-medium`}>
            Cancel
          </button>
          <button type="button" data-comment-save disabled={!text || !changed || asking} onClick={save} className={`${SHEET_BUTTON} ${SHEET_BUTTON_SOLID} px-5 disabled:opacity-35`}>
            {isNew ? "Add comment" : "Save"}
          </button>
        </SheetKeyboardFooter>
      </div>
    )
  }
  return (
    <div>
      {textarea(`block max-h-[220px] w-full resize-none bg-transparent text-[13px] leading-[19px] text-fg outline-none [overflow-wrap:anywhere] placeholder:text-muted ${isNew ? "min-h-[38px]" : ""}`)}
      {/* The footer band of the transcript cards (CardActions): a full-width hairline and tint, out to the
          panel's edges, so its corners take the panel's inner radius (rounded-lg less the 1px border).
          10px from the text to the hairline, the same as the panel's own top padding. Buttons stay on the
          right, where a comment box's submit is and where typing ends (2026-11-16). */}
      <div className="-mx-3 -mb-2.5 mt-2.5 flex items-center justify-end gap-1 rounded-b-[7px] border-t border-border bg-fg/[0.03] px-3 py-[7px]">
        {isNew || changed ? (
          <>
            {isNew && askAside && (
              <button type="button" data-comment-aside disabled={!text || asking} onClick={askAside} className={`mr-auto -ml-2 ${GHOST_BUTTON} disabled:opacity-40`}>
                Ask aside
              </button>
            )}
            <button type="button" onClick={onCancel} className={GHOST_BUTTON}>
              Cancel
            </button>
            <button
              type="button"
              disabled={!text || !changed || asking}
              onClick={save}
              className="rounded-md bg-fg px-2.5 py-1 text-[12px] font-medium text-bg outline-none transition-opacity hover:opacity-90 focus-visible:ring-1 focus-visible:ring-focus-ink-60 disabled:opacity-30"
            >
              {isNew ? "Add comment" : "Save"}
            </button>
          </>
        ) : (
          <button type="button" onClick={onDelete} className={GHOST_BUTTON}>
            Delete
          </button>
        )}
      </div>
    </div>
  )
}

export const GHOST_BUTTON = "rounded-md px-2 py-1 text-[12px] text-muted outline-none transition-colors hover:bg-panel-2 hover:text-fg focus-visible:bg-panel-2"

// ── the count, on the line above the prompt box ────────────────────────────────────────────────────────
// What the human has outstanding sits on the left of that line, the agent's live work on the right
// (QueueOpsSummary). Pending comments are easy to forget — they are not in the prompt box, and they wait
// silently until the next send — so the count stays in sight wherever the box is.

/** Opens the file a comment is on: an HTML page in its own tab, a Markdown one in the reader beside or over
 *  the thread, which has no address. */
function CommentedFile({ slug, path, children, ...rest }: { slug: string; path: string; className: string; title?: string; children: ReactNode } & Record<`data-${string}`, string | undefined>): ReactElement {
  return isLocalHtmlFile(path)
    ? <a {...rest} href={threadPageHref(slug, path)} target="_blank" rel="noopener" onClick={(event) => {
        event.stopPropagation()
        if (isPlainLeftClick(event) && openPageInPlace(threadPageHref(slug, path))) event.preventDefault()
      }} onKeyDown={(event) => event.stopPropagation()}>{children}</a>
    : <button {...rest} type="button" onClick={(event) => { event.stopPropagation(); openLocalPath(path) }} onKeyDown={(event) => event.stopPropagation()}>{children}</button>
}

/** The files some of the pending comments are on, each opening where they stand. */
function PageCommentLinks({ slug, comments }: { slug: string; comments: readonly TranscriptComment[] }): ReactElement[] {
  const pages = new Map<string, number>()
  for (const { page } of comments) if (page) pages.set(page.path, (pages.get(page.path) ?? 0) + 1)
  return [...pages].map(([path, on]) => (
    <CommentedFile
      key={path}
      slug={slug}
      path={path}
      data-page-comments-link={path}
      title={path}
      className="min-w-0 truncate rounded-md px-1.5 py-0.5 text-muted-70 outline-none transition-colors hover:bg-panel-2 hover:text-fg/85 focus-visible:ring-1 focus-visible:ring-focus-ink-60"
    >
      {on === comments.length ? "on" : `${on} on`} {basename(path)}
    </CommentedFile>
  ))
}

export function PendingCommentsCount(): ReactElement | null {
  const controller = useTranscriptComments()
  const [confirming, setConfirming] = useState(false)
  const n = controller?.comments.length ?? 0
  useEffect(() => {
    if (n === 0) setConfirming(false)
  }, [n])
  if (!controller || n === 0) return null
  const here = controller.comments.some((c) => !c.page)
  return (
    <span data-pending-comments={n} className="flex min-w-0 items-baseline text-[11.5px] text-attention">
      <button
        type="button"
        disabled={!here}
        onClick={() => controller.nav(1)}
        onMouseDown={(event) => event.preventDefault()}
        className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 outline-none transition-colors enabled:hover:bg-panel-2 focus-visible:ring-1 focus-visible:ring-focus-ink-60"
      >
        {/* On the cap band, as the counts beside it are (QueueOpsSummary's OpsCount). */}
        <span aria-hidden className="relative block h-[1em] w-[1em] shrink-0 self-baseline translate-y-[calc(0.5em_-_0.5cap)]">
          <span className="absolute inset-0 flex items-center justify-center"><MessageSquare className="h-[1em] w-[1em]" strokeWidth={2.2} /></span>
        </span>
        <span><span className="font-medium tabular-nums">{n}</span> comment{n === 1 ? "" : "s"}</span>
      </button>
      <PageCommentLinks slug={controller.slug} comments={controller.comments} />
      {confirming ? (
        <span className="flex shrink-0 items-baseline gap-1 whitespace-nowrap pl-1 text-muted-70">
          Discard {n === 1 ? "it" : `all ${n}`}?
          <button type="button" onClick={() => controller.clear()} className="rounded-md px-1.5 py-0.5 font-medium text-danger outline-none hover:bg-panel-2 focus-visible:ring-1 focus-visible:ring-focus-ink-60">
            Discard
          </button>
          <button type="button" onClick={() => setConfirming(false)} className="rounded-md px-1.5 py-0.5 outline-none hover:bg-panel-2 hover:text-fg/85 focus-visible:ring-1 focus-visible:ring-focus-ink-60">
            Keep
          </button>
        </span>
      ) : (
        <span className="flex shrink-0 items-center self-center text-muted-60">
          <button type="button" title="Previous comment" aria-label="Previous comment" disabled={!here} onMouseDown={(event) => event.preventDefault()} onClick={() => controller.nav(-1)} className={NAV_ICON}>
            <ChevronUp size={12} strokeWidth={2} />
          </button>
          <button type="button" title="Next comment" aria-label="Next comment" disabled={!here} onMouseDown={(event) => event.preventDefault()} onClick={() => controller.nav(1)} className={NAV_ICON}>
            <ChevronDown size={12} strokeWidth={2} />
          </button>
          <button type="button" onClick={() => setConfirming(true)} className="ml-0.5 rounded-md px-1.5 py-0.5 text-[11.5px] outline-none transition-colors hover:bg-panel-2 hover:text-fg/85 focus-visible:ring-1 focus-visible:ring-focus-ink-60">
            Discard
          </button>
        </span>
      )}
    </span>
  )
}

// How far a finger may drift between press and lift and still be a tap (lib/longPress.ts holds a press to
// the same 8px).
const TAP_SLOP = 8

/** Run `act` when the pointer pressed by `down` lifts without having moved past TAP_SLOP, and never once the
 *  browser takes the gesture (pointercancel). Listened for on the window, not the button: the press can
 *  clear the selection, and the bar with it, before the finger lifts. */
function takeOnTap(down: PointerEvent, act: () => void): void {
  const { pointerId, clientX: x, clientY: y } = down
  const stop = () => {
    window.removeEventListener("pointermove", move, true)
    window.removeEventListener("pointerup", up, true)
    window.removeEventListener("pointercancel", cancel, true)
  }
  const move = (event: PointerEvent) => {
    if (event.pointerId === pointerId && Math.hypot(event.clientX - x, event.clientY - y) > TAP_SLOP) stop()
  }
  const up = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return
    stop()
    act()
  }
  const cancel = (event: PointerEvent) => {
    if (event.pointerId === pointerId) stop()
  }
  window.addEventListener("pointermove", move, true)
  window.addEventListener("pointerup", up, true)
  window.addEventListener("pointercancel", cancel, true)
}

// ── a touch screen's Comment and Cancel, over a selected passage ───────────────────────────────────────
// Floated over the transcript (PhoneCommentsLine) and over an agent's HTML page (PageFeedbackPage), at the thumb
// and clear of the browser's own menu over the selection. The layer it is drawn in pads by `p-4`.

export function PhoneSelectionBar({ ready, hold, onCancel }: {
  /** A passage is selected, and nobody is writing on it yet. */
  ready: boolean
  /** Hold the passage as the finger lands; what it returns opens the comment on it. */
  hold: () => (() => void) | null
  onCancel: () => void
}): ReactElement {
  const selection = usePresence(ready ? ["selection"] : [], (key) => key)
  return (
    <>
      {selection.entries.map(({ key, phase }) => (
        // LAST in the layer's column, whatever mounted first: "Jump to latest" always stands above it, never
        // under it, so neither moves when the other comes or goes.
        // NO DEAD GAP AROUND EITHER BUTTON. A tap that missed a pill landed on the transcript and cleared the
        // selection, and the bar with it: the layer's 16px padding below and beside the pills, the 8px
        // between them and the 8px above them (2026-12-18). So each button's `before:` box is an invisible
        // hit halo over its share of that space, as the pending-comments pill's is: Comment's reaches the
        // layer's left edge and half the gap, Cancel's the right edge and the other half, both down to the
        // prompt box and up to "Jump to latest". Its insets are the layer's `p-4` and `gap-2` (ChatView's
        // data-transcript-overlay), each 1px more on Cancel, whose halo is placed inside its border;
        // transcriptSelectionTouch.e2e samples the whole band for a point that misses both. The frame and
        // the pills keep their boxes, so nothing measured against them moves.
        <PresenceFrame key={key} phase={phase} onSettled={() => selection.settle(key)} className="order-last flex gap-2 self-stretch" data-comment-selection-bar="">
          <button
            type="button"
            data-comment-selection
            // HELD ON THE PRESS, TAKEN ON THE LIFT. The passage is held when the finger lands, since the tap
            // that ends on this button can clear the selection first; the comment opens only once the finger
            // lifts having stayed put. It opened on the press until 2026-12-18, so a swipe that began on the
            // bar, and on its wider target since, opened the sheet before the finger had moved.
            onPointerDown={(event) => {
              event.preventDefault()
              const start = hold()
              if (start) takeOnTap(event.nativeEvent, start)
            }}
            onClick={(event) => {
              if (event.detail === 0) hold()?.()
            }}
            className={`${SHEET_BUTTON} relative flex-1 gap-2 rounded-full bg-fg text-bg shadow-lg shadow-shadow-ink/30 before:absolute before:-bottom-4 before:-left-4 before:-right-1 before:-top-2 before:content-[''] active:opacity-90`}
          >
            {/* Its ink sat 0.56px above the word's cap band (ink-align, sans, dark and light, 2026-12-01). */}
            <MessageSquarePlus size={18} strokeWidth={2} aria-hidden className="translate-y-[0.5px]" />
            Comment
          </button>
          <button
            type="button"
            onPointerDown={(event) => event.preventDefault()}
            onClick={onCancel}
            className={`${SHEET_BUTTON} relative rounded-full border border-border-strong bg-elevated px-[18px] font-medium text-fg/80 shadow-lg shadow-shadow-ink/30 before:absolute before:-bottom-[17px] before:-left-[5px] before:-right-[17px] before:-top-[9px] before:content-[''] active:bg-panel-2`}
          >
            Cancel
          </button>
        </PresenceFrame>
      ))}
    </>
  )
}

// ── the phone's line above the prompt box ──────────────────────────────────────────────────────────────
// What the phone bar shows for comments (ThreadComposerBox). A touch screen gets thumb-sized controls: the
// Comment button for a selected passage, at the thumb and clear of the browser's own menu over the
// selection and its handles; and the pending comments as one pill that opens them all in a list, in place
// of the desktop line's 20×14 arrows and 20px Discard. A mouse at phone width keeps the desktop line.

export function PhoneCommentsLine(): ReactElement | null {
  const coarse = useTouchPrimary()
  const controller = useTranscriptComments()
  const overlay = useContext(TranscriptOverlayContext)
  const [listOpen, setListOpen] = useState(false)
  const mount = controller?.mountSelectionBar
  useEffect(() => (coarse && mount && overlay ? mount() : undefined), [coarse, mount, overlay])
  const n = controller?.comments.length ?? 0
  // The pill keeps its last count while it leaves, rather than reading "0 comments" on its way out.
  const lastCount = useRef(n)
  if (n > 0) lastCount.current = n
  const pending = usePresence(coarse && n > 0 ? ["pending"] : [], (key) => key)
  if (!controller) return null
  if (!coarse) {
    if (n === 0) return null
    return (
      <div className="-mb-1 flex h-8 items-baseline px-2.5">
        <span aria-hidden className="h-[calc(16px_+_0.5cap)] w-0 shrink-0" />
        <PendingCommentsCount />
      </div>
    )
  }
  const shown = lastCount.current
  return (
    <>
      {/* THE COMMENT BAR FLOATS OVER THE TRANSCRIPT, in its overlay layer, rather than standing above the
          prompt box. Standing there it took its height from the transcript, which moved a reader at the
          end off it: "Jump to latest" came up, and a tap on that cleared the selection, so the bar went
          and the jump did nothing. */}
      {overlay && createPortal(
        <PhoneSelectionBar ready={coarse && controller.selectionReady} hold={() => controller.holdSelection()} onCancel={() => window.getSelection()?.removeAllRanges()} />,
        overlay,
      )}
      {pending.entries.map(({ key, phase }) => (
        <PresenceFrame key={key} phase={phase} onSettled={() => pending.settle(key)} className="mb-2 flex items-center px-2.5">
          <button
            type="button"
            data-pending-comments={shown}
            onClick={() => setListOpen(true)}
            // 36px drawn, 44px to the finger: the halo reaches 4px past it above and below.
            className="relative flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-attention/45 bg-panel pl-3 pr-2 text-[14px] text-attention outline-none before:absolute before:-inset-y-1 before:inset-x-0 before:content-[''] active:bg-panel-2"
          >
            <MessageSquare size={16} strokeWidth={2.1} aria-hidden />
            <span><span className="font-semibold tabular-nums">{shown}</span> comment{shown === 1 ? "" : "s"}</span>
            <ChevronRight size={16} aria-hidden className="text-attention/80" />
          </button>
        </PresenceFrame>
      ))}
      <SheetPresence>{listOpen && <PendingCommentsSheet onClose={() => setListOpen(false)} />}</SheetPresence>
    </>
  )
}

const PENDING_ROW = "min-h-[60px] min-w-0 flex-1 py-3 pl-[18px] pr-1 text-left outline-none active:bg-hover"

function PendingRowWords({ quote, text, on }: { quote: string; text: string; on?: string }): ReactElement {
  return (
    <>
      <span className="line-clamp-1 border-l-2 border-accent/70 pl-2 text-[13px] leading-[18px] text-muted">{on && <span className="font-medium">{on} </span>}{quote}</span>
      <span className="mt-1 line-clamp-3 block whitespace-pre-wrap text-[15px] leading-[21px] text-fg">{text}</span>
    </>
  )
}

/** Every pending comment, in transcript order: a tap opens one in its own sheet, the bin deletes it, and
 *  Discard asks once before it clears them all. */
function PendingCommentsSheet({ onClose }: { onClose: () => void }): ReactElement | null {
  const controller = useTranscriptComments()
  const dismiss = useBackDismiss(onClose)
  const [confirming, setConfirming] = useState(false)
  const n = controller?.comments.length ?? 0
  // The last one deleted leaves nothing to list.
  useEffect(() => {
    if (n === 0) dismiss()
  }, [n, dismiss])
  if (!controller) return null
  return (
    <MobileBottomSheet
      title="Comments"
      onRequestClose={() => dismiss()}
      dataAttr="data-pending-comments-sheet"
      scrollKey="pending-comments"
      // Only for two or more: one comment's own bin already discards it.
      footer={n > 1 && (
        <div className="flex shrink-0 items-center gap-2.5 px-[18px] pt-3.5">
          {confirming ? (
            <>
              <span className="min-w-0 flex-1 text-[15px]">Discard all {n}?</span>
              <button type="button" onClick={() => setConfirming(false)} className={`${SHEET_BUTTON} ${SHEET_BUTTON_QUIET} font-medium`}>Keep</button>
              <button type="button" data-discard-comments onClick={() => dismiss(() => controller.clear())} className={`${SHEET_BUTTON} bg-danger px-5 text-white active:opacity-90`}>Discard</button>
            </>
          ) : (
            <>
              {/* No Done: a scrim tap, Back and Escape close it, as every phone sheet, and "Done" in Frizz
                  marks a thread done. */}
              <button type="button" onClick={() => setConfirming(true)} className={`${SHEET_BUTTON} -ml-3 gap-2 px-2.5 font-medium text-danger active:bg-hover`}>
                {/* Its ink sat 1px below the words' cap band (ink-align, sans, dark and light, 2026-12-01). */}
                <Trash2 size={17} aria-hidden className="-translate-y-px" />
                Discard all
              </button>
            </>
          )}
        </div>
      )}
    >
      <ul>
        {controller.comments.map((comment) => (
          <li key={comment.id} className="flex items-start border-border [&+li]:border-t">
            {comment.page ? (
              <CommentedFile slug={controller.slug} path={comment.page.path} data-pending-comment={comment.id} className={PENDING_ROW}>
                <PendingRowWords quote={comment.quote} text={comment.text} on={basename(comment.page.path)} />
              </CommentedFile>
            ) : (
              <button type="button" data-pending-comment={comment.id} onClick={() => dismiss(() => controller.show(comment.id))} className={PENDING_ROW}>
                <PendingRowWords quote={comment.quote} text={comment.text} />
              </button>
            )}
            <button
              type="button"
              aria-label="Delete comment"
              onClick={() => controller.remove(comment.id)}
              className="mr-2 mt-2 flex size-11 shrink-0 items-center justify-center rounded-full text-muted outline-none active:bg-hover active:text-fg"
            >
              <Trash2 size={18} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </MobileBottomSheet>
  )
}

// ── a sent message's comments, in its bubble ────────────────────────────────────────────────────────────
// Each comment under the passage it quotes. A quote is a link back to its passage while the transcript
// still draws it. The tints are the bubble's own ink (`user-bubble-fg/…`), as the ⌘I chips in it are
// (ChatView SentContextBody). A comment on an edit's lines quotes its location and,
// under it in mono, the first three of its rows, the whole block one link back to them.

const SENT_QUOTE = "block border-l-2 border-user-bubble-fg/25 pl-2 text-left text-[12px] leading-[17px] text-user-bubble-fg/60 outline-none transition-colors focus-visible:border-user-bubble-fg/60"

/** What a sent comment on an HTML page was on: where it is in a reader's words, over the passage. The path and
 *  the selector the worker was given are in the tooltip. A link to the page while a thread is there to open it from. */
function SentPageQuote({ slug, page, quote, base }: { slug?: string; page: NonNullable<SentComment["page"]>; quote: string; base: LocalPathBase }): ReactElement {
  const path = isRooted(page.file) ? page.file : base.dir ? joinLike(base.dir, page.file) : null
  const words = (
    <>
      <span data-sent-anchor="" className="line-clamp-2 font-medium">{basename(page.file)}{page.field ? `, “${page.field}”` : page.heading ? `, under “${page.heading}”` : ""}</span>
      {quote && <span className="line-clamp-2">{quote}</span>}
    </>
  )
  if (!slug || !path) return <span className={SENT_QUOTE}>{words}</span>
  return (
    <CommentedFile slug={slug} path={path} data-sent-page={path} title={page.selector ? `${path}\n${page.selector}` : path} className={`${SENT_QUOTE} hover:border-user-bubble-fg/50 hover:text-user-bubble-fg/85`}>
      {words}
    </CommentedFile>
  )
}

export function SentCommentsList({ items, divided }: { items: readonly SentComment[]; divided: boolean }): ReactElement {
  const controller = useTranscriptComments()
  const base = useLocalPathBase()
  return (
    <div data-sent-comments={items.length} className={`flex flex-col gap-2.5 whitespace-normal ${divided ? "mt-2.5 border-t border-user-bubble-fg/15 pt-2.5" : ""}`}>
      {items.map((item, i) => (
        <div key={i}>
          {item.page ? <SentPageQuote slug={controller?.slug} page={item.page} quote={item.quote} base={base} /> : (
          <button
            type="button"
            title={controller ? (item.lines ? "Show these lines" : "Show this passage") : undefined}
            disabled={!controller}
            onClick={(event) => {
              event.stopPropagation()
              // The message this bubble draws: the rows were written on an edit before it.
              const sentIn = event.currentTarget.closest("[data-frizz-msg]")?.getAttribute("data-frizz-msg") ?? undefined
              if (item.lines) controller?.revealLines({ quote: item.quote, lines: item.lines, sentIn })
              else controller?.revealQuote(item.quote)
            }}
            onKeyDown={(event) => event.stopPropagation()}
            className={`${item.lines ? "" : "line-clamp-2"} ${SENT_QUOTE} enabled:hover:border-user-bubble-fg/50 enabled:hover:text-user-bubble-fg/85`}
          >
            {item.lines ? (
              <>
                <span data-sent-anchor="" className="block truncate">{item.quote}</span>
                <span data-sent-lines="" className="mt-0.5 line-clamp-3 block whitespace-pre-wrap font-mono text-[11px] leading-[16px] [overflow-wrap:anywhere]">
                  {(isDiagramLocation(item.quote) ? item.lines.filter((line) => line.sign !== " ") : item.lines).map((line) => `${line.sign}${line.text}`).join("\n")}
                </span>
              </>
            ) : item.quote}
          </button>
          )}
          <p className="mt-1 whitespace-pre-wrap">{item.text}</p>
        </div>
      ))}
    </div>
  )
}

// ── an Edit card's share ────────────────────────────────────────────────────────────────────────────────
// What an Edit card (DiffBlock) and the fold of tool rows around it (ChatView MinimalToolActivity) read to
// take comments on their rows. The message an edit is in says which message that is and what each of its
// edits is keyed by (DiffCommentScope, on the agent message's root); outside one (a sub-agent's drill-in,
// a fixture) a card takes no comments and draws as it always has.
//
// PER EDIT, NOT PER CARD (2026-12-08). A turn's list of changed files (ChatView TurnChangesRow) draws one
// card per file holding that file's edits from every message of the turn, so each edit carries its own
// message's scope (EditsCommentScope, from lib/turnChanges), and a comment on it is the very record one on
// the card in its message is: the same message, the same key, the same place among that message's edits.

/** One edit's scope: the message its comments name, its key and place there, and, for a copy drawn outside
 *  the message, the prose before it where that is known (lib/turnChanges TurnEdit.at). */
export interface EditScope {
  sourceId: string
  key: string
  order: number
  at?: number
}
type EditKeys = { sourceId?: string; keys: ReadonlyMap<TranscriptEdit, EditScope> }
const DiffScopeContext = createContext<EditKeys | null>(null)

type ToolsLike = readonly { edit?: TranscriptEdit }[]
/** The edits of one agent message, in the order it draws them, keyed for its cards. */
export function DiffCommentScope({ sourceId, tools, parts, children }: {
  sourceId?: string
  tools: ToolsLike
  parts?: readonly ({ kind: "tools"; tools: ToolsLike } | { kind: "text" })[]
  children: ReactNode
}): ReactElement {
  const value = useMemo<EditKeys | null>(() => {
    if (!sourceId) return null
    const keys = new Map<TranscriptEdit, EditScope>()
    for (const [edit, { key, order }] of messageEditKeys(messageEdits({ tools, parts }))) keys.set(edit, { sourceId, key, order })
    return { sourceId, keys }
  }, [sourceId, tools, parts])
  return <DiffScopeContext.Provider value={value}>{children}</DiffScopeContext.Provider>
}

/** Edits drawn outside their messages, each with its own message's scope (a turn's changed files). */
export function EditsCommentScope({ edits, children }: {
  edits: readonly { edit: TranscriptEdit; sourceId?: string; key: string; order: number; at?: number }[]
  children: ReactNode
}): ReactElement {
  const value = useMemo<EditKeys>(() => {
    const keys = new Map<TranscriptEdit, EditScope>()
    for (const { edit, sourceId, key, order, at } of edits) if (sourceId) keys.set(edit, { sourceId, key, order, ...(at === undefined ? {} : { at }) })
    return { keys }
  }, [edits])
  return <DiffScopeContext.Provider value={value}>{children}</DiffScopeContext.Provider>
}

/** The diagram a sent change was made on: the one still drawn from the source its diff started at. */
function sentDiagram(root: HTMLElement, { quote, lines }: SentLines): Element | undefined {
  const source = lines.filter((row) => row.sign !== "+").map((row) => row.text).join("\n").trimEnd()
  const same = [...root.querySelectorAll("[data-diagram]")].filter((el) => el.getAttribute("data-diagram")!.trimEnd() === source)
  return same[diagramCopyOf(quote)] ?? same[0]
}

export interface DiagramSuggestion {
  /** The change waiting on this diagram, if one is. */
  pending: TranscriptComment | undefined
  save(change: { edited: string; note: string; at?: number }): void
  discard(): void
}

/** The suggested change to one diagram of an agent message, or null where it takes none. `copy` tells apart
 *  the diagrams a message draws from the same source, from 0. */
export function useDiagramSuggestion(source: string, copy: number): DiagramSuggestion | null {
  const controller = useTranscriptComments()
  const sourceId = useContext(DiffScopeContext)?.sourceId
  return useMemo(() => {
    if (!controller || !sourceId) return null
    const pending = controller.comments.find((c) => c.sourceId === sourceId && c.diagram?.source === source && (c.diagram.copy ?? 0) === copy)
    return {
      pending,
      save: ({ edited, note, at }) => {
        if (pending) controller.remove(pending.id)
        const diagram = { source, edited, ...(at === undefined ? {} : { at }), ...(copy ? { copy } : {}) }
        controller.add({ sourceId, start: 0, end: 1, quote: diagramLocationLabel(diagram), text: note, diagram })
      },
      discard: () => { if (pending) controller.remove(pending.id) },
    }
  }, [controller, sourceId, source, copy])
}

/** An edit's scope: its own, or, for one its message's list does not hold, a key of its own in that message. */
function scopeOf(scope: EditKeys, edit: TranscriptEdit): EditScope | null {
  return scope.keys.get(edit) ?? (scope.sourceId ? { sourceId: scope.sourceId, key: diffEditKey(edit), order: 0 } : null)
}

/** The tint a row of an Edit card takes: a pending comment's, or the brighter one of the comment showing
 *  or being written. */
export type RowTint = "soft" | "active"

export interface DiffComments {
  controller: TranscriptComments
  /** By the edit's index in the card: its scope, or null where that edit takes no comments. */
  keys: (EditScope | null)[]
  /** The tint of each row, by the edit's index in the card and then the row's. */
  tints: Map<number, Map<number, RowTint>>
}

/** An Edit card's comments: null where its rows take none. */
export function useDiffComments(edits: readonly TranscriptEdit[]): DiffComments | null {
  const controller = useTranscriptComments()
  const scope = useContext(DiffScopeContext)
  return useMemo(() => {
    if (!controller || !scope) return null
    const keys = edits.map((edit) => scopeOf(scope, edit))
    if (keys.every((key) => key === null)) return null
    const tints = new Map<number, Map<number, RowTint>>()
    const paint = (at: Draft, tint: RowTint) => {
      if (!at.diff) return
      keys.forEach((scoped, index) => {
        if (!scoped || scoped.key !== at.diff!.editKey || scoped.sourceId !== at.sourceId) return
        const rows = tints.get(index) ?? new Map<number, RowTint>()
        for (let row = at.start; row < at.end; row++) if (rows.get(row) !== "active") rows.set(row, tint)
        tints.set(index, rows)
      })
    }
    for (const comment of controller.comments) paint(comment, comment.id === controller.focus.id ? "active" : "soft")
    if (controller.draft) paint(controller.draft, "active")
    return { controller, keys, tints }
  }, [controller, scope, edits])
}

/**
 * A disclosure that holds edits opens itself for their comments: when one of them gains a pending comment
 * (and at once, on a page that loads with one), and on a request to show one (the arrows, a sent
 * comment's link). The human can still close it. Returns whether it holds one.
 */
export function useOpensForDiffComments(edits: readonly TranscriptEdit[], open: () => void): boolean {
  const controller = useTranscriptComments()
  const scope = useContext(DiffScopeContext)
  const scoped = scope ? edits.flatMap((edit) => scopeOf(scope, edit) ?? []) : []
  const names = (sourceId: string, editKey: string) => scoped.some((s) => s.sourceId === sourceId && s.key === editKey)
  const holds = Boolean(controller && controller.comments.some((c) => c.diff && names(c.sourceId, c.diff.editKey)))
  const openRef = useRef(open)
  openRef.current = open
  // Before the paint, so a page that loads with a comment draws its rows at once, not a frame later.
  useLayoutEffect(() => {
    if (holds) openRef.current()
  }, [holds])
  const reveal = controller?.reveal
  useEffect(() => {
    if (!reveal || !controller || scoped.length === 0) return
    if ("id" in reveal) {
      const comment = controller.comments.find((c) => c.id === reveal.id)
      if (comment?.diff && names(comment.sourceId, comment.diff.editKey)) openRef.current()
    } else if ("lines" in reveal && reveal.edit && names(reveal.edit.sourceId, reveal.edit.editKey)) openRef.current()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request, keyed by its seq
  }, [reveal?.seq])
  return holds
}

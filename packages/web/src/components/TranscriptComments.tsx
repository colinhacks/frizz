import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ChevronDown, ChevronRight, ChevronUp, MessageSquare, MessageSquarePlus, Trash2 } from "lucide-react"
import { Popover, PopoverAnchor, PopoverContent, POPOVER_COLLISION_PADDING } from "./ui/Popover.tsx"
import { boxKey, shouldSubmitStagedEnter } from "../lib/composerKeyboard.ts"
import { matchesShortcut } from "../lib/shortcuts.ts"
import { isTouchPrimary } from "../lib/touch.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { usePresence, type PresencePhase } from "../lib/presence.ts"
import { TranscriptOverlayContext } from "../lib/threadContexts.ts"
import { MobileBottomSheet, SHEET_BUTTON, SHEET_BUTTON_QUIET, SHEET_BUTTON_SOLID, SheetKeyboardFooter } from "./MobileBottomSheet.tsx"
import { draftKey, draftStore, useDraft, useProjectDir } from "../lib/drafts.ts"
import {
  COMMENT_UI_ATTR,
  COMMENTABLE_ATTR,
  findPassage,
  inTranscriptOrder,
  messageProseText,
  normalizePassage,
  offsetsToRange,
  parseStoredComments,
  rangeToOffsets,
  resolveComment,
  serializeStoredComments,
  trimOffsets,
  type SentComment,
  type TranscriptComment,
} from "../lib/transcriptComments.ts"

// INLINE COMMENTS, DRAWN. lib/transcriptComments.ts says what a comment is and what a send carries; this
// draws them on a thread's surface: the Comment button over a selection in an agent message, the highlight
// each pending comment leaves on its passage, the card that writes a comment and shows and edits one left
// (a note in the margin where there is room), the count on the line above the prompt box, and the quotes
// in a sent bubble.
//
// ONE CONTROLLER PER SURFACE (useTranscriptCommentsController, called by useThreadSurface), so the pane,
// the drawer and the full-screen page each get it from the shell (ThreadSurface.tsx). The comments
// themselves live in the draft store, so every surface showing a thread shows the same ones.

export interface TranscriptComments {
  /** The pending comments, in transcript order. */
  comments: readonly TranscriptComment[]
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
  commentOnSelection(): void
  /** The layer says what is selected, and how to start a comment on it. */
  bindSelection(start: (() => void) | null): void
  /** A bar offering the Comment button is on screen (PhoneCommentsLine), so the layer draws none over the
   *  selection. */
  selectionBar: boolean
  mountSelectionBar(): () => void
  /** Scroll to a passage a SENT comment quoted, and light it for a moment. */
  revealQuote(quote: string): void
  /** The latest scroll request the layer has to act on. */
  reveal: Reveal | null
}

export interface Focus { id: string | null; pinned: boolean }
type Reveal = { seq: number } & ({ id: string } | { quote: string })

const NO_FOCUS: Focus = { id: null, pinned: false }
const TranscriptCommentsContext = createContext<TranscriptComments | null>(null)
export const TranscriptCommentsProvider = TranscriptCommentsContext.Provider

/** The surface's comments, or null outside a thread's surface (a fixture, a mockup). */
export function useTranscriptComments(): TranscriptComments | null {
  return useContext(TranscriptCommentsContext)
}

let idSeq = 0
const newId = () => `c${Date.now().toString(36)}${(idSeq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** Keep the previous list while it holds the same comments in the same order, so a transcript delta
 *  that moves nothing re-renders nothing that reads the list. */
function useStableList(next: TranscriptComment[]): TranscriptComment[] {
  const previous = useRef(next)
  const same = previous.current.length === next.length && previous.current.every((c, i) => c === next[i])
  if (!same) previous.current = next
  return previous.current
}

export function useTranscriptCommentsController(slug: string, messages: readonly { sourceId?: string }[]): TranscriptComments {
  const projectDir = useProjectDir()
  const key = draftKey.comments(projectDir, slug)
  const [raw] = useDraft(key)
  const stored = useMemo(() => parseStoredComments(raw), [raw])
  const comments = useStableList(useMemo(() => inTranscriptOrder(stored, messages), [stored, messages]))
  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const [focus, setFocus] = useState<Focus>(NO_FOCUS)
  const [reveal, setReveal] = useState<Reveal | null>(null)
  const startRef = useRef<(() => void) | null>(null)
  const [selectionReady, setSelectionReady] = useState(false)
  const [bars, setBars] = useState(0)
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
    comments,
    add: (comment) => write((list) => [...list, { ...comment, id: newId() }]),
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
      const taken = inTranscriptOrder(parseStoredComments(draftStore.get(key)), messagesRef.current)
      draftStore.clear(key)
      setFocus(NO_FOCUS)
      return taken
    },
    restore: (back) => write((list) => [...back.filter((c) => !list.some((kept) => kept.id === c.id)), ...list]),
    focus,
    setFocus,
    nav: (dir) => {
      const list = commentsRef.current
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
    reveal,
    selectionReady,
    commentOnSelection: () => startRef.current?.(),
    bindSelection: (start) => {
      startRef.current = start
      setSelectionReady(start !== null)
    },
    selectionBar: bars > 0,
    mountSelectionBar: () => {
      setBars((n) => n + 1)
      return () => setBars((n) => n - 1)
    },
  }), [comments, focus, reveal, write, key, selectionReady, bars])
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

/** A passage a new comment is being written on. */
type Selected = { sourceId: string; start: number; end: number; quote: string }

/**
 * The selection, when it is a passage this surface can take a comment on: inside one agent message's
 * prose, in this surface. A selection that runs on into another message's prose is not one passage.
 */
function readSelection(root: HTMLElement): Selected | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  const message = elementOf(range.startContainer)?.closest(`[${COMMENTABLE_ATTR}]`)
  if (!message || !root.contains(message) || elementOf(range.startContainer)?.closest(`[${COMMENT_UI_ATTR}]`)) return null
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

const COARSE = isTouchPrimary()
const HOVER_CLOSE_MS = 180
const FLASH_MS = 1600

// THE CARD IS A NOTE IN THE MARGIN where the window has room for one: beside the passage, right of the
// thread's column, over the artifacts rail when that is showing (maintainer 2026-11-18: "floating to the
// right, if there's room for that, as a marginal note. It can go over the top of the artifact right
// sidebar"). The pane's 720 column leaves the rail's 340 at 1440, room for the card; at 1280, and in the
// drawer, the column runs to the window's edge, and the card opens under the passage instead.
const CARD_WIDTH = 300
const MARGIN_GAP = 16
const BELOW_GAP = 6
// The card's first line of words sits this far below its top edge (its 1px border, 10px padding and half
// its 19px line), so in the margin that line is centred on the passage's first line.
const CARD_FIRST_LINE_CENTRE = 20.5

type Placement = "margin" | "below"
function placementIn(root: HTMLElement): Placement {
  if (COARSE) return "below"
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
  const controller = useTranscriptComments()
  const [paintKey] = useState(() => Symbol("transcript-comments"))
  const [selected, setSelected] = useState<Selected | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [draft, setDraft] = useState<Selected | null>(null)
  const [flash, setFlash] = useState<Range | null>(null)
  const ranges = useRef(new Map<string, Range>())
  const draftRange = useRef<Range | null>(null)
  const selectedRange = useRef<Range | null>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const dirty = useRef(false)
  const comments = controller?.comments
  const focus = controller?.focus ?? NO_FOCUS
  const live = Boolean(root && controller && (comments!.length > 0 || draft || flash))

  const paint = useCallback(() => {
    if (!root || !controller) return
    const next = new Map<string, Range>()
    const soft: Range[] = []
    const active: Range[] = []
    for (const comment of controller.comments) {
      const message = messageIn(root, comment.sourceId)
      const range = message && resolveComment(message, comment)
      if (!range) continue
      next.set(comment.id, range)
      ;(comment.id === focus.id ? active : soft).push(range)
    }
    ranges.current = next
    draftRange.current = null
    if (draft) {
      const message = messageIn(root, draft.sourceId)
      const range = message && offsetsToRange(message, draft.start, draft.end)
      if (range) {
        draftRange.current = range
        active.push(range)
      }
    }
    if (flash) active.push(flash)
    paints.set(paintKey, { soft, active })
    repaint()
  }, [root, controller, focus.id, draft, flash, paintKey])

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
      const next = readSelection(root)
      selectedRange.current = next ? window.getSelection()!.getRangeAt(0).cloneRange() : null
      setSelected((was) => (was && next && was.sourceId === next.sourceId && was.start === next.start && was.end === next.end ? was : next))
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
  }, [root, controller])

  const startDraft = useCallback((from: Selected) => {
    setDraft(from)
    setSelected(null)
    controller?.setFocus(NO_FOCUS)
    window.getSelection()?.removeAllRanges()
  }, [controller])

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
    if (!root || !controller) return
    const onKey = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, "comment")) return
      const passage = readSelection(root)
      if (!passage) return
      event.preventDefault()
      event.stopPropagation()
      startDraft(passage)
    }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [root, controller, startDraft])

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
      // A card whose words are being changed keeps the pointer's clicks from opening another.
      if (window.getSelection()?.isCollapsed === false || dirty.current) return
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
  }, [root, setFocus, hasComments, draft, hitTest, cancelClose, scheduleClose])

  // A SCROLL REQUEST: the next/previous arrows, or a quote in a sent bubble.
  const reveal = controller?.reveal
  useEffect(() => {
    if (!reveal || !root) return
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
    elementOf(range?.startContainer ?? null)?.scrollIntoView({ block: "center", behavior: "smooth" })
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
  const open = focus.id && !draft ? controller.comments.find((c) => c.id === focus.id) : undefined
  // A TOUCH SCREEN WRITES IN A SHEET, not a card hung off the passage: a card under the passage went
  // behind the keyboard the moment its box took focus, its 13px box made iOS zoom the page, and its
  // buttons were 26px. Only a TAP opens one there (`pinned`), since a finger has no hover to show one.
  if (COARSE) {
    return (
      <>
        {!controller.selectionBar && <SelectionCommentButton open={Boolean(selected && !selecting && !draft)} anchor={selectedAnchor} onClose={() => setSelected(null)} onStart={() => selected && startDraft(selected)} />}
        {draft && (
          <CommentSheet
            key={`${draft.sourceId}:${draft.start}:${draft.end}`}
            quote={draft.quote}
            saved=""
            onClose={() => setDraft(null)}
            onSave={(text) => controller.add({ sourceId: draft.sourceId, start: draft.start, end: draft.end, quote: draft.quote, text })}
          />
        )}
        {open && focus.pinned && (
          <CommentSheet
            key={open.id}
            quote={open.quote}
            saved={open.text}
            onClose={() => controller.setFocus(NO_FOCUS)}
            onSave={(text) => controller.update(open.id, text)}
            onDelete={() => controller.remove(open.id)}
          />
        )}
      </>
    )
  }
  const placement = placementIn(root)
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
    },
  } as const
  const onDirty = (next: boolean) => {
    dirty.current = next
  }
  return (
    <>
      <SelectionCommentButton open={Boolean(selected && !selecting && !draft)} anchor={selectedAnchor} onClose={() => setSelected(null)} onStart={() => selected && startDraft(selected)} />

      <Popover open={Boolean(draft)} onOpenChange={(next) => { if (!next) setDraft(null) }}>
        <PopoverAnchor virtualRef={draftAnchor} />
        {draft && (
          <PopoverContent {...card} data-comment-editor="">
            <CommentCard
              key={`${draft.sourceId}:${draft.start}:${draft.end}`}
              saved=""
              onDirty={onDirty}
              onSave={(text) => {
                controller.add({ sourceId: draft.sourceId, start: draft.start, end: draft.end, quote: draft.quote, text })
                setDraft(null)
              }}
              onCancel={() => setDraft(null)}
            />
          </PopoverContent>
        )}
      </Popover>

      <Popover open={Boolean(open)} onOpenChange={(next) => { if (!next) controller.setFocus(NO_FOCUS) }}>
        <PopoverAnchor virtualRef={focusAnchor} />
        {open && (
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
        )}
      </Popover>
    </>
  )
}

/** The Comment button over a selection: the desktop's, and a touch screen's wherever no bar above the
 *  prompt box offers one (PhoneCommentsLine). */
function SelectionCommentButton({ open, anchor, onClose, onStart }: {
  open: boolean
  anchor: ReturnType<typeof useRangeAnchor>
  onClose: () => void
  onStart: () => void
}): ReactElement {
  return (
    <Popover open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        side={COARSE ? "bottom" : "top"}
        sideOffset={COARSE ? 12 : 6}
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
          className={`flex items-baseline gap-1.5 rounded-md font-medium text-fg/90 outline-none transition-colors hover:bg-panel-2 focus-visible:bg-panel-2 ${COARSE ? "px-3 py-2 text-[14px]" : "px-2 py-1 text-[12px]"}`}
        >
          {/* On the cap band, by the browser's own reading of the font (the OpsCount idiom), so the
              icon, the word and the smaller ⌘I share one line of ink rather than three box centres. */}
          <span aria-hidden className="relative block h-[1em] w-[1em] shrink-0 self-baseline translate-y-[calc(0.5em_-_0.5cap)]">
            <span className="absolute inset-0 flex items-center justify-center"><MessageSquarePlus className="h-[1.1em] w-[1.1em]" strokeWidth={2} /></span>
          </span>
          Comment
          {!COARSE && <kbd className="ml-1 font-sans text-[10.5px] font-normal text-muted-60">⌘I</kbd>}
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
function CommentSheet({ quote, saved, onSave, onDelete, onClose }: {
  quote: string
  saved: string
  onSave: (text: string) => void
  onDelete?: () => void
  /** The sheet has closed. Unmount it. */
  onClose: () => void
}): ReactElement {
  const dismiss = useBackDismiss(onClose)
  const dirty = useRef(false)
  const isNew = !onDelete
  return (
    <MobileBottomSheet
      title={isNew ? "New comment" : "Comment"}
      onRequestClose={() => { if (!dirty.current) dismiss() }}
      dataAttr="data-comment-sheet"
      scrollKey="comment"
    >
      <div {...{ [COMMENT_UI_ATTR]: "" }}>
        <div className="px-[18px] pb-2 pt-1 text-[16px] font-semibold leading-[22px]">{isNew ? "New comment" : "Comment"}</div>
        <p data-comment-sheet-quote className="mx-[18px] line-clamp-2 border-l-2 border-accent/70 pl-2.5 text-[13.5px] leading-[19px] text-muted">{quote}</p>
        <CommentCard
          touch
          saved={saved}
          onDirty={(next) => { dirty.current = next }}
          onSave={(text) => dismiss(() => onSave(text))}
          onCancel={() => dismiss()}
          onDelete={onDelete && (() => dismiss(onDelete))}
        />
      </div>
    </MobileBottomSheet>
  )
}

// THE TWO ARROWS ARE ONE CONTROL, so they stand closer to each other than to the words either side. A
// 12px chevron paints 6px of its box, so on 20px squares the pair stood 13.00px apart in ink, as far as
// the label stood from the first (13.53) — four marks at one spacing, nothing grouped (scripts/ink-gaps.mjs,
// dsf 4, sans). On 14px squares: 8px between the arrows, 10px from the label, 12px to Discard.
const NAV_ICON = "flex h-5 w-3.5 items-center justify-center rounded text-muted-60 outline-none transition-colors hover:bg-panel-2 hover:text-fg focus-visible:bg-panel-2"

/**
 * THE CARD, one shape for a comment being written and one already left: its words in a box, and a footer
 * band under them. A comment's words are edited by clicking into them, with no Edit button (maintainer
 * 2026-11-18: "You should just be able to click into the box and start editing"), so the band holds
 * Delete until the words change, and Cancel and Save once they have.
 */
function CommentCard({ saved, onSave, onCancel, onDelete, onDirty, onEngage, touch = false }: {
  /** Drawn in a touch screen's sheet (CommentSheet): 16px words in a box, and the sheet's 46px buttons. */
  touch?: boolean
  /** The words as they stand, "" for a new comment. */
  saved: string
  onSave: (text: string) => void
  onCancel: () => void
  /** Absent for a new comment, which has nothing to delete. */
  onDelete?: () => void
  onDirty: (dirty: boolean) => void
  onEngage?: () => void
}): ReactElement {
  const isNew = !onDelete
  const [value, setValue] = useState(saved)
  const text = value.trim()
  const changed = text !== saved.trim()
  useEffect(() => {
    onDirty(changed)
    return () => onDirty(false)
  }, [changed, onDirty])
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = "0px"
    el.style.height = `${Math.min(el.scrollHeight, touch ? 160 : 220)}px`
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
    if (text && changed) onSave(text)
  }
  const textarea = (className: string) => (
    <textarea
      ref={ref}
      value={value}
      rows={1}
      aria-label={isNew ? "Comment on this passage" : "Comment"}
      placeholder={isNew ? "Comment on this passage…" : undefined}
      data-1p-ignore
      onFocus={onEngage}
      onChange={(event) => setValue(event.target.value)}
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
          {onDelete && (
            <button type="button" data-comment-delete onClick={onDelete} className={`${SHEET_BUTTON} -ml-2.5 px-2.5 font-medium text-danger active:bg-hover focus-visible:bg-hover`}>
              Delete
            </button>
          )}
          <button type="button" onClick={onCancel} className={`${SHEET_BUTTON} ${SHEET_BUTTON_QUIET} ml-auto font-medium`}>
            Cancel
          </button>
          <button type="button" data-comment-save disabled={!text || !changed} onClick={save} className={`${SHEET_BUTTON} ${SHEET_BUTTON_SOLID} px-5 disabled:opacity-35`}>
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
          right, where a comment box's submit is and where typing ends (maintainer 2026-11-16, picked from
          a mockup over the cards' left-aligned rule; the comment's own card took the same band 2026-11-18). */}
      <div className="-mx-3 -mb-2.5 mt-2.5 flex items-center justify-end gap-1 rounded-b-[7px] border-t border-border bg-fg/[0.03] px-3 py-[7px]">
        {isNew || changed ? (
          <>
            <button type="button" onClick={onCancel} className={GHOST_BUTTON}>
              Cancel
            </button>
            <button
              type="button"
              disabled={!text || !changed}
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

const GHOST_BUTTON = "rounded-md px-2 py-1 text-[12px] text-muted outline-none transition-colors hover:bg-panel-2 hover:text-fg focus-visible:bg-panel-2"

// ── the count, on the line above the prompt box ────────────────────────────────────────────────────────
// What the human has outstanding sits on the left of that line, the agent's live work on the right
// (QueueOpsSummary). Pending comments are easy to forget — they are not in the prompt box, and they wait
// silently until the next send — so the count stays in sight wherever the box is.

export function PendingCommentsCount(): ReactElement | null {
  const controller = useTranscriptComments()
  const [confirming, setConfirming] = useState(false)
  const n = controller?.comments.length ?? 0
  useEffect(() => {
    if (n === 0) setConfirming(false)
  }, [n])
  if (!controller || n === 0) return null
  return (
    <span data-pending-comments={n} className="mr-auto flex min-w-0 items-baseline text-[11.5px] text-attention">
      <button
        type="button"
        onClick={() => controller.nav(1)}
        onMouseDown={(event) => event.preventDefault()}
        className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 outline-none transition-colors hover:bg-panel-2 focus-visible:ring-1 focus-visible:ring-focus-ink-60"
      >
        {/* On the cap band, as the counts beside it are (QueueOpsSummary's OpsCount). */}
        <span aria-hidden className="relative block h-[1em] w-[1em] shrink-0 self-baseline translate-y-[calc(0.5em_-_0.5cap)]">
          <span className="absolute inset-0 flex items-center justify-center"><MessageSquare className="h-[1em] w-[1em]" strokeWidth={2.2} /></span>
        </span>
        <span><span className="font-medium tabular-nums">{n}</span> comment{n === 1 ? "" : "s"}</span>
      </button>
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
          <button type="button" title="Previous comment" aria-label="Previous comment" onMouseDown={(event) => event.preventDefault()} onClick={() => controller.nav(-1)} className={NAV_ICON}>
            <ChevronUp size={12} strokeWidth={2} />
          </button>
          <button type="button" title="Next comment" aria-label="Next comment" onMouseDown={(event) => event.preventDefault()} onClick={() => controller.nav(1)} className={NAV_ICON}>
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

// ── the phone's line above the prompt box ──────────────────────────────────────────────────────────────
// What the phone bar shows for comments (ThreadComposerBox). A touch screen gets thumb-sized controls: the
// Comment button for a selected passage, at the thumb and clear of the browser's own menu over the
// selection and its handles; and the pending comments as one pill that opens them all in a list, in place
// of the desktop line's 20×14 arrows and 20px Discard. A mouse at phone width keeps the desktop line.

export function PhoneCommentsLine(): ReactElement | null {
  const controller = useTranscriptComments()
  const overlay = useContext(TranscriptOverlayContext)
  const [listOpen, setListOpen] = useState(false)
  const mount = controller?.mountSelectionBar
  useEffect(() => (COARSE && mount && overlay ? mount() : undefined), [mount, overlay])
  const n = controller?.comments.length ?? 0
  const selection = usePresence(COARSE && overlay && controller?.selectionReady ? ["selection"] : [], (key) => key)
  // The pill keeps its last count while it leaves, rather than reading "0 comments" on its way out.
  const lastCount = useRef(n)
  if (n > 0) lastCount.current = n
  const pending = usePresence(COARSE && n > 0 ? ["pending"] : [], (key) => key)
  if (!controller) return null
  if (!COARSE) {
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
          and the jump did nothing (2026-12-01). */}
      {overlay && selection.entries.map(({ key, phase }) => createPortal(
        <CommentActionFrame key={key} phase={phase} onSettled={() => selection.settle(key)} className="flex gap-2 self-stretch" data-comment-selection-bar="">
          <button
            type="button"
            data-comment-selection
            // ON THE PRESS, as the button over the selection does: the selection must still be there when
            // it is read, and the tap that ends on this button can clear it first.
            onPointerDown={(event) => {
              event.preventDefault()
              controller.commentOnSelection()
            }}
            onClick={(event) => {
              if (event.detail === 0) controller.commentOnSelection()
            }}
            className={`${SHEET_BUTTON} flex-1 gap-2 rounded-full bg-fg text-bg shadow-lg shadow-shadow-ink/30 active:opacity-90`}
          >
            <MessageSquarePlus size={18} strokeWidth={2} aria-hidden />
            Comment
          </button>
          <button
            type="button"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => window.getSelection()?.removeAllRanges()}
            className={`${SHEET_BUTTON} rounded-full border border-border-strong bg-elevated px-[18px] font-medium text-fg/80 shadow-lg shadow-shadow-ink/30 active:bg-panel-2`}
          >
            Cancel
          </button>
        </CommentActionFrame>,
        overlay,
        key,
      ))}
      {pending.entries.map(({ key, phase }) => (
        <CommentActionFrame key={key} phase={phase} onSettled={() => pending.settle(key)} className="mb-2 flex items-center gap-2 px-2.5">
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
          <span className="min-w-0 truncate text-[12.5px] text-muted">Sent with your next message</span>
        </CommentActionFrame>
      ))}
      {listOpen && <PendingCommentsSheet onClose={() => setListOpen(false)} />}
    </>
  )
}

/** One of the phone's comment actions in the frame that brings it in and takes it out (styles.css
 *  `.comment-action`). Settled when its OWN transitions finish, read off the animations rather than a
 *  `transitionend` and a timer, and at once when there are none, which is what reduced motion leaves: the
 *  same reading as a question's follow-up row (RegisteredQuestionCards FollowUpRow). */
function CommentActionFrame({ phase, onSettled, className, children, ...rest }: {
  phase: PresencePhase
  onSettled: () => void
  className: string
  children: ReactNode
  "data-comment-selection-bar"?: string
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  const settled = useRef(onSettled)
  settled.current = onSettled
  useEffect(() => {
    const el = ref.current
    if (phase === "static" || !el) return
    let current = true
    const running = typeof el.getAnimations === "function" ? el.getAnimations() : []
    void Promise.all(running.map((animation) => animation.finished)).then(
      () => current && settled.current(),
      () => {},
    )
    return () => {
      current = false
    }
  }, [phase])
  return (
    <div ref={ref} {...rest} data-comment-action={phase} aria-hidden={phase === "leaving" || undefined} className={`comment-action ${className}`}>
      {children}
    </div>
  )
}

/** Every pending comment, in transcript order: a tap opens one in its own sheet, the bin deletes it, and
 *  Discard all asks once before it clears them. */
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
      title="Pending comments"
      onRequestClose={() => dismiss()}
      dataAttr="data-pending-comments-sheet"
      scrollKey="pending-comments"
      footer={
        <div className="flex shrink-0 items-center gap-2.5 px-[18px] pt-3.5">
          {confirming ? (
            <>
              <span className="min-w-0 flex-1 text-[15px]">Discard {n === 1 ? "this comment" : `all ${n} comments`}?</span>
              <button type="button" onClick={() => setConfirming(false)} className={`${SHEET_BUTTON} ${SHEET_BUTTON_QUIET} font-medium`}>Keep</button>
              <button type="button" data-discard-comments onClick={() => dismiss(() => controller.clear())} className={`${SHEET_BUTTON} bg-danger px-5 text-white active:opacity-90`}>Discard</button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => setConfirming(true)} className={`${SHEET_BUTTON} -ml-3 gap-2 px-2.5 font-medium text-danger active:bg-hover`}>
                <Trash2 size={17} aria-hidden />
                Discard all
              </button>
              <button type="button" onClick={() => dismiss()} className={`${SHEET_BUTTON} ml-auto border border-border-strong px-5 font-medium text-fg active:bg-hover`}>Done</button>
            </>
          )}
        </div>
      }
    >
      <div className="px-[18px] pb-2.5 pt-1 text-[16px] font-semibold leading-[22px]">{n === 1 ? "1 pending comment" : `${n} pending comments`}</div>
      <ul>
        {controller.comments.map((comment) => (
          <li key={comment.id} className="flex items-start border-t border-border">
            <button
              type="button"
              data-pending-comment={comment.id}
              onClick={() => dismiss(() => controller.show(comment.id))}
              className="min-h-[60px] min-w-0 flex-1 py-3 pl-[18px] pr-1 text-left outline-none active:bg-hover"
            >
              <span className="line-clamp-1 border-l-2 border-accent/70 pl-2 text-[13px] leading-[18px] text-muted">{comment.quote}</span>
              <span className="mt-1 line-clamp-3 block whitespace-pre-wrap text-[15px] leading-[21px] text-fg">{comment.text}</span>
            </button>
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
// still draws it. The bubble is the one LIGHT surface in the transcript, so the tints are `bg/…`, as the
// ⌘I chips in it are (ChatView SentContextBody).

export function SentCommentsList({ items, divided }: { items: readonly SentComment[]; divided: boolean }): ReactElement {
  const controller = useTranscriptComments()
  return (
    <div data-sent-comments={items.length} className={`flex flex-col gap-2.5 whitespace-normal ${divided ? "mt-2.5 border-t border-bg/15 pt-2.5" : ""}`}>
      {items.map((item, i) => (
        <div key={i}>
          <button
            type="button"
            title={controller ? "Show this passage" : undefined}
            disabled={!controller}
            onClick={(event) => {
              event.stopPropagation()
              controller?.revealQuote(item.quote)
            }}
            onKeyDown={(event) => event.stopPropagation()}
            className="line-clamp-2 block border-l-2 border-bg/25 pl-2 text-left text-[12px] leading-[17px] text-user-bubble-fg/60 outline-none transition-colors enabled:hover:border-bg/50 enabled:hover:text-user-bubble-fg/85 focus-visible:border-bg/60"
          >
            {item.quote}
          </button>
          <p className="mt-1 whitespace-pre-wrap">{item.text}</p>
        </div>
      ))}
    </div>
  )
}

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowUp, Check, ChevronLeft, MessageSquare, MessageSquarePlus, Trash2 } from "lucide-react"
import { backendFollowUps } from "@frizz/shared"
import { useLiveLocalFile, useThreadSnapshot } from "../hooks.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { boxKey, shouldSubmitStagedEnter } from "../lib/composerKeyboard.ts"
import { contextDisplayPath } from "../lib/composerContext.ts"
import { localFileUrl } from "../lib/consoleProjects.ts"
import { draftKey, draftStore, mergeIntoDraft, useDraft, useProjectDir } from "../lib/drafts.ts"
import { useEagerFollowUp } from "../lib/eagerComposerSubmission.ts"
import { noteFailedDraftOrigin, takeSupersededFailure } from "../lib/failedDelivery.ts"
import { setTabIcon } from "../lib/faviconBadge.ts"
import { LOCAL_FILE_POLL_MS, localFileQuery } from "../lib/localFileQuery.ts"
import { isLocalHtmlFile } from "../lib/markdownTargets.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { fieldCommentId, placeOf, readFromPage, type FromPage, type PagePlace, type Rect, type ToPage } from "../lib/pageFeedback.ts"
import { useKeyboardInset, useUndoKeyboardPan } from "../lib/keyboardInset.ts"
import { basename } from "../lib/paths.ts"
import { useSendMode } from "../lib/sendMode.ts"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { appPushedCurrentEntry } from "../lib/router.ts"
import { isPlainLeftClick, standaloneThreadHref } from "../lib/standaloneThreadRoute.ts"
import { fitTextareaHeight } from "../lib/textareaHeight.ts"
import { useTouchPrimary } from "../lib/touch.ts"
import { buildMessageWithComments, inTranscriptOrder, pageSourceId, parseStoredComments, serializeStoredComments, type PageAnchor, type TranscriptComment } from "../lib/transcriptComments.ts"
import { NO_AUTOFILL } from "../lib/autofill.ts"
import { BoxSpinner } from "./BoxSpinner.tsx"
import { MobileBottomSheet } from "./MobileBottomSheet.tsx"
import { CommentCard, CommentSheet, newCommentId, PhoneSelectionBar, SelectionCommentButton, type Subject } from "./TranscriptComments.tsx"
import { DrawerStack } from "./DrawerStack.tsx"
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "./ui/Popover.tsx"

// AN AGENT'S HTML PAGE (maintainer 2026-12-22, who picked a tab of its own over a column beside the thread; a phone
// opens it in place, lib/pageRoute.ts openPageInPlace): the page at the full width of the window, followed as the
// worker rewrites it.
//
// IT TAKES COMMENTS WHERE ITS AGENT ASKED FOR THEM (the maintainer's call too, the same day), with
// `<meta name="frizz-comments" content="on">` or a box marked on it. Then there is one bar under it: a passage is
// selected or an element pointed at, a comment written on it, a feedback box filled in, and Send takes all of it to
// the thread as one message, with the bar's note on top. Any other page has nothing of ours around it, except on a
// phone, where the page took the thread's place and the bar holds the way back.
//
// NOTHING HERE IS A SECOND COMMENT SYSTEM. What is left on the page joins the thread's own pending comments
// (lib/transcriptComments.ts), so the thread's prompt box counts them and its send carries them too, and a
// phone and a desktop with the page open show the same ones. The cards are the transcript's.
//
// THE PAGE IS IN A SANDBOXED FRAME this origin cannot read (server local-file.ts HTML_FEEDBACK_CSP), so a script
// the server appends to it (page-bridge.ts) says what is selected and where things stand, over one port. The
// bar and the cards are drawn out here, over the frame, and only they can send anything.

type Page = TranscriptComment & { page: PageAnchor }
interface Frame { key: number; src: string }

const NEW_COMMENT: Record<"text" | "element", Subject | undefined> = {
  text: undefined,
  element: { placeholder: "Comment on this element…", label: "Comment on this element" },
}

export function PageFeedbackPage({ slug, path }: { slug: string; path: string }): ReactElement {
  const thread = useThreadSnapshot(slug)
  const projectDir = useProjectDir()
  const coarse = useTouchPrimary()
  const key = draftKey.comments(projectDir, slug)
  const [raw] = useDraft(key)
  const comments = useMemo(() => inTranscriptOrder(parseStoredComments(raw).filter((c) => c.page?.path === path), []) as Page[], [raw, path])
  const write = useCallback((change: (list: TranscriptComment[]) => TranscriptComment[]) => {
    const was = draftStore.get(key)
    const next = serializeStoredComments(change(parseStoredComments(was)))
    if (next !== was) draftStore.set(key, next)
  }, [key])

  const [draft, setDraft] = useState<PagePlace | null>(null)
  const [focus, setFocus] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [selected, setSelected] = useState<PagePlace | null>(null)
  // Null until the page has said. Comments already waiting on one stay in reach, whatever its rewrite asks for.
  const [asks, setAsks] = useState<boolean | null>(null)
  const takes = comments.length > 0 || asks
  const phone = useIsMobile()
  const dirty = useRef(false)
  const rects = useRef<{ draft: Rect | null; focus: Rect | null; selection: Rect | null }>({ draft: null, focus: null, selection: null })

  useEffect(() => () => setTabIcon(null), [])
  const { frames, post, mount, failed } = usePageFrames(path, comments, (message) => {
    switch (message.type) {
      case "ready":
        document.title = message.title || basename(path)
        setTabIcon(message.icon)
        return setAsks(message.asks)
      case "asks":
        return setAsks(true)
      case "press":
        // The frame has the pointer, so no press inside it reaches this document: a card whose words are as
        // they were closes on one, and one being changed stays, as the transcript's cards do.
        if (dirty.current) return
        setDraft(null)
        setFocus(null)
        return
      case "escape":
        if (draft || focus) return
        return setPicking(false)
      case "selection":
        rects.current.selection = message.rect
        return setSelected(message.anchor)
      case "comment":
      case "pick":
        if (dirty.current || !takes) return
        return startDraft(message.anchor, message.rect)
      case "hit":
        if (dirty.current) return
        setDraft(null)
        return setFocus(message.id)
      case "rects":
        rects.current = { draft: message.draft ?? rects.current.draft, focus: message.focus, selection: message.selection }
        return
      case "field": {
        boxes.current.set(message.name, message.state)
        // A page can say its box changed whenever it likes. Until somebody has touched this tab, nobody typed it.
        if (message.value !== null && navigator.userActivation?.hasBeenActive === false) return
        const id = fieldCommentId(path, message.name)
        const page: PageAnchor = { path, file: contextDisplayPath(path, projectDir), kind: "field", selector: `[data-feedback="${CSS.escape(message.name)}"]`, field: message.name, state: message.state }
        return write((list) => {
          const rest = list.filter((c) => c.id !== id)
          if (message.value === null) return rest
          const comment: Page = { id, sourceId: pageSourceId(path), start: message.start, end: message.start + 1, quote: message.label, text: message.value, page }
          const at = list.findIndex((c) => c.id === id)
          return at < 0 ? [...list, comment] : list.map((c) => (c.id === id ? comment : c))
        })
      }
    }
  })

  function startDraft(place: PagePlace, rect: Rect | null) {
    rects.current.draft = rect
    setSelected(null)
    setFocus(null)
    setDraft(place)
    post({ type: "clear-selection" })
  }
  const add = (place: PagePlace, text: string) => {
    const { quote, start, end, ...rest } = place
    write((list) => [...list, { id: newCommentId(), sourceId: pageSourceId(path), start, end, quote, text, page: { path, file: contextDisplayPath(path, projectDir), ...rest } }])
  }
  const remove = (comment: Page) => {
    if (comment.page.field) post({ type: "reset-field", name: comment.page.field })
    write((list) => list.filter((c) => c.id !== comment.id))
    setFocus((id) => (id === comment.id ? null : id))
  }
  const show = (comment: Page) => {
    post({ type: "reveal", id: comment.id })
    setDraft(null)
    setFocus(comment.id)
  }

  // What each box holds as far as the page knows. A box filled in on another device, or in another tab, says
  // something else here, and is put into the page.
  const boxes = useRef(new Map<string, string>())
  useEffect(() => {
    const elsewhere = comments.filter((c) => c.page.field && c.page.state && boxes.current.get(c.page.field) !== c.page.state)
    if (!elsewhere.length) return
    for (const c of elsewhere) boxes.current.set(c.page.field!, c.page.state!)
    post({ type: "restore", fields: Object.fromEntries(elsewhere.map((c) => [c.page.field, c.page.state])), scroll: null })
  }, [post, comments])
  useEffect(() => {
    post({ type: "state", comments: comments.map((c) => ({ id: c.id, anchor: placeOf(c) })), draft, focus, picking: picking && takes === true, takes: takes === true })
  }, [post, comments, draft, focus, picking, takes])
  useEffect(() => {
    if (!picking) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setPicking(false)
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [picking])

  // A feedback box is edited in the box, so pointing at its comment lights the box and opens no card.
  const open = focus && !draft ? comments.find((c) => c.id === focus && c.page.kind !== "field") : undefined
  const anchorOf = useFrameAnchors(rects)
  const card = {
    side: "bottom", align: "start", sideOffset: 8, updatePositionStrategy: "always",
    className: "w-[min(300px,calc(100vw-24px))] px-3 py-2.5",
    onCloseAutoFocus: (event: Event) => event.preventDefault(),
    onInteractOutside: (event: Event) => {
      if (dirty.current) event.preventDefault()
    },
  } as const
  const onDirty = useCallback((next: boolean) => { dirty.current = next }, [])

  // A phone's keyboard covers the bottom of the page rather than shrinking it: the bar rises onto it. Under a sheet
  // the bar is out of sight and the page stays as it is, so nothing in it moves for a keyboard it never sees. The
  // keyboard covers the home bar too, so on it the bar keeps 8px and not the home bar's inset.
  const rootRef = useRef<HTMLDivElement>(null)
  const keyboard = useKeyboardInset(rootRef, coarse)
  useUndoKeyboardPan(rootRef, coarse, "textarea, input, iframe")
  useSteadyZoom(coarse)
  const sheet = coarse && Boolean(draft || open)
  // The sheet stands on the window's foot, and the page ends above the bar.
  const covered = useCallback((height: number) => {
    const root = rootRef.current
    const page = root?.firstElementChild
    if (!root || !page) return
    const bar = root.getBoundingClientRect().bottom - page.getBoundingClientRect().bottom
    post({ type: "covered", height: Math.max(0, Math.round(height - bar)) })
  }, [post])

  return (
    <div className="fixed inset-0">
      <div ref={rootRef} data-page-feedback={path} className="flex h-full flex-col bg-bg" style={keyboard && !sheet ? { paddingBottom: `calc(${keyboard}px + 8px - ${BAR_FOOT})` } : undefined}>
        <div className="relative min-h-0 flex-1">
          {failed ? (
            <p className="absolute inset-0 flex items-center justify-center px-6 text-center text-[13px] text-muted">This page was moved or deleted.</p>
          ) : frames.map((frame, i) => (
            // A rewritten page loads behind the one being read, and takes its place once it is ready.
            <FramedPage key={frame.key} frame={frame} title={basename(path)} hidden={i > 0} mount={mount} />
          ))}
          {/* As over a phone thread's transcript: one floated by the selection would sit under the browser's own
              menu over it. */}
          {coarse && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col p-4 [&>*]:pointer-events-auto">
              <PhoneSelectionBar
                ready={Boolean(selected && !draft && takes)}
                hold={() => {
                  const rect = rects.current.selection
                  return selected && (() => startDraft(selected, rect))
                }}
                onCancel={() => post({ type: "clear-selection" })}
              />
            </div>
          )}
        </div>
        {(takes || phone) && <PageBar
          takes={takes}
          slug={slug}
          path={path}
          comments={comments}
          picking={picking}
          onComment={(held) => {
            if (held) startDraft(held, rects.current.selection)
            else {
              setDraft(null)
              setFocus(null)
              setPicking((on) => !on)
            }
          }}
          selected={selected}
          onShow={show}
          onRemove={remove}
          write={write}
        />}

        {!coarse && <SelectionCommentButton open={Boolean(selected && !draft && takes)} anchor={anchorOf.selection} onClose={() => setSelected(null)} onStart={() => selected && startDraft(selected, rects.current.selection)} />}

        {coarse ? (
          <>
            <SheetPresence>
              {draft && <CommentSheet key={`${draft.selector}:${draft.start}`} quote={draft.quote || `<${draft.tag}>`} subject={NEW_COMMENT[draft.kind as "text" | "element"]} saved="" onHeight={covered} onClose={() => setDraft(null)} onSave={(text) => add(draft, text)} />}
            </SheetPresence>
            <SheetPresence>
              {open && <CommentSheet key={open.id} quote={open.quote || `<${open.page.tag}>`} saved={open.text} onHeight={covered} onClose={() => setFocus(null)} onSave={(text) => write((list) => list.map((c) => (c.id === open.id ? { ...c, text } : c)))} onDelete={() => remove(open)} />}
            </SheetPresence>
          </>
        ) : (
          <>
            {draft && (
              <Popover open onOpenChange={(next) => { if (!next) setDraft(null) }}>
                <PopoverAnchor virtualRef={anchorOf.draft} />
                <PopoverContent {...card} data-comment-editor="">
                  <CommentCard
                    key={`${draft.selector}:${draft.start}`}
                    saved=""
                    subject={NEW_COMMENT[draft.kind as "text" | "element"]}
                    onDirty={onDirty}
                    onSave={(text) => {
                      add(draft, text)
                      setDraft(null)
                    }}
                    onCancel={() => setDraft(null)}
                  />
                </PopoverContent>
              </Popover>
            )}
            {open && (
              <Popover open onOpenChange={(next) => { if (!next) setFocus(null) }}>
                <PopoverAnchor virtualRef={anchorOf.focus} />
                <PopoverContent {...card} data-comment-popover={open.id} onOpenAutoFocus={(event) => event.preventDefault()}>
                  <CommentCard
                    key={open.id}
                    saved={open.text}
                    onDirty={onDirty}
                    onSave={(text) => {
                      write((list) => list.map((c) => (c.id === open.id ? { ...c, text } : c)))
                      setFocus(null)
                    }}
                    onCancel={() => setFocus(null)}
                    onDelete={() => remove(open)}
                  />
                </PopoverContent>
              </Popover>
            )}
          </>
        )}
      </div>
      <DrawerStack machineOnly />
    </div>
  )
}

/** What the bar keeps under its controls with no keyboard up: 8px, or a phone's home bar. */
const BAR_FOOT = "max(8px, env(safe-area-inset-bottom))"

/** iOS zooms the whole page into a field whose type is under 16px, which a page's own boxes often are, and leaves it
 *  zoomed with the bar off the screen. A cap on the scale stops that, and iOS alone still lets a pinch past one, so
 *  no other browser is given it. It adds and takes back only its own word of the tag, which index.html also writes
 *  as a phone turns. */
function useSteadyZoom(enabled: boolean): void {
  useEffect(() => {
    const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
    if (!enabled || !viewport || !CSS.supports("-webkit-touch-callout", "none")) return
    const cap = ", maximum-scale=1"
    viewport.content += cap
    return () => { viewport.content = viewport.content.replace(cap, "") }
  }, [enabled])
}

function FramedPage({ frame, title, hidden, mount }: { frame: Frame; title: string; hidden: boolean; mount: (key: number, element: HTMLIFrameElement | null) => void }): ReactElement {
  const ref = useRef<HTMLIFrameElement>(null)
  // An effect, not a ref callback: one written inline is called with null on every render, which closes the port.
  useLayoutEffect(() => {
    mount(frame.key, ref.current)
    return () => mount(frame.key, null)
  }, [mount, frame.key])
  return (
    <iframe
      ref={ref}
      src={frame.src}
      title={title}
      // The response's own CSP sandboxes it already; said here too, so a page is never framed without one.
      sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads"
      allow="clipboard-write *; fullscreen *"
      // A page that sets no background stands on the browser's own canvas, as in a tab of its own.
      style={{ colorScheme: "light dark", background: "Canvas" }}
      className={`absolute inset-0 h-full w-full border-0 ${hidden ? "invisible" : ""}`}
    />
  )
}

/**
 * The frame the page is in, and the port into it. The worker rewriting the file is a new frame loaded BEHIND the
 * one being read, which takes over once its script has answered (and the reader is not typing in a box of the
 * page) and has their scroll and typed feedback back: a new `src` on the same frame would blank the page, and leave a history entry for every rewrite.
 */
function usePageFrames(path: string, comments: readonly Page[], onMessage: (message: FromPage) => void) {
  const live = useLiveLocalFile(path)
  const html = isLocalHtmlFile(path)
  const file = useQuery({ ...localFileQuery(path), enabled: html, refetchInterval: live ? false : LOCAL_FILE_POLL_MS })
  // Every frame after the first opens where the one before it was in the page.
  const hash = useRef(location.hash)
  const frameOf = useCallback((key: number): Frame => ({ key, src: `${localFileUrl(path)}&feedback=1${hash.current}` }), [path])
  const [frames, setFrames] = useState<Frame[]>(() => [frameOf(0)])
  const revision = file.data?.modifiedAt
  const seen = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (revision === undefined || revision === seen.current) return
    const first = seen.current === undefined
    seen.current = revision
    // The first read only says which version the frame already loading is.
    if (!first) setFrames((list) => [list[0], frameOf((list.at(-1)?.key ?? 0) + 1)])
  }, [revision, frameOf])

  const elements = useRef(new Map<number, HTMLIFrameElement>())
  const ports = useRef(new Map<number, MessagePort>())
  const scroll = useRef<{ x: number; y: number } | null>(null)
  const handle = useRef(onMessage)
  handle.current = onMessage
  const pending = useRef(comments)
  pending.current = comments
  const [current, setCurrent] = useState<number | null>(null)
  const shown = useRef<number | null>(null)
  // The frame that has loaded and is waiting, and whether the reader's caret is in a box of the one it replaces:
  // taking over then would drop the caret mid-word.
  const ready = useRef<{ key: number; title: string; icon: string | null; asks: boolean } | null>(null)
  const typing = useRef(false)
  const takeOver = useRef(() => {
    const next = ready.current
    const port = next && ports.current.get(next.key)
    ready.current = null
    if (!next || !port) return
    const fields = Object.fromEntries(pending.current.flatMap((c) => (c.page.field && c.page.state ? [[c.page.field, c.page.state]] : [])))
    port.postMessage({ type: "restore", fields, scroll: scroll.current } satisfies ToPage)
    shown.current = next.key
    setFrames((list) => list.filter((frame) => frame.key >= next.key))
    setCurrent(next.key)
    handle.current({ type: "ready", ...next })
  })

  useEffect(() => {
    const onHello = (event: MessageEvent) => {
      if ((event.data as { frizz?: unknown } | null)?.frizz !== "page-hello") return
      const key = [...elements.current].find(([, element]) => element.contentWindow === event.source)?.[0]
      // Once per frame: a page that has navigated itself somewhere else gets no port to this thread's comments.
      if (key === undefined || ports.current.has(key)) return
      const { port1, port2 } = new MessageChannel()
      ports.current.set(key, port1)
      port1.onmessage = (e) => {
        const message = readFromPage(e.data)
        if (!message) return
        if (message.type === "ready") {
          ready.current = { key, title: message.title, icon: message.icon, asks: message.asks }
          return typing.current ? undefined : takeOver.current()
        }
        if (message.type === "leaving") {
          // Its caret went with it, and what was selected.
          if (key === shown.current) {
            typing.current = false
            handle.current({ type: "selection", anchor: null, rect: null })
          }
          if (ready.current?.key === key) ready.current = null
          return setFrames((list) => list.some((frame) => frame.key === key) ? [...list.filter((frame) => frame.key < key), frameOf(list.at(-1)!.key + 1)] : list)
        }
        // The frame loading behind the one being read says nothing yet but that it is ready, and what it asks for.
        if (message.type === "asks" && ready.current?.key === key) ready.current.asks = true
        if (key !== shown.current) return
        if (message.type === "scroll") scroll.current = { x: message.x, y: message.y }
        else if (message.type === "hash") hash.current = message.hash
        else if (message.type === "typing") {
          typing.current = message.on
          if (!message.on && ready.current) takeOver.current()
        } else handle.current(message)
      }
      ;(event.source as Window).postMessage({ frizz: "page-port" }, "*", [port2])
    }
    window.addEventListener("message", onHello)
    return () => window.removeEventListener("message", onHello)
  }, [frameOf])

  const post = useCallback((message: ToPage) => {
    if (current !== null) ports.current.get(current)?.postMessage(message)
  }, [current])
  const mount = useCallback((key: number, element: HTMLIFrameElement | null) => {
    if (element) elements.current.set(key, element)
    else {
      elements.current.delete(key)
      ports.current.get(key)?.close()
      ports.current.delete(key)
    }
  }, [])
  return { frames, post, mount, failed: !html || (file.isError && !file.data) }
}

/** Virtual anchors for the cards: a place in the frame, as the page last reported it, on this document's pixels. */
function useFrameAnchors(rects: { readonly current: { draft: Rect | null; focus: Rect | null; selection: Rect | null } }) {
  const [anchors] = useState(() => {
    const at = (which: "draft" | "focus" | "selection") => ({
      current: {
        getBoundingClientRect: () => {
          const rect = rects.current[which]
          // The frame fills the window from its corner, so the page's viewport is this one's.
          return rect ? new DOMRect(rect.x, rect.y, rect.width, rect.height) : new DOMRect()
        },
        contextElement: undefined,
      },
    })
    return { draft: at("draft"), focus: at("focus"), selection: at("selection") }
  })
  return anchors
}

// ── the bar ─────────────────────────────────────────────────────────────────────────────────────────────
// The thread it answers to, and on a page that takes comments: Comment, what is waiting to go, a note, and Send,
// every one of them grayed while it has nothing to do.

const SENT_MS = 2000
// A label's box is its capitals, so centering it beside an icon, or in a fill, centers what the eye reads. By its
// line box the words sat 0.4 to 0.9px high (ink-align, sans, 2026-12-22). A browser without `text-box` keeps that.
const BAR_LABEL = "[text-box:trim-both_cap_alphabetic]"
const BAR_BUTTON = "flex shrink-0 items-center justify-center gap-1.5 rounded-lg outline-none transition-colors focus-visible:ring-1 focus-visible:ring-focus-ink-60 disabled:opacity-40"

function PageBar({ slug, path, takes, comments, picking, selected, onComment, onShow, onRemove, write }: {
  slug: string
  path: string
  /** Whether the page takes comments, null until it has said: without them the bar is a phone's way back. */
  takes: boolean | null
  comments: readonly Page[]
  picking: boolean
  selected: PagePlace | null
  /** Start a comment on the passage held, or with none point at an element (and again to stop). */
  onComment: (held: PagePlace | null) => void
  onShow: (comment: Page) => void
  onRemove: (comment: Page) => void
  write: (change: (list: TranscriptComment[]) => TranscriptComment[]) => void
}): ReactElement {
  const thread = useThreadSnapshot(slug)
  const phone = useIsMobile()
  const coarse = useTouchPrimary()
  const noteKey = draftKey.pageNote(useProjectDir(), slug, path)
  const [note, setNote] = useDraft(noteKey)
  const [listOpen, setListOpen] = useState(false)
  // Said on the button itself, for a moment: a toast would stand on top of it.
  const [sent, setSent] = useState(false)
  useEffect(() => {
    if (!sent) return
    const timer = setTimeout(() => setSent(false), SENT_MS)
    return () => clearTimeout(timer)
  }, [sent])
  const followUp = useEagerFollowUp(slug)
  const pickedMode = useSendMode()
  const running = thread?.runtime === "running"
  const n = comments.length
  const empty = n === 0 && !note.trim()
  // Read on the press: on a touch screen the tap that ends on Comment can clear the selection first.
  const held = useRef<PagePlace | null>(null)

  const noteRef = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    if (noteRef.current) fitTextareaHeight(noteRef.current, (collapsed) => Math.min(collapsed.scrollHeight, 140))
  }, [note, phone, takes])
  useEffect(() => {
    if (n === 0) setListOpen(false)
  }, [n])

  const send = () => {
    const outgoing = buildMessageWithComments(note.trim(), comments)
    if (!outgoing) return
    const taken = [...comments]
    const ids = new Set(taken.map((c) => c.id))
    write((list) => list.filter((c) => !ids.has(c.id)))
    setNote("")
    setListOpen(false)
    setSent(true)
    // As the thread's own prompt box sends: steered into a running turn, or kept behind it where that is the
    // operator's choice or the backend's only way (ThreadComposerBox).
    const queue = pickedMode === "queue" || !backendFollowUps(thread?.backend).steer
    followUp.submit(outgoing, {
      ...(queue && running ? { hold: true } : {}),
      supersedes: takeSupersededFailure(noteKey, outgoing),
      onRollback: (failure) => {
        setSent(false)
        mergeIntoDraft(noteKey, note)
        write((list) => [...taken.filter((c) => !list.some((kept) => kept.id === c.id)), ...list])
        noteFailedDraftOrigin(noteKey, { ...failure, text: note })
      },
    })
  }

  const size = coarse ? "h-10" : "h-8"
  const named = !phone || takes === false
  const count = (
    <button type="button" data-page-comments={n} disabled={n === 0} aria-label={`${n} comment${n === 1 ? "" : "s"}`} onClick={coarse ? () => setListOpen(true) : undefined} className={`${BAR_BUTTON} ${size} ${coarse ? "min-w-10 text-[14px]" : "min-w-8 text-[12.5px]"} px-2 ${n > 0 ? "text-attention hover:bg-hover" : "text-muted-60"}`}>
      <MessageSquare size={coarse ? 16 : 14} strokeWidth={2.1} aria-hidden />
      <span className={`${BAR_LABEL} font-medium tabular-nums`}>{n}</span>
    </button>
  )
  return (
    <div data-page-bar className="flex shrink-0 items-end gap-1.5 border-t border-border bg-panel px-2 pt-2" style={{ paddingBottom: BAR_FOOT }}>
      <a
        href={standaloneThreadHref(slug)}
        title={thread?.title}
        aria-label={thread?.title ?? "Thread"}
        onClick={(event) => {
          // Opened from the thread in this tab, as a phone does: Back is the thread as it was left.
          if (!isPlainLeftClick(event) || !appPushedCurrentEntry()) return
          event.preventDefault()
          history.back()
        }}
        className={`${BAR_BUTTON} ${size} text-muted hover:bg-hover hover:text-fg ${!named ? "-ml-1 -mr-1.5 w-9" : phone ? "-ml-1 min-w-0 shrink pl-[10px] pr-2.5 text-[14px]" : "min-w-0 max-w-[320px] shrink pl-1 pr-2.5 text-[12.5px]"}`}>
        <ChevronLeft size={16} aria-hidden className="shrink-0" />
        {/* Clipped sideways alone: `truncate` would cut the descenders off a box that ends at the baseline. */}
        {named && <span className={`${BAR_LABEL} min-w-0 text-ellipsis whitespace-nowrap [overflow-x:clip]`}>{thread?.title ?? slug}</span>}
      </a>
      <span aria-hidden className={`flex ${size} w-[15px] shrink-0 items-center`}>{running && <BoxSpinner />}</span>
      {takes && (
        <>
          <span className={phone ? "hidden" : "min-w-0 flex-1"} />
          <button
            type="button"
            data-page-pick
            aria-pressed={picking}
            aria-label="Comment"
            onPointerDown={() => { held.current = selected }}
            onClick={() => {
              onComment(held.current ?? selected)
              held.current = null
            }}
            className={`${BAR_BUTTON} ${size} ${phone ? "w-10" : "px-2.5 text-[12.5px] font-medium"} ${picking ? "bg-attention/15 text-attention" : selected ? "text-attention hover:bg-hover" : "text-fg/85 hover:bg-hover"}`}
          >
            <MessageSquarePlus size={coarse ? 17 : 15} strokeWidth={2} aria-hidden />
            {!phone && <span className={BAR_LABEL}>Comment</span>}
          </button>
          {coarse ? (
            <>
              {count}
              <SheetPresence>{listOpen && <PageCommentsSheet comments={comments} onClose={() => setListOpen(false)} onShow={onShow} onRemove={onRemove} />}</SheetPresence>
            </>
          ) : (
            <Popover open={listOpen} onOpenChange={setListOpen}>
              <PopoverTrigger asChild>{count}</PopoverTrigger>
              <PopoverContent side="top" align="end" sideOffset={16} className="max-h-[min(420px,60vh)] w-[340px] overflow-y-auto py-1 [scrollbar-gutter:auto]" data-page-comment-list="" data-scroll-view="one">
                <PageCommentRows comments={comments} onShow={(c) => { setListOpen(false); onShow(c) }} onRemove={onRemove} />
              </PopoverContent>
            </Popover>
          )}
          <textarea
            ref={noteRef}
            value={note}
            rows={1}
            placeholder="Add a note…"
            aria-label="Note"
            data-page-note
            {...NO_AUTOFILL}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (!shouldSubmitStagedEnter(boxKey(event))) return
              event.preventDefault()
              send()
            }}
            className={`block resize-none rounded-lg border border-border-strong bg-bg text-fg outline-none [overflow-wrap:anywhere] placeholder:text-muted focus:border-muted ${phone ? "min-w-0 flex-1" : "w-[clamp(220px,32vw,460px)]"} ${coarse ? "min-h-10 px-3 py-[8px] text-[16px] leading-[22px]" : "min-h-8 px-2.5 py-[6px] text-[12.5px] leading-[18px]"}`}
          />
          <button type="button" data-page-send disabled={empty} aria-label={empty && sent ? "Sent" : "Send"} onClick={send} className={`${BAR_BUTTON} ${size} bg-fg font-medium text-bg enabled:hover:opacity-90 ${sent ? "disabled:opacity-60" : "disabled:opacity-30"} ${phone ? "w-10" : "w-[54px] text-[12.5px]"}`}>
            {phone ? empty && sent ? <Check size={18} strokeWidth={2.4} aria-hidden /> : <ArrowUp size={18} strokeWidth={2.4} aria-hidden /> : <span className={BAR_LABEL}>{empty && sent ? "Sent" : "Send"}</span>}
          </button>
        </>
      )}
    </div>
  )
}

/** Everything waiting to go, in the order it stands on the page: the passage or the box's label, then the words. */
function PageCommentRows({ comments, onShow, onRemove, touch = false }: { comments: readonly Page[]; onShow: (comment: Page) => void; onRemove: (comment: Page) => void; touch?: boolean }): ReactElement {
  return (
    <ul>
      {comments.map((comment) => (
        <li key={comment.id} className="flex items-start border-border [&+li]:border-t">
          <button type="button" data-page-comment={comment.id} onClick={() => onShow(comment)} className={`min-w-0 flex-1 text-left outline-none hover:bg-hover focus-visible:bg-hover ${touch ? "min-h-[60px] py-3 pl-[18px] pr-1" : "py-2 pl-3 pr-1"}`}>
            <span className={`line-clamp-1 border-l-2 pl-2 text-muted ${comment.page.kind === "field" ? "border-border-strong" : "border-attention/70"} ${touch ? "text-[13px] leading-[18px]" : "text-[11.5px] leading-[16px]"}`}>{comment.quote || `<${comment.page.tag}>`}</span>
            <span className={`mt-1 line-clamp-3 block whitespace-pre-wrap text-fg [overflow-wrap:anywhere] ${touch ? "text-[15px] leading-[21px]" : "text-[12.5px] leading-[18px]"}`}>{comment.text}</span>
          </button>
          <button type="button" aria-label="Delete comment" onClick={() => onRemove(comment)} className={`flex shrink-0 items-center justify-center rounded-full text-muted outline-none hover:text-fg focus-visible:bg-hover ${touch ? "mr-2 mt-2 size-11 active:bg-hover" : "mr-1.5 mt-1.5 size-7"}`}>
            <Trash2 size={touch ? 18 : 14} aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  )
}

function PageCommentsSheet({ comments, onClose, onShow, onRemove }: { comments: readonly Page[]; onClose: () => void; onShow: (comment: Page) => void; onRemove: (comment: Page) => void }): ReactElement {
  const dismiss = useBackDismiss(onClose)
  const n = comments.length
  // The last one deleted leaves nothing to list.
  useEffect(() => {
    if (n === 0) dismiss()
  }, [n, dismiss])
  return (
    <MobileBottomSheet title="Comments" onRequestClose={() => dismiss()} dataAttr="data-page-comments-sheet" scrollKey="page-comments">
      <PageCommentRows touch comments={comments} onShow={(comment) => dismiss(() => onShow(comment))} onRemove={onRemove} />
    </MobileBottomSheet>
  )
}

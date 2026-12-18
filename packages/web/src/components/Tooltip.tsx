import * as RT from "@radix-ui/react-tooltip"
import { createPortal } from "react-dom"
import {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  type SyntheticEvent,
} from "react"
import { OVERLAY_Z_CLASS } from "../lib/overlaySurface.ts"

// A small dark shadcn-style tooltip that shows IMMEDIATELY on hover (delayDuration 0) — used for the
// icon-only affordances (card-header actions) where a label needs to appear the instant you point at
// the glyph. One <Provider> wraps the app (App.tsx); each <Tooltip> wraps a single trigger element.
//
// A CLOSED TOOLTIP IS ITS TRIGGER AND NOTHING ELSE (2026-12-18). A Radix tooltip is about ten components
// (its root, popper, presence, portal, trigger and their providers) and it renders all of them while
// closed, so every re-render of a row, a header or the prompt box rendered them too: on a desktop board
// with threads running, Radix's tooltip internals were over half of all renders. Now <Tooltip> clones its
// child with the trigger's handlers itself, and mounts Radix only while the tooltip is open, as a sibling
// that renders no DOM in place: its trigger is a stand-in (AnchorProxy) that hands Radix the real element
// to anchor to. The child is never re-parented, so the element keeps its identity (focus, hover, refs, a
// drag's pointer capture) when the tooltip opens and closes. The handlers are Radix's own trigger's
// (TooltipTrigger in @radix-ui/react-tooltip 1.2), with one change: focus opens it only when the focus is
// one the browser would ring (`:focus-visible`), which is a keyboard's. Radix opened on any focus without
// a pointer press on the trigger, so a tap on a phone, whose focus comes after the pointer is already up,
// and a menu handing focus back to its trigger both put up a tooltip nobody pointed at. On a touch-only
// device nothing mounts at all: a touch never hovers, and a tap's focus is not a keyboard's.
//
// What Radix's trigger also stamped on the element and this does not: `data-state` (closed /
// delayed-open). With a Radix menu or popover trigger as the child, the tooltip's state overwrote the
// menu's own `data-state`, so a `data-[state=open]:` style on such a trigger never applied. It does now.

/** The one tooltip open, closed when another opens (Radix did this with a `tooltip.open` event). */
let closeOpenTooltip: (() => void) | null = null

type TriggerProps = {
  ref?: Ref<HTMLElement>
  onPointerMove?: (event: PointerEvent<HTMLElement>) => void
  onPointerLeave?: (event: PointerEvent<HTMLElement>) => void
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void
  onFocus?: (event: FocusEvent<HTMLElement>) => void
  onBlur?: (event: FocusEvent<HTMLElement>) => void
  onClick?: (event: SyntheticEvent<HTMLElement>) => void
  "aria-describedby"?: string
}

/** The child's handler first, then the tooltip's unless the child prevented it (Radix's composeEventHandlers). */
function compose<E extends SyntheticEvent>(theirs: ((event: E) => void) | undefined, ours: (event: E) => void) {
  return (event: E) => {
    theirs?.(event)
    if (!event.defaultPrevented) ours(event)
  }
}

/** Both refs on one element, with React 19's ref cleanups kept. */
function composeRefs<T>(...refs: (Ref<T> | undefined)[]): (node: T | null) => () => void {
  return (node) => {
    const cleanups = refs.map((ref) => {
      if (typeof ref === "function") return ref(node)
      if (ref) (ref as RefObject<T | null>).current = node
      return undefined
    })
    return () => {
      refs.forEach((ref, i) => {
        const cleanup = cleanups[i]
        if (typeof cleanup === "function") cleanup()
        else if (typeof ref === "function") ref(null)
        else if (ref) (ref as RefObject<T | null>).current = null
      })
    }
  }
}

/** The gap the help bubble keeps from the screen's edges, and from its trigger. */
const EDGE = 12
const GAP = 8

/**
 * Where the help bubble stands, given its trigger's box and its own measured size: to the trigger's right
 * (to its left when the right has no room), its top level with the trigger's less 6px, and moved only as
 * far as it takes to keep the whole bubble 12px inside the screen. Exported for its test.
 */
export function placeBubble(
  trigger: { left: number; right: number; top: number },
  bubble: { width: number; height: number },
  viewportWidth: number,
  viewportHeight: number,
): { left: number; top: number } {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)))
  const right = trigger.right + GAP
  const fitsRight = right + bubble.width <= viewportWidth - EDGE
  const leftOf = trigger.left - GAP - bubble.width
  const left = fitsRight || leftOf < EDGE ? clamp(right, EDGE, viewportWidth - EDGE - bubble.width) : leftOf
  const top = clamp(trigger.top - 6, EDGE, viewportHeight - EDGE - bubble.height)
  return { left, top }
}

/** Focus the browser would ring: a keyboard's, not a click's or a tap's. */
function isKeyboardFocus(event: FocusEvent<Element>): boolean {
  try {
    return (event.target as Element).matches(":focus-visible")
  } catch {
    return true // an engine without the selector opens on focus, as Radix did
  }
}

export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <RT.Provider delayDuration={0} skipDelayDuration={0} disableHoverableContent>
      {children}
    </RT.Provider>
  )
}

export function Tooltip({
  label,
  children,
  side = "top",
  clickable = false,
  multiline = false,
  disabled = false,
  shortcut,
}: {
  label: string
  /** The chord that does what the label says, as lib/shortcuts.ts spells it (`⌘,`, `Ctrl+\`), drawn after
   *  the label as a muted key hint (KeyHint). Null or absent where the chord does not work in this window. */
  shortcut?: string | null
  children: ReactNode
  side?: "top" | "right" | "bottom" | "left"
  /** Force it shut without unmounting the trigger — the project rail uses this while a square is
   *  being dragged, where the pointer is necessarily inside the thing it is moving and a
   *  delayDuration-0 tooltip would open on grab and then chase the square. Unmounting the wrapper
   *  instead would destroy the element holding pointer capture, mid-drag. */
  disabled?: boolean
  /** Lets help controls remain available on touch-only, narrow viewports. */
  clickable?: boolean
  /** Preserve `\n` in the label as real line breaks (whitespace-pre-line) — for multi-row labels like
   *  the quota breakdown. Default (whitespace-normal) collapses newlines to spaces, as before. */
  multiline?: boolean
}) {
  const whitespace = multiline ? "whitespace-pre-line" : "whitespace-normal"
  const [open, setOpen] = useState(false)
  const contentId = useId()
  const child = isValidElement(children) ? children as ReactElement<TriggerProps> : null
  const triggerRef = useRef<HTMLElement>(null)
  // Radix's trigger state: a press on the trigger keeps its focus from opening the tooltip until the
  // pointer is up, and a hover opens it once, so a click that closed it does not reopen it on the next move.
  const pointerDown = useRef(false)
  const hoverOpened = useRef(false)
  const close = useCallback(function closeThis() {
    if (closeOpenTooltip === closeThis) closeOpenTooltip = null
    setOpen(false)
  }, [])
  const show = () => {
    if (closeOpenTooltip !== close) closeOpenTooltip?.()
    closeOpenTooltip = close
    setOpen(true)
  }
  // A press ends in `pointerup` or, when the browser takes the touch for a scroll, in `pointercancel`.
  const releasePointer = useCallback(function release() {
    pointerDown.current = false
    document.removeEventListener("pointerup", release)
    document.removeEventListener("pointercancel", release)
  }, [])
  useEffect(() => () => {
    releasePointer()
    if (closeOpenTooltip === close) closeOpenTooltip = null
  }, [close, releasePointer])
  // THE HELP BUBBLE'S PLACE, BY ITS OWN SIZE (2026-12-18). It stood at the trigger's top, held off the
  // screen's edges by a guessed 364px of width and 96px of height, so a paragraph opened low on the screen
  // ran off the bottom: a Settings help near the foot of a tablet's sheet drew 180px of its 286px below the
  // edge. Now the bubble is measured as it mounts, before the browser paints, and placed beside the trigger
  // where it fits whole: level with it, else lifted until its foot is on screen. It is hidden for the one
  // layout in between, so no frame shows it anywhere else.
  const bubbleRef = useRef<HTMLSpanElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!clickable) return
    if (!open) {
      setPlace(null)
      return
    }
    const trigger = triggerRef.current?.getBoundingClientRect()
    const bubble = bubbleRef.current?.getBoundingClientRect()
    if (trigger && bubble) setPlace(placeBubble(trigger, bubble, window.innerWidth, window.innerHeight))
  }, [clickable, open, label])
  const childRef = child?.props.ref
  const ref = useMemo(() => composeRefs(triggerRef, childRef), [childRef])

  if (clickable && child) {
    const trigger = cloneElement(child, { "aria-describedby": contentId })
    const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
      if (event.key === "Escape") {
        event.stopPropagation()
        setOpen(false)
      }
    }
    return (
      <span
        ref={triggerRef as RefObject<HTMLSpanElement>}
        className="inline-flex"
        // A tap is the click alone. A touch's pointer enters and a tap focuses as well, and the bubble
        // used to open on those and then toggle shut on the click, so on a phone it never opened.
        onPointerEnter={(event) => { if (event.pointerType !== "touch") setOpen(true) }}
        onPointerLeave={(event) => { if (event.pointerType !== "touch") setOpen(false) }}
        onFocus={(event) => { if (isKeyboardFocus(event)) setOpen(true) }}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
        onKeyDown={onKeyDown}
      >
        {trigger}
        {open && createPortal(
          <span
            ref={bubbleRef}
            id={contentId}
            role="tooltip"
            // `max-h` and its scroll for a paragraph taller than the screen itself; any shorter one stands
            // whole, placed by its measured size (placeBubble). It mounts with each opening, so it only
            // ever shows one view and opens at its top.
            data-scroll-view="one"
            className={`${OVERLAY_Z_CLASS} max-h-[calc(100dvh-1.5rem)] max-w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto rounded-md border border-border bg-elevated px-3 py-2 text-[11px] leading-relaxed text-fg shadow-md shadow-shadow-ink/40 break-words ${whitespace}`}
            style={{ position: "fixed", left: place?.left ?? 0, top: place?.top ?? 0, visibility: place ? undefined : "hidden" }}
          >
            {label}
          </span>,
          document.body,
        )}
      </span>
    )
  }
  if (!child) return children

  const shown = open && !disabled
  const props = child.props
  const trigger = cloneElement(child, {
    ref,
    "aria-describedby": props["aria-describedby"] ?? (shown ? contentId : undefined),
    onPointerMove: compose(props.onPointerMove, (event) => {
      if (event.pointerType === "touch" || hoverOpened.current) return
      hoverOpened.current = true
      show()
    }),
    onPointerLeave: compose(props.onPointerLeave, () => {
      hoverOpened.current = false
      close()
    }),
    onPointerDown: compose(props.onPointerDown, () => {
      close()
      pointerDown.current = true
      document.addEventListener("pointerup", releasePointer)
      document.addEventListener("pointercancel", releasePointer)
    }),
    onFocus: compose(props.onFocus, (event) => {
      if (!pointerDown.current && isKeyboardFocus(event)) show()
    }),
    onBlur: compose(props.onBlur, close),
    onClick: compose(props.onClick, close),
  })
  return (
    <>
      {trigger}
      {shown && (
        <RT.Root open onOpenChange={(next) => { if (!next) close() }}>
          <RT.Trigger asChild><AnchorProxy anchor={triggerRef} /></RT.Trigger>
          <RT.Portal>
            <RT.Content
              id={contentId}
              side={side}
              sideOffset={5}
              collisionPadding={12}
              className={`${OVERLAY_Z_CLASS} max-w-[min(22rem,calc(100vw-1.5rem))] select-none rounded-md border border-border bg-elevated px-3 py-2 text-[11px] leading-relaxed text-fg shadow-md shadow-shadow-ink/40 break-words ${whitespace}`}
            >
              {shortcut ? <>{label}<KeyHint keys={shortcut} /></> : label}
              <RT.Arrow className="fill-elevated" />
            </RT.Content>
          </RT.Portal>
        </RT.Root>
      )}
    </>
  )
}

/**
 * Radix's trigger, standing in for the real one while the tooltip is open: it draws nothing, and hands
 * whatever ref Radix gives it the real trigger element, so Radix anchors the bubble to that element and
 * closes it when a scroll moves it. The props Radix's trigger passes (its handlers, its `data-state`) land
 * here and go nowhere: <Tooltip> attached its own handlers to the real element.
 */
function AnchorProxy({ anchor, ref }: { anchor: RefObject<HTMLElement | null>; ref?: Ref<HTMLElement> }) {
  useImperativeHandle(ref, () => anchor.current as HTMLElement, [anchor])
  return null
}

/**
 * A KEY HINT after a label: `Settings ⌘,`. The Comment button's `⌘I` (TranscriptComments.tsx) is the
 * pattern, a bare `<kbd>` in the label's own face, a size down and muted, so the words lead and the chord
 * reads as their footnote. Not Send now's boxed cap (styles.css `.send-now-key`): a box inside an 11px
 * tooltip is a second border inside the tooltip's own.
 *
 * `ml-1.5` is 6px of BOX, and the box is the ink: a label's last letter and the chord's first glyph both
 * paint to their edges within a pixel, so the ink gap is the margin plus the two side bearings: measured
 * 2026-11-30 from canvas ink edges (sans, 11px label), 7.39px ("Hide sidebar ⌘\") to 7.92px ("Open
 * fullscreen ⌘\"), about two and a half word spaces, which reads as a footnote to the label rather than
 * more of it. The two cap bands' centers sit 0.18px apart, under the device grid, so the hint takes the
 * label's baseline and no nudge.
 */
export function KeyHint({ keys, className = "ml-1.5 text-[0.955em]" }: { keys: string; /** Its margin and size, which a caller replaces whole: two `ml-*` on one element is a coin flip. */ className?: string }) {
  return <kbd data-key-hint="" className={`whitespace-nowrap font-sans font-normal text-muted-70 ${className}`}>{keys}</kbd>
}

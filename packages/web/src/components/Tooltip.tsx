import * as RT from "@radix-ui/react-tooltip"
import { createPortal } from "react-dom"
import { cloneElement, isValidElement, useId, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react"
import { OVERLAY_Z_CLASS } from "../lib/overlaySurface.ts"

// A small dark shadcn-style tooltip that shows IMMEDIATELY on hover (delayDuration 0) — used for the
// icon-only affordances (card-header actions) where a label needs to appear the instant you point at
// the glyph. One <Provider> wraps the app (App.tsx); each <Tooltip> wraps a single trigger element.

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
  const clickableChild = clickable && isValidElement(children)
    ? children as ReactElement<{ "aria-describedby"?: string }>
    : null
  const trigger = clickableChild ? cloneElement(clickableChild, { "aria-describedby": contentId }) : children
  const triggerRef = useRef<HTMLSpanElement>(null)

  if (clickableChild) {
    const rect = triggerRef.current?.getBoundingClientRect()
    const left = rect ? Math.min(Math.max(12, rect.right + 8), window.innerWidth - 364) : 12
    const top = rect ? Math.min(Math.max(12, rect.top - 6), window.innerHeight - 96) : 12
    const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
      if (event.key === "Escape") {
        event.stopPropagation()
        setOpen(false)
      }
    }
    return (
      <span
        ref={triggerRef}
        className="inline-flex"
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
        onKeyDown={onKeyDown}
      >
        {trigger}
        {open && createPortal(
          <span
            id={contentId}
            role="tooltip"
            className={`${OVERLAY_Z_CLASS} max-w-[min(22rem,calc(100vw-1.5rem))] rounded-md border border-border bg-elevated px-3 py-2 text-[11px] leading-relaxed text-fg shadow-md shadow-shadow-ink/40 break-words ${whitespace}`}
            style={{ position: "fixed", left, top }}
          >
            {label}
          </span>,
          document.body,
        )}
      </span>
    )
  }

  return (
    <RT.Root open={open && !disabled} onOpenChange={setOpen}>
      <RT.Trigger asChild>{trigger}</RT.Trigger>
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
  )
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

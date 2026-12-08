import * as RadixDialog from "@radix-ui/react-dialog"
import { ChevronLeft, X } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { dialogDefaultButton, enterTargetOf, isDefaultEnter, ownsEnter } from "../../lib/dialogDefault.ts"
import { handleDialogEscape } from "../../lib/selectOverlay.ts"
import { keepMovedFocus, releaseFocusFrom, useDialogPhase } from "../../lib/sheetMotion.tsx"
import { Z_DIALOG } from "../../lib/layers.ts"

// Centered modal dialog on Radix. Dark scrim, elevated panel with a soft shadow and a titled
// header with a close affordance. Shared by the frizz-document viewer and settings.
//
// THE FOOTER'S DEFAULT BUTTON, the white one, marked `data-dialog-default`, takes the focus on open and
// answers Enter from anywhere in the dialog that has no Enter of its own (lib/dialogDefault.ts).
//
// IT COMES AND GOES (lib/sheetMotion.tsx useDialogPhase): a fade and a small rise in, a quicker fade out.
// `open={false}` plays the exit for a dialog its owner keeps mounted; one its owner draws by a flag
// (`{renaming && <RenameDialog/>}`) needs that flag inside a <SheetPresence>, which
// sheetPresence.guard.test.ts holds every caller to. As it starts to leave it hands the focus back, and it
// takes no tap while it fades.
export function Dialog({
  open,
  onOpenChange,
  title,
  children,
  footer,
  className = "w-[640px] max-w-[92vw] max-h-[82vh]",
  style,
  onOpenAutoFocus,
  onBack,
  scrollKey,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  // Absent for a question the title asks whole: the header then sits straight on the footer, under
  // one rule rather than two.
  children?: ReactNode
  /** The buttons. The white one, the answer the title asks for, carries `data-dialog-default`; a red one
   *  never does (lib/dialogDefault.ts). Only real answers: the header's × is the Cancel. */
  footer?: ReactNode
  className?: string
  /** For a size only known at run time, such as the height the on-screen keyboard leaves. */
  style?: CSSProperties
  /**
   * Where focus lands on open. Without this it is the footer's `data-dialog-default` button, or, in a
   * dialog without one, the first focusable thing in the content (Radix's choice, the header's Close
   * button). A dialog whose body is a text field calls `preventDefault` and focuses the field itself.
   */
  onOpenAutoFocus?: (event: Event) => void
  /**
   * A dialog that pages through several views (the project settings panel, ProjectActions.tsx) draws a ‹
   * before its title on every view but its first, and this is where it goes. The × still closes the whole
   * dialog from any view, and so does Escape.
   */
  onBack?: () => void
  /** The view the body shows, for a dialog that pages: a new view remounts the body at its top. */
  scrollKey?: string
}) {
  const { phase, drawn, onTransitionEnd } = useDialogPhase(open)
  const contentRef = useRef<HTMLDivElement>(null)
  // The panel as an element in state: Radix's portal draws it a pass after the dialog mounts, when an effect
  // reading `contentRef` has already run and found nothing.
  const [panel, setPanel] = useState<HTMLDivElement | null>(null)
  const panelRef = useCallback((node: HTMLDivElement | null) => {
    contentRef.current = node
    setPanel(node)
  }, [])
  useKeepTop(panel)
  // What held the focus as the dialog opened: Radix asks onOpenAutoFocus before it moves the focus in.
  const openerRef = useRef<Element | null>(null)
  useEffect(() => {
    if (phase === "leaving") releaseFocusFrom(contentRef.current, openerRef.current)
  }, [phase])
  if (!drawn) return null
  return (
    <RadixDialog.Root open={phase !== "leaving"} onOpenChange={onOpenChange}>
      {/* Drawn through its exit, closed (lib/sheetMotion useDialogPhase). */}
      <RadixDialog.Portal forceMount>
        <RadixDialog.Overlay data-sheet-phase={phase} className={`dialog-scrim fixed inset-0 ${Z_DIALOG} bg-scrim-55 backdrop-blur-[1px]`} />
        <RadixDialog.Content
          ref={panelRef}
          data-sheet-phase={phase}
          onTransitionEnd={onTransitionEnd}
          aria-modal="true"
          style={style}
          // Leaving, it is still Radix's top layer until it unmounts: an Escape then is for what is under it.
          onEscapeKeyDown={(event) => (phase === "leaving" ? event.preventDefault() : handleDialogEscape(event))}
          // The focus went back as the exit started (above); a focus that went anywhere since stays there.
          onCloseAutoFocus={keepMovedFocus}
          onOpenAutoFocus={(event) => {
            openerRef.current = document.activeElement
            onOpenAutoFocus?.(event)
            if (event.defaultPrevented) return
            const button = dialogDefaultButton(event.target as Element)
            if (!button) return
            event.preventDefault()
            button.focus({ preventScroll: true })
          }}
          onKeyDown={(event) => {
            // In the DOM, not just React's tree: a menu or select opened from the dialog portals out of it
            // and still bubbles its keys through here.
            const target = event.target
            if (!(target instanceof Element) || !event.currentTarget.contains(target)) return
            if (!isDefaultEnter(event.nativeEvent) || ownsEnter(enterTargetOf(target))) return
            const button = dialogDefaultButton(event.currentTarget)
            if (!button) return
            event.preventDefault()
            event.stopPropagation()
            button.click()
          }}
          className={`dialog-panel fixed left-1/2 top-[var(--dialog-top,50%)] ${Z_DIALOG} flex -translate-x-1/2 translate-y-[var(--dialog-lift,-50%)] flex-col overflow-hidden rounded-xl border border-border bg-panel shadow-2xl shadow-shadow-ink/50 outline-none ${className}`}
        >
          {/* The × is the dialog's one way to answer nothing: no footer carries a Cancel beside it (maintainer
              2026-11-24, held by lib/dialogFooter.guard.test.ts). So under a finger its 23px box takes a 44px
              target, the header's whole height. */}
          <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
            {/* The ‹ is the ×'s twin, the same box and hover in the same inset, so its ink stands as far from
                the left edge as the ×'s from the right (`-ml-0.5`: the chevron's ink sits 2px further into its box than the ×'s). `-mr-2.5` takes the box's dead space back from the gap,
                leaving the title's ink ~8px from the chevron's, a label and its handle. */}
            {onBack ? (
              <button type="button" aria-label="Back" data-dialog-back="" onClick={onBack} className="relative -ml-0.5 -mr-2.5 rounded-md p-1 text-muted outline-none transition-colors hover:bg-panel-2 hover:text-fg pointer-coarse:after:absolute pointer-coarse:after:-inset-[10.5px] pointer-coarse:after:content-['']">
                <ChevronLeft size={15} />
              </button>
            ) : null}
            <RadixDialog.Title className="min-w-0 flex-1 truncate text-[13px] font-medium">
              {title}
            </RadixDialog.Title>
            <RadixDialog.Close type="button" aria-label="Close" className="relative rounded-md p-1 text-muted outline-none transition-colors hover:bg-panel-2 hover:text-fg pointer-coarse:after:absolute pointer-coarse:after:-inset-[10.5px] pointer-coarse:after:content-['']">
              <X size={15} />
            </RadixDialog.Close>
          </header>
          {/* A dialog shows one view, or pages through several and names the one it shows (`scrollKey`): the key
              remounts the body at its top, as MobileBottomSheet's `scrollKey` does (scrollViews.guard.test.ts). */}
          {children != null && <div key={scrollKey ?? "one"} className="min-h-0 flex-1 overflow-y-auto">{children}</div>}
          {footer && (
            <footer className={`flex shrink-0 items-center justify-end gap-2 px-4 py-3 ${children != null ? "border-t border-border" : ""}`}>
              {footer}
            </footer>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

/** The gap kept between a dialog that has grown and the window's top and bottom edges. */
const EDGE_PX = 16

/**
 * THE DIALOG'S TOP STAYS WHERE IT OPENED, and a change of height moves only its foot. It opens centered, as
 * always; centered for good, every change of height moved its top by half the change, so its title, its ‹
 * and its × jumped under the pointer: a settings panel paging from its list (182px) to the icon's list
 * (346px) rose 82px, and a row that loaded late moved it again (ProjectActions.tsx). The top moves only for a
 * dialog grown past the window's foot, by as much as keeps it inside, and a window resized centers it anew.
 *
 * Through `--dialog-top` and `--dialog-lift`, which the panel's centering reads with 50% and -50% as their
 * fallbacks, so a caller that places its dialog itself (`phone:top-… phone:translate-y-0`) still wins, and
 * the first frame, laid out before this runs, is the centered one. A ResizeObserver reports after layout and
 * before paint, so the new top is drawn in the same frame as the new height.
 */
function useKeepTop(panel: HTMLDivElement | null) {
  useLayoutEffect(() => {
    if (!panel) return
    let anchor: number | undefined
    const place = () => {
      // Layout height, before the entry's scale: the rect would read 2% short while it rises.
      const height = panel.offsetHeight
      const viewport = window.innerHeight
      anchor ??= (viewport - height) / 2
      const top = Math.max(EDGE_PX, Math.min(anchor, viewport - height - EDGE_PX))
      // A dialog taller than the window stays centered, as it was.
      if (height > viewport - 2 * EDGE_PX) {
        panel.style.removeProperty("--dialog-top")
        panel.style.removeProperty("--dialog-lift")
        return
      }
      panel.style.setProperty("--dialog-top", `${top}px`)
      panel.style.setProperty("--dialog-lift", "0px")
    }
    // Only for a window whose height changed: a `resize` that moves nothing would re-center a dialog that has
    // grown, and jump it the way this exists to stop.
    let viewportAt = window.innerHeight
    const recenter = () => {
      if (window.innerHeight === viewportAt) return
      viewportAt = window.innerHeight
      anchor = undefined
      place()
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(panel)
    window.addEventListener("resize", recenter)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", recenter)
    }
  }, [panel])
}

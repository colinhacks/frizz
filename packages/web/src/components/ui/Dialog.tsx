import * as RadixDialog from "@radix-ui/react-dialog"
import { ChevronLeft, X } from "lucide-react"
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react"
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
          ref={contentRef}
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
          className={`dialog-panel fixed left-1/2 top-1/2 ${Z_DIALOG} flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-border bg-panel shadow-2xl shadow-shadow-ink/50 outline-none ${className}`}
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

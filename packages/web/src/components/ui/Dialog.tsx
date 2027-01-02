import * as RadixDialog from "@radix-ui/react-dialog"
import { ChevronLeft, X } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { dialogDefaultButton, enterTargetOf, isDefaultEnter, ownsEnter } from "../../lib/dialogDefault.ts"
import { handleDialogEscape } from "../../lib/selectOverlay.ts"
import { keepMovedFocus, PAGE_CROSS_FADE_DELAY_MS, PAGE_CROSS_MS, PAGE_CROSS_OUT_MS, releaseFocusFrom, SHEET_EASE, useDialogPhase, usePageCrossing, type SheetPhase } from "../../lib/sheetMotion.tsx"
import { prefersReducedMotion } from "../../lib/sheet.ts"
import { Z_DIALOG } from "../../lib/layers.ts"

// ON A PHONE THE DIALOG HANGS FROM THE TOP, not the middle. The on-screen keyboard shrinks only the visual
// viewport (lib/keyboardInset.ts), so a dialog centered in the layout viewport of a 390x844 phone had its
// field under the keyboard the field had just summoned.
export const PHONE_FROM_TOP = "phone:left-3 phone:right-3 phone:top-[calc(env(safe-area-inset-top)+12px)] phone:w-auto phone:max-w-none phone:translate-x-0 phone:translate-y-0"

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
  // A caller that sets the height itself, at any breakpoint (the folder browser's `h-[…]`, a phone keyboard's
  // `style.height`), keeps it.
  const glides = style?.height === undefined && !/(^|[\s:])h-/.test(className)
  useGlideHeight(panel, glides)
  // A new page crosses the old one, which the keyed body below has already dropped by the time an effect runs.
  usePageCrossing(scrollKey ?? "one", { scroller: () => panel?.querySelector<HTMLElement>(":scope > [data-dialog-body]") ?? null, active: phase === "open" })
  useMorphFromDropped(panel, phase)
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
          data-dialog-glide={glides ? "" : undefined}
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
          {children != null && <div key={scrollKey ?? "one"} data-dialog-body="" className="min-h-0 flex-1 overflow-y-auto">{children}</div>}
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

/** An open dialog dropped in the commit now running, as it last stood (useMorphFromDropped). */
let droppedPanel: { width: number; height: number; inner: { width: number; height: number }; parts: { el: HTMLElement; scrollTop: number }[] } | null = null

/**
 * ONE DIALOG SWAPPED FOR ANOTHER GROWS OR SHRINKS INTO IT. A flow that draws a different dialog for each step
 * (a list, then its form; a project's settings, then its notes folder's browser) already keeps the scrim and
 * puts the new panel in the old one's place (lib/sheetMotion useDialogPhase), but the panel changed size in
 * one frame and its contents cut. Now the dialog that arrives starts at the size of the one it replaced and
 * eases to its own, still centered, while a copy of the old contents fades out over it and its own fade up:
 * the same crossing a dialog's own pages make (usePageCrossing). Reduced motion: the contents cross-fade and
 * the size does not ease.
 *
 * The old dialog is measured and copied as it unmounts: its layout effect's cleanup runs before React takes
 * its panel out of the page. The new one finds it in its first layout effect, which runs after every
 * removal of the same commit, and uses it once its panel is drawn (Radix's portal draws it a pass later).
 */
function useMorphFromDropped(panel: HTMLDivElement | null, phase: SheetPhase) {
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const panelRef = useRef(panel)
  panelRef.current = panel
  const from = useRef<typeof droppedPanel>(null)
  useLayoutEffect(() => {
    from.current = droppedPanel
    droppedPanel = null
    return () => {
      const el = panelRef.current
      if (!el || phaseRef.current === "leaving") return
      const rect = el.getBoundingClientRect()
      const mine = { width: rect.width, height: rect.height, inner: { width: el.clientWidth, height: el.clientHeight }, parts: [...el.children].filter((c): c is HTMLElement => c instanceof HTMLElement && !c.hasAttribute("data-page-leaving")).map((c) => ({ el: c.cloneNode(true) as HTMLElement, scrollTop: c.scrollTop })) }
      droppedPanel = mine
      queueMicrotask(() => {
        if (droppedPanel === mine) droppedPanel = null
      })
    }
  }, [])
  useLayoutEffect(() => {
    const old = from.current
    if (!old || !panel || typeof panel.animate !== "function") return
    from.current = null
    try {
      const reduced = prefersReducedMotion()
      const ghost = document.createElement("div")
      ghost.append(...old.parts.map((part) => part.el))
      for (const el of ghost.querySelectorAll("[id]")) el.removeAttribute("id")
      ghost.setAttribute("aria-hidden", "true")
      ghost.setAttribute("inert", "")
      ghost.dataset.pageLeaving = ""
      // Inside the panel's border, as its parts were: a box a border taller let a scrolled body sit lower.
      Object.assign(ghost.style, { position: "absolute", left: "0", top: "0", width: `${old.inner.width}px`, height: `${old.inner.height}px`, display: "flex", flexDirection: "column", overflow: "hidden", pointerEvents: "none" })
      const parts = [...panel.children].filter((c): c is HTMLElement => c instanceof HTMLElement)
      panel.append(ghost)
      // Each part as far down as it was read: a body scrolled to its foot leaves from its foot, not its top.
      for (const part of old.parts) part.el.scrollTop = part.scrollTop
      const animations = [ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: PAGE_CROSS_OUT_MS, easing: "ease-out", fill: "forwards" })]
      for (const part of parts) animations.push(part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: PAGE_CROSS_MS - PAGE_CROSS_FADE_DELAY_MS, delay: PAGE_CROSS_FADE_DELAY_MS, easing: "ease-out", fill: "backwards" }))
      const now = panel.getBoundingClientRect()
      if (!reduced && (Math.abs(now.width - old.width) > 1 || Math.abs(now.height - old.height) > 1)) {
        animations.push(panel.animate([{ width: `${old.width}px`, height: `${old.height}px` }, { width: `${now.width}px`, height: `${now.height}px` }], { duration: PAGE_CROSS_MS, easing: SHEET_EASE }))
      }
      void Promise.all(animations.map((a) => a.finished)).then(() => ghost.remove(), () => ghost.remove())
    } catch (error) {
      panel.querySelector(":scope > [data-page-leaving]")?.remove()
      console.warn("[frizz] dialog morph skipped", error)
    }
  }, [panel])
}

/**
 * THE DIALOG GLIDES TO ITS NEW HEIGHT. It is centered with an auto height, so a page or a row that changed its
 * height snapped the panel half that much up and half down in one frame: the project settings paging from
 * their list (182px) to the icon's list (346px) jumped 82px each way (ProjectActions.tsx). Its height is now
 * set to what its parts measure and moves there on the `.dialog-panel[data-dialog-glide]` transition
 * (styles.css), still centered, and still capped by its `max-h`, past which the body scrolls as before.
 *
 * Measured from the parts, not the panel: a body whose box the panel has already sized reads that size back
 * as its `scrollHeight`, and would never shrink. While it moves, the body hides its scrollbar, which would
 * otherwise flash for the length of a glide that grows. A ResizeObserver reports after layout and before
 * paint, so the first height is set in the frame the dialog is first drawn, with nothing to glide from.
 */
function useGlideHeight(panel: HTMLDivElement | null, enabled: boolean) {
  useLayoutEffect(() => {
    if (!panel || !enabled) return
    // The parts, never the panel: the panel's own height moves on every frame of a glide. The window is
    // watched instead, for a `max-h` in `vh`.
    const resize = new ResizeObserver(() => glide())
    // A page change remounts the body, and a row may come or go in the panel or the body: what is watched follows.
    const mutations = new MutationObserver(() => {
      watch()
      glide()
    })
    const watch = () => {
      resize.disconnect()
      mutations.disconnect()
      mutations.observe(panel, { childList: true })
      for (const part of panel.children) {
        // A page leaving (usePageCrossing) lies over the new one and is no part of the panel's height.
        if (part instanceof HTMLElement && part.hasAttribute("data-page-leaving")) continue
        if (part instanceof HTMLElement && part.hasAttribute("data-dialog-body")) {
          mutations.observe(part, { childList: true })
          for (const child of part.children) resize.observe(child)
        } else resize.observe(part)
      }
    }
    const onWindowResize = () => glide()
    window.addEventListener("resize", onWindowResize)
    let body: HTMLElement | null = null
    const settle = (event: TransitionEvent) => {
      // A glide cut short by the next one ends on that one's transitionend instead.
      if (event.target === panel && event.propertyName === "height") body?.style.removeProperty("overflow-y")
    }
    panel.addEventListener("transitionend", settle)
    panel.addEventListener("transitioncancel", settle)
    let current: number | undefined
    const glide = () => {
      body = panel.querySelector<HTMLElement>(":scope > [data-dialog-body]")
      let natural = panel.offsetHeight - panel.clientHeight
      for (const part of panel.children) {
        if (!(part instanceof HTMLElement) || part.hasAttribute("data-page-leaving")) continue
        natural += part === body ? contentHeight(part) : part.offsetHeight
      }
      const cap = Number.parseFloat(getComputedStyle(panel).maxHeight)
      // Up, not to the nearest: a height a fraction short of the content would leave the body scrollable by that fraction.
      const target = Math.ceil(Number.isFinite(cap) ? Math.min(natural, cap) : natural)
      if (target === current) return
      const first = current === undefined
      current = target
      // Only when it will glide: with reduced motion there is no transition to end, and the body would stay unscrollable.
      if (!first && body && getComputedStyle(panel).transitionProperty.includes("height")) body.style.overflowY = "hidden"
      panel.style.height = `${target}px`
    }
    watch()
    glide()
    return () => {
      resize.disconnect()
      mutations.disconnect()
      window.removeEventListener("resize", onWindowResize)
      body?.style.removeProperty("overflow-y")
      panel.removeEventListener("transitionend", settle)
      panel.removeEventListener("transitioncancel", settle)
      panel.style.removeProperty("height")
    }
  }, [panel, enabled])
}

/** The body's content, however tall the body's own box: from its top to the foot of its lowest child. */
function contentHeight(body: HTMLElement): number {
  let bottom = 0
  for (const child of body.children) {
    if (!(child instanceof HTMLElement)) continue
    // A body that moves (a page arriving, lib/sheetMotion usePageCrossing) carries a transform, which makes it
    // its children's offset parent: their offsetTop is then from the body already.
    const top = child.offsetParent === body ? child.offsetTop : child.offsetTop - body.offsetTop
    bottom = Math.max(bottom, top + child.offsetHeight + Number.parseFloat(getComputedStyle(child).marginBottom))
  }
  return bottom || body.scrollHeight
}

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import { QueryClientContext } from "@tanstack/react-query"
import { displayTitle, type ClaudeModel, type CodexModel, type ThreadView } from "@frizz/shared"
import { useProjectDir, useThreadSnapshot } from "../hooks.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { OVERLAY_Z_CLASS } from "../lib/overlaySurface.ts"
import { useProjectsList } from "../lib/projectsQueries.ts"
import { scopedKey } from "../lib/projectScope.tsx"
import { buildSidebarHoverCardData, headedForCard, placeSidebarHoverCard, type HoverCardPlacement, type HoverCardRow, type Rect } from "../lib/sidebarHoverCard.ts"
import { keyProject } from "../lib/threadKey.ts"
import { useLabelsEnabled } from "../lib/threadLabels.ts"
import { ExpandThreadLink } from "./ExpandThreadLink.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"
import { ProviderMark } from "./ProviderMark.tsx"
import { threadIndicatorFor } from "./Sidebar.tsx"
import { editThreadLabel, LabelPill, useShownLabels } from "./ThreadLabels.tsx"
import { TopLayer } from "./ui/TopLayer.tsx"

// ONE DELEGATED HOVER POPOVER FOR EVERY SIDEBAR THREAD ROW (mounted once in PageHosts.tsx, matching
// GithubHovercards.tsx).
//
// A ROW GETS THE CARD BY WEARING `data-hover-card-thread`, whichever component drew it, with
// `data-hover-card-mark` on its status mark and, where its title is cut to one line, `data-hover-card-title` on
// that. Until 2026-12-29 the card looked for ThreadRow's own `data-sidebar-item`, so a child thread, drawn
// under its parent by ChildOpRow, had none.
//
// WHY DELEGATED AND NOT PER-ROW. A sidebar draws dozens of memoized ThreadRows that deliberately skip
// high-frequency running deltas (`liveTool`, `lastAssistant`, `lastAssistantLine`, `lastActivityAt` —
// Sidebar.rowFields.test.ts and sidebarBoardPush.e2e.test.ts). Mounting zero hover state inside each row
// keeps every running delta at 0 ThreadRow renders when no card is open, while the single open card reads
// the hovered thread live through `useThreadSnapshot(slug)` and surfaces its full status/snooze details,
// handoff prose, label pills, model, and context right beside the rail.
//
// THE CARD HOLDS A BUTTON, SO THE POINTER CAN REACH IT (maintainer 2026-12-22): the thread's full-screen door,
// a real link, so ⌘-click opens it in a tab of its own. Until then the card was click-through and went the
// moment the pointer left its row. Now it stays while the pointer is on it, a pointer crossing other rows on
// its way there does not hand the card to them (lib/sidebarHoverCard.ts headedForCard), and its row keeps its
// wash meanwhile, so the arrow always points at a lit row. Its label pills each carry a × that takes the label
// off the thread, with the card left up for the next one. A press anywhere but on the door or a pill still closes
// it, which is the way past a card that covers something.
//
// A mouse's alone, like the card: a phone opens a thread as the whole screen already.

const ROW_SELECTOR = "[data-hover-card-thread]"
const RAIL_SELECTOR = "[data-sidebar-rail]"
const CARD_SELECTOR = "[data-sidebar-hover-card]"

/** WHEN THE POINTER HAS STOPPED ON A ROW, which opens a card cold: it moved no further than this between two
 *  looks this far apart, and the list under it is not scrolling. Until 2026-12-29 the card waited 220ms from the
 *  moment the pointer came onto the row, however long ago it had stopped: the whole of what a reader waited, the
 *  card itself being drawn in 8ms. A shorter clock alone would flash a card at a pointer only crossing the
 *  sidebar, which spends 100ms and more on one row. */
const STOPPED_LOOK_MS = 50
const STOPPED_PX = 12
/** A list has stopped scrolling this long after its last scroll event. */
const SCROLL_REST_MS = 120
/** Crossing between adjacent rows within this window switches the card immediately with zero flicker. */
const SKIP_DELAY_MS = 300
/** The grace after the pointer leaves the row or the card: time to cross the gap between them, as a GitHub card's (GithubHovercards.tsx). */
const CLOSE_DELAY_MS = 180
/** A pointer headed for the card that stops on another row for this long meant that row. */
const PAUSE_ON_ROW_MS = 160

interface HoveredRow {
  slug: string
  legacy: boolean
  rowRect: HoverCardRow
  /** The row cuts its title short, so the card carries it whole. */
  titleCut: boolean
  railRect: Rect | null
  anchor: HTMLElement
}

function toRect(r: DOMRect): Rect {
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
}

function rowIsSuppressed(el: HTMLElement): boolean {
  return el.hasAttribute("data-sidebar-editing") || el.closest("[data-pin-held]") !== null
}

function measureRow(el: HTMLElement): HoveredRow {
  const rail = el.closest<HTMLElement>(RAIL_SELECTOR)
  const aside = rail?.closest<HTMLElement>("aside") ?? rail
  const row = toRect(el.getBoundingClientRect())
  const mark = el.querySelector("[data-hover-card-mark]")?.getBoundingClientRect() ?? row
  const title = el.querySelector("[data-hover-card-title]")
  return {
    slug: el.getAttribute("data-hover-card-thread") ?? "",
    legacy: el.hasAttribute("data-sidebar-legacy"),
    rowRect: { ...row, mark: { x: mark.left + mark.width / 2, y: mark.top + mark.height / 2 } },
    titleCut: title !== null && title.scrollWidth > title.clientWidth,
    railRect: aside ? toRect(aside.getBoundingClientRect()) : null,
    anchor: el,
  }
}

/** Does this scroll move the row? The rail's or the page's does; an unrelated list's does not. */
function scrollMoves(event: Event, row: HTMLElement): boolean {
  const scroller = event.target
  return scroller === document || scroller === window || (scroller instanceof Node && scroller.contains(row))
}

export function SidebarRowHovercards() {
  const [target, setTarget] = useState<HoveredRow | null>(null)
  const targetRef = useRef<HoveredRow | null>(null)
  targetRef.current = target
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const closedAt = useRef(0)
  // Where the pointer last stood on the open card's own row, which the way to the card is measured from.
  const leftRowAt = useRef<{ x: number; y: number } | null>(null)
  const pointerAt = useRef({ x: 0, y: 0 })
  // The row whose card opens once the pointer has stopped on it, and when the list under it last scrolled.
  const waitingOn = useRef<HTMLElement | null>(null)
  const scrolledAt = useRef(0)

  const clearTimers = useCallback(() => {
    clearTimeout(openTimer.current)
    clearTimeout(closeTimer.current)
    openTimer.current = undefined
    closeTimer.current = undefined
  }, [])

  const closeNow = useCallback(() => {
    clearTimers()
    if (targetRef.current !== null) {
      closedAt.current = Date.now()
      setTarget(null)
    }
  }, [clearTimers])

  useEffect(() => {
    const openOn = (el: HTMLElement) => {
      openTimer.current = undefined
      if (!el.isConnected || rowIsSuppressed(el)) return
      leftRowAt.current = null
      setTarget(measureRow(el))
    }
    const openOnceStopped = (el: HTMLElement) => {
      const from = pointerAt.current
      waitingOn.current = el
      openTimer.current = setTimeout(() => {
        const moved = Math.hypot(pointerAt.current.x - from.x, pointerAt.current.y - from.y)
        if (moved > STOPPED_PX || Date.now() - scrolledAt.current < SCROLL_REST_MS) openOnceStopped(el)
        else openOn(el)
      }, STOPPED_LOOK_MS)
    }
    const onItsWay = (event: PointerEvent) => {
      const card = document.querySelector(CARD_SELECTOR)
      if (!card || !leftRowAt.current || card.getAttribute("data-side") !== "right") return false
      return headedForCard(leftRowAt.current, { x: event.clientX, y: event.clientY }, card.getBoundingClientRect())
    }

    const onPointerOver = (event: PointerEvent) => {
      // Mouse only — touch taps fire pointerover before click and must never pop a hover card.
      if (event.pointerType !== "mouse") return
      pointerAt.current = { x: event.clientX, y: event.clientY }
      const over = event.target as Element | null
      // On the card itself: it stays, and a row crossed on the way in does not take it over.
      if (over?.closest?.(CARD_SELECTOR)) return clearTimers()
      const el = over?.closest?.<HTMLElement>(ROW_SELECTOR) ?? null
      if (!el || rowIsSuppressed(el)) return
      clearTimeout(closeTimer.current)
      closeTimer.current = undefined
      // Moving across children inside the same row does not restart the hover timer.
      if (event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) return
      clearTimeout(openTimer.current)
      if (targetRef.current?.anchor === el) return

      if (targetRef.current !== null && onItsWay(event)) {
        openTimer.current = setTimeout(() => openOn(el), PAUSE_ON_ROW_MS)
      } else if (targetRef.current !== null || Date.now() - closedAt.current < SKIP_DELAY_MS) {
        openOn(el)
      } else {
        openOnceStopped(el)
      }
    }

    // While a card is up: where the pointer was on its row, and whether one crossing other rows is still headed
    // for the card. Each move that is puts the row under it off again; one that is not takes that row at once.
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return
      pointerAt.current = { x: event.clientX, y: event.clientY }
      const open = targetRef.current
      if (!open) return
      const el = (event.target as Element | null)?.closest?.<HTMLElement>(ROW_SELECTOR) ?? null
      if (!el) return
      if (el === open.anchor) {
        leftRowAt.current = { x: event.clientX, y: event.clientY }
        return
      }
      if (openTimer.current === undefined) return
      clearTimeout(openTimer.current)
      openTimer.current = undefined
      if (onItsWay(event)) openTimer.current = setTimeout(() => openOn(el), PAUSE_ON_ROW_MS)
      else openOn(el)
    }

    const onPointerOut = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return
      const el = (event.target as Element | null)?.closest?.<HTMLElement>(`${ROW_SELECTOR}, ${CARD_SELECTOR}`)
      if (!el) return
      if (event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) return
      clearTimeout(openTimer.current)
      openTimer.current = undefined
      clearTimeout(closeTimer.current)
      closeTimer.current = setTimeout(closeNow, CLOSE_DELAY_MS)
    }

    // A press closes the card, but for one on the card's own link or a label's ×, which need the card there for
    // their click, and one that misses the × by a pixel or two and lands on its pill.
    const onPointerDown = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.(`${CARD_SELECTOR} :is(a, [data-label-pill])`)) return
      closeNow()
    }

    // A list scrolled under a still pointer hands it row after row: none opens until the list rests, and a card
    // that was up goes for good, not for the next row to take over at once.
    const onScroll = (event: Event) => {
      const row = targetRef.current?.anchor ?? waitingOn.current
      if (!row || !scrollMoves(event, row)) return
      scrolledAt.current = Date.now()
      if (targetRef.current === null) return
      closeNow()
      closedAt.current = 0
    }

    window.addEventListener("scroll", onScroll, true)
    document.addEventListener("pointerover", onPointerOver)
    document.addEventListener("pointermove", onPointerMove)
    document.addEventListener("pointerout", onPointerOut)
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => {
      window.removeEventListener("scroll", onScroll, true)
      document.removeEventListener("pointerover", onPointerOver)
      document.removeEventListener("pointermove", onPointerMove)
      document.removeEventListener("pointerout", onPointerOut)
      document.removeEventListener("pointerdown", onPointerDown, true)
    }
  }, [clearTimers, closeNow])

  useEffect(() => {
    if (!target) return
    const closeIfMoved = () => {
      if (!target.anchor.isConnected) return closeNow()
      const next = target.anchor.getBoundingClientRect()
      if (Math.abs(next.left - target.rowRect.left) > 1 || Math.abs(next.top - target.rowRect.top) > 1) {
        closeNow()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeNow()
    }
    window.addEventListener("resize", closeIfMoved)
    window.addEventListener("blur", closeNow)
    window.addEventListener("keydown", onKeyDown)
    // A board that moves its rows (a thread joining the queue above this one) leaves the arrow on another row.
    const watch = setInterval(() => {
      if (rowIsSuppressed(target.anchor)) closeNow()
      else closeIfMoved()
    }, 150)
    return () => {
      window.removeEventListener("resize", closeIfMoved)
      window.removeEventListener("blur", closeNow)
      window.removeEventListener("keydown", onKeyDown)
      clearInterval(watch)
    }
  }, [target, closeNow])

  useEffect(() => clearTimers, [clearTimers])

  if (!target) return null
  return <SidebarRowHoverPortal target={target} onClose={closeNow} />
}

// The card's arrow: a square turned 45°, its center on the card's border so the two borders meet at the notch
// and the square's own fill covers the line between them (RestartFrizzButton.tsx PANEL_ARROW has the geometry).
const ARROW_CLASS = "absolute size-2.5 rotate-45 bg-elevated"
const ARROW_SIDE_CLASS: Record<HoverCardPlacement["side"], string> = {
  right: "-left-[5.5px] border-b border-l",
  bottom: "-top-[5.5px] border-l border-t",
  top: "-bottom-[5.5px] border-b border-r",
}

function SidebarRowHoverPortal({ target, onClose }: { target: HoveredRow; onClose: () => void }) {
  const thread = useThreadSnapshot(target.slug)
  const labels = useShownLabels(thread)
  const cardRef = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<HoverCardPlacement | null>(null)

  useLayoutEffect(() => {
    const node = cardRef.current
    if (!node || !thread) {
      setPlace(null)
      return
    }
    const box = node.getBoundingClientRect()
    setPlace(placeSidebarHoverCard(target.rowRect, target.railRect, { width: box.width, height: box.height }, { width: window.innerWidth, height: window.innerHeight }))
    // A label taken off on the card can close its line, before the board carries that back in `thread`.
  }, [target, thread, labels.length])

  // The row stays lit while its card is up, the pointer on the card included (Sidebar.tsx ThreadRow reads it).
  const { anchor } = target
  useLayoutEffect(() => {
    anchor.setAttribute("data-card-open", "")
    return () => anchor.removeAttribute("data-card-open")
  }, [anchor])

  if (!thread) return null

  return (
    <TopLayer>
      <div
        ref={cardRef}
        data-sidebar-hover-card={target.slug}
        data-side={place?.side ?? "right"}
        className={`${OVERLAY_Z_CLASS} fixed w-[316px] max-w-[calc(100vw-24px)] select-none rounded-[9px] border border-border-strong bg-elevated px-[13px] py-[11px] text-fg shadow-xl shadow-overlay-shadow`}
        style={{
          left: place?.left ?? 0,
          top: place?.top ?? 0,
          visibility: place ? undefined : "hidden",
        }}
      >
        {place ? (
          <span
            aria-hidden
            data-hover-card-arrow
            className={`${ARROW_CLASS} border-border-strong ${ARROW_SIDE_CLASS[place.side]}`}
            // Less the card's 1px border, which an absolute child is placed inside, and half the square.
            style={{ [place.side === "right" ? "top" : "left"]: place.arrow - 6 }}
          />
        ) : null}
        <HoverCardBody thread={thread} labels={labels} legacy={target.legacy} titleCut={target.titleCut} onClose={onClose} />
      </div>
    </TopLayer>
  )
}

function HoverCardBody({ thread, labels, legacy, titleCut, onClose }: { thread: ThreadView; labels: readonly string[]; legacy: boolean; titleCut: boolean; onClose: () => void }) {
  const nowMs = useNowMs()
  const projectDir = useProjectDir()
  const queryClient = useContext(QueryClientContext)
  const { node: statusNode, tip: indicatorTip } = threadIndicatorFor(thread, legacy)

  // Read already-cached model catalogs (zero RPCs on hover) so aliases resolve to human edition names.
  const projectSlug = keyProject(thread.id)
  const claudeModels = queryClient?.getQueryData<ClaudeModel[]>(scopedKey(["claudeModels"], projectSlug))
  const codexModels = queryClient?.getQueryData<CodexModel[]>(["codexModels"])

  const data = buildSidebarHoverCardData(thread, {
    indicatorTip,
    legacy,
    nowMs,
    projectDir,
    claudeModels,
    codexModels,
  })
  const showFooter = Boolean(data.projectSlug || data.modelLabel || data.contextPercent !== null)

  return (
    <>
      <div className="flex min-w-0 items-start gap-2">
        <span className="flex h-4 w-[15px] shrink-0 -translate-y-[0.75px] items-center justify-center">
          {statusNode}
        </span>
        <span className="min-w-0 flex-1 text-[12px] font-medium leading-4 text-fg">
          {data.headline}
        </span>
        {data.age ? (
          <span className="shrink-0 tabular-nums text-[11px] leading-4 text-muted-65">
            {data.age}
          </span>
        ) : null}
        <ExpandThreadLink
          slug={thread.id}
          size={13}
          onFollow={onClose}
          className="icon-focus-outline -my-1 -ml-0.5 -mr-[7px] flex size-6 shrink-0 items-center justify-center rounded-md text-muted outline-none transition-colors hover:bg-hover-strong hover:text-fg"
        />
      </div>

      {titleCut ? (
        <p data-hover-card-full-title className="mt-1 break-words pl-[23px] text-[12px] leading-4 text-fg/90">
          {displayTitle(thread)}
        </p>
      ) : null}

      {data.subHeadlines.map((line, i) => (
        <p key={i} className="mt-1 pl-[23px] text-[11.5px] leading-4 text-muted-85">
          {line}
        </p>
      ))}

      {data.detailText ? (
        <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-[16.5px] text-muted-85">
          {data.detailLead ? <span className="font-medium text-fg/90">{data.detailLead} </span> : null}
          {data.detailText}
        </p>
      ) : null}

      {!legacy && queryClient ? <HoverCardLabels thread={thread} labels={labels} /> : null}

      {showFooter ? (
        <div className="mt-2.5 flex items-center justify-between gap-2.5 border-t border-border pt-2 text-[11px] leading-[15px] text-muted-70">
          <span className="flex min-w-0 items-center gap-2">
            {data.projectSlug && queryClient ? <HoverProjectBadge slug={data.projectSlug} /> : null}
            {data.modelLabel ? (
              <span className="flex min-w-0 items-center gap-[5px]">
                <ProviderMark backend={thread.backend} model={thread.model} className="translate-y-[0.63px]! text-muted-85" />
                <span className="truncate">{data.modelLabel}</span>
              </span>
            ) : null}
          </span>
          {data.contextPercent !== null ? (
            <span className="shrink-0 tabular-nums text-muted-65">
              {data.contextPercent}% context
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

function HoverCardLabels({ thread, labels }: { thread: ThreadView; labels: readonly string[] }) {
  const enabled = useLabelsEnabled()
  if (!enabled || labels.length === 0) return null
  return (
    <div data-hover-card-labels className="mt-2 flex flex-wrap items-center gap-1">
      {labels.map((name) => <LabelPill key={name} name={name} onRemove={() => void editThreadLabel(thread, name, false)} />)}
    </div>
  )
}

function HoverProjectBadge({ slug }: { slug: string }) {
  const projects = useProjectsList()
  const project = projects.data?.find((p) => p.slug === slug)
  return (
    <span className="flex shrink-0 items-center gap-[5px] font-medium text-fg/80">
      {project ? <ProjectSquare project={project} size={14} /> : null}
      <span className="truncate">{project?.name ?? slug}</span>
    </span>
  )
}

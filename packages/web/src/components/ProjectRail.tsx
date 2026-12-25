import { useMutation, useQueryClient } from "@tanstack/react-query"
import { memo, useCallback, useEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type DragEvent as DragEvent_, type KeyboardEvent as KeyboardEvent_, type MouseEvent as MouseEvent_, type PointerEvent as PointerEvent_, type ReactNode } from "react"
import { Copy, ExternalLink, House, PanelLeftClose, PanelLeftOpen, Plus, Settings as SettingsIcon } from "lucide-react"
import { Link, useLocation } from "react-router"
import { CountBadge, countBadgeWidth } from "./CountBadge.tsx"
import { LapStrip } from "./LapStrip.tsx"
import { pauseWhileOffscreen } from "../lib/offscreenPause.ts"
import { isGridAddress } from "../lib/router.ts"
import type { ProjectCard, ProjectRailCounts } from "@frizz/shared"
import { activeBandThread, boardAskThread, boardQueuedThread, PROJECT_ICON_EXTENSIONS } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { copyTextToClipboard } from "../lib/clipboard.ts"
import { useBoardLoaded, useBoardThreads } from "../hooks.ts"
import { showToast, store } from "../store.ts"
import { hasAllProjects } from "../lib/allProjects.ts"
import { CONSOLE_LABEL, CONSOLE_PATH, isConsolePath, projectHref, projectSlug } from "../lib/base-path.ts"
import { PROJECTS_HREF } from "../lib/homeView.ts"
import { useDevicePixelRatio } from "../lib/devicePixelRatio.ts"
import {
  captureProjectIcon,
  forgetStoredProjectIcon,
  projectIconKey,
  holdProjectIconCopy,
  rememberProjectIcon,
  seenProjectIcon,
  storedProjectIcon,
  touchProjectIcon,
  useProjectIconCopy,
} from "../lib/projectIconSeen.ts"
import { useProjectCounts, useProjectsList, useProjectsReorder, useRefreshCountsOn } from "../lib/projectsQueries.ts"
import { iconCornerAlphas, iconFillsTile } from "../lib/projectIconFit.ts"
import { useOptimisticallyArchived } from "../lib/optimisticArchive.ts"
import { useOptimisticallyPinned } from "../lib/optimisticPin.ts"
import { useOptimisticallySteered } from "../lib/steering.ts"
import { dropIndex, edgeScrollVelocity, moveItem, shiftFor } from "../lib/railReorder.ts"
import { useAddProject } from "./AddProjectDialog.tsx"
import { AllProjectsFolder, homeDirOf } from "./MobileProjectRows.tsx"
import { ProjectMenuItems, useMayChangeProjects, useProjectActions } from "./ProjectActions.tsx"
import { Menu, MenuContent, MenuTrigger } from "./ui/Menu.tsx"
import { Tooltip } from "./Tooltip.tsx"
import { Z_CHROME } from "../lib/layers.ts"
import { RAIL_ACTION, RAIL_HIT_ADD, RAIL_HIT_GEAR, RAIL_HIT_HEAD, RAIL_HIT_SQUARE, RAIL_ICON, SIDEBAR_HIT_BAND, SIDEBAR_HIT_GEAR, SIDEBAR_HIT_HEAD, SIDEBAR_HOUSE_NUDGE, SIDEBAR_ICON, SIDEBAR_ICON_SLOT, SIDEBAR_NAME_INK, SIDEBAR_ROW, SIDEBAR_STEP_PX } from "../lib/railControls.ts"
import { useProjectRailCanStand, useProjectRailHref, useProjectRailLabeled, useProjectRailShowing, useSetProjectRailShown, type ProjectRailStyle } from "../lib/projectRail.ts"
import { EdgeKnob } from "./EdgeKnob.tsx"
import { matchesShortcut, projectHint, shortcutHint } from "../lib/shortcuts.ts"
import { useShortcutContext } from "../lib/shortcutContext.ts"
import { RestartFrizzButton } from "./RestartFrizzButton.tsx"
import { QuotaGauge } from "./QuotaBar.tsx"

// THE PROJECT RAIL — every project on this machine as one icon square, always on screen.
//
// Slack's and Discord's rail, and for their reason: once a person is working across a dozen
// workspaces, "which one am I in" and "take me to another" are constant questions, and a home page
// answers neither without a round trip. Frizz reached the same point when one server started serving
// every project — the grid at `/` is a fine front door and a poor switcher.
//
// It is FIXED to the viewport's left edge, outside App's centered sidebar+workpane pair, so it holds
// still while the page scrolls and never enters the measure of anything else. App reserves its width
// with a padding-left on the container rather than a margin on the pair, so the pair still centers in
// whatever space is left.
//
// HIDDEN BELOW 800px, where the sidebar already stacks above the workpane and a permanent 56px column
// would be a tenth of the viewport spent on navigation. The grid at `/` is the switcher there.
//
// IT HOLDS SETTINGS AND RELOAD AT ITS FOOT while it shows (2026-11-30). The gear stood at the right end of
// the status row above the prompt box, and that row rides the sidebar column, which centers in the window
// and resizes with it and with the pane: so the gear moved whenever the window or the pane did, and was
// never where the hand last found it. The rail is fixed to the window's left edge, so its foot is the one
// place on a desktop board that does not move. Where the rail does not show (turned off, under 800px, a
// phone) the row keeps both; lib/projectRail.ts useProjectRailShowing decides for the two of them.
// AND ON EVERY PHONE (`phone:`, lib/mobile.ts): one held sideways is 844px wide or more, so the width
// alone kept the rail there, drawn under the phone's header with the board inset beside it.

/**
 * The column's total painted width, and the inset every surface beside it reserves.
 *
 * 57 and not 56 because the rail is border-box and carries a 1px right border: at 56 the CONTENT box
 * is 55, and a 40px square centred in 55 sits half a pixel left of centre — measured at 7.5px on the
 * left against 8.5px on the right. 57 gives it a 56px content box and a true 8/8.
 *
 * Exported as a pair so the reserved space and the painted width cannot drift apart.
 *
 * THE INSET IS ALSO A VARIABLE, `--rail-inset`: 57px where the rail stands, 0 where it does not (turned
 * off, under 800px, a phone, a page that hides it). A `fixed` surface ignores the padding, so one pinned
 * at the window's left edge sits UNDER the rail; it takes `left-[var(--rail-inset,0px)]` instead and
 * lands beside it. Full screen's sidebar peek did not, and with the rail on it could not be reached
 * (2026-11-30, once the rail was on by default; ThreadPane.tsx).
 */
export const RAIL_WIDTH_CLASS = "w-[57px]"
/** The labeled rail's width (Settings.projectRailStyle): a 20px icon and a project's name, Linear's and Vercel's sidebar. */
export const LABELED_RAIL_WIDTH_CLASS = "w-[224px]"
const RAIL_INSET_CLASS = "[--rail-inset:57px] max-columns:[--rail-inset:0px] phone:[--rail-inset:0px] pl-[var(--rail-inset)]"
/** A labeled rail draws as icons below the `wide` band (lib/projectRail.ts useProjectRailLabeled), so its inset switches there too. */
const LABELED_RAIL_INSET_CLASS = "[--rail-inset:57px] wide:[--rail-inset:224px] max-columns:[--rail-inset:0px] phone:[--rail-inset:0px] pl-[var(--rail-inset)]"
/** The space RootLayout reserves for the rail in this style. */
export function railInsetClass(style: ProjectRailStyle): string {
  return style === "labeled" ? LABELED_RAIL_INSET_CLASS : RAIL_INSET_CLASS
}

/**
 * A stable hue per project, from its id.
 *
 * A monogram is what a project with no icon gets, and forty grey squares would defeat the point of a
 * rail entirely — colour is doing the identifying. The id is a UUID and never changes, so a project's
 * colour is stable across machines, renames and moves; hashing the NAME would reshuffle the rail
 * whenever someone renamed something.
 */
function monogramHue(id: string): number {
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) % 360
  return hash
}

/**
 * One or two letters, from word boundaries rather than the first two characters.
 *
 * `standard-schema` reads as SS and `fray` as F. Two letters is the ceiling: three stops being a
 * monogram and starts being unreadable text at 40px.
 */
export function monogram(name: string): string {
  const words = name.split(/[\s\-_./]+/u).filter(Boolean)
  if (words.length === 0) return "?"
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase()
  return (words[0]![0]! + words[1]![0]!).toUpperCase()
}

/**
 * The icon URL for a project, versioned so a replaced icon is a different URL (see ProjectCard), and
 * sized: `px` asks for a copy that many device pixels across (server icon-renditions.ts).
 */
export function projectIconSrc(project: ProjectCard, px?: number): string {
  const version = project.iconVersion ? `&v=${encodeURIComponent(project.iconVersion)}` : ""
  const size = px ? `&s=${px}` : ""
  return `/_frizz/project-icon?id=${encodeURIComponent(project.id)}${version}${size}`
}

/** How long a square waits before asking again for an icon that failed, once per failure. */
const RETRY_FAILED_ICON_MS = [2_000, 15_000]

/**
 * The square itself: the project's icon, or its monogram until we know there isn't one.
 *
 * The monogram is what renders if the icon never loads. A picture arriving for the first time fades
 * in over the tile; one this browser has drawn before (lib/projectIconSeen.ts) is drawn at once, which
 * is what keeps opening the grid or reloading from replaying the fade on every square.
 */
export function ProjectSquare({ project, size }: { project: ProjectCard; size: number }) {
  const iconKey = projectIconKey(project)
  const seen = seenProjectIcon(iconKey)
  // Its EXACT size in device pixels — 80 for the rail at 2x — so the copy the server sends is drawn
  // pixel for pixel. A copy any bigger is resampled again in the browser, and that softened the
  // pixel-art marks. Not `srcset`: it offers a fixed list of densities, and a zoomed page (2.2x at
  // 110%) falls between them.
  const px = Math.round(size * useDevicePixelRatio())
  const networkSrc = projectIconSrc(project, px)
  // The copy this page already holds when its exact one is not loaded yet (lib/projectIconSeen.ts): a
  // square mounting on a surface that has not drawn this size, a Working row or the new-thread menu,
  // draws the picture at once instead of an empty tile while the network answers.
  const shown = useProjectIconCopy(iconKey, networkSrc, px)
  // And ahead of both, the picture itself when this device kept it, drawn from memory in the first frame
  // of a reload, where the network's copy waits a round trip to be revalidated. Only for a picture drawn
  // here before, so its fit is known and it never changes shape when it lands. Read when the square
  // mounts or its icon changes, not on every render: a picture kept while it is on screen stays the
  // network copy it already drew, rather than being swapped for the same picture.
  const [forgot, forgotStored] = useReducer((n: number) => n + 1, 0)
  const keptAtMount = useMemo(() => storedProjectIcon(iconKey, px), [iconKey, px, forgot])
  const stored = seen === undefined ? undefined : keptAtMount
  const src = stored ?? shown.src
  // Keyed by the icon, so a square whose project moves to a new icon starts over instead of drawing
  // the new picture with the old one's fit (colinhacks/frizz#97).
  const [loadedKey, setLoadedKey] = useState<string | undefined>(seen !== undefined ? iconKey : undefined)
  // A near-square picture that is its own plate fills the tile; a letterboxed one or a free-standing
  // mark is contained and padded (lib/projectIconFit.ts). Measured: a 372x368 screenshot is 1.1% off square
  // and looked WRONG contained — object-contain letterboxed it and the 6% padding inset it again, so a
  // full-bleed square read as a stamp with a gap around it. A real logo (.github/logo.webp, 300x331) is
  // 9.4% off. A near-square mark on a transparent canvas, filled, had its outline clipped by the tile.
  const [filled, setFilled] = useState<{ key: string; fills: boolean } | undefined>(
    seen !== undefined ? { key: iconKey, fills: seen } : undefined,
  )
  const loaded = seen !== undefined || loadedKey === iconKey
  const fills = filled?.key === iconKey ? filled.fills : (seen ?? false)
  const isHome = project.builtin === "home"
  const hue = monogramHue(project.id)
  // Draw the image unless we KNOW there is nothing to draw. Skipping it for a project that has simply
  // never been scanned deadlocks the feature — the image request is what triggers the lazy scan, so
  // no request means no scan means never any icon. `iconVersion` cannot decide this on its own: it is
  // stamped whenever a scan RAN, found or not. See ProjectCard.iconStatus.
  const hasIcon = project.iconStatus !== "none"
  // The URL that failed, not a flag. A flag outlived the failure: once one request 404'd, the square
  // rendered no image for the rest of the page's life, so a later rescan, an upload or a found icon
  // never showed until a reload. A new `iconVersion` is a new URL, and gets its own request.
  const [failure, setFailure] = useState<{ src: string; tries: number; waiting: boolean }>()
  const failed = failure?.src === networkSrc && failure.waiting
  // And it is tried again, twice, a little later. A square may never remount to try again (the phone's
  // Projects tab stays mounted behind the others), and over the relay a request fails with the connection
  // as often as for want of an icon. A real miss settles itself: the request that 404s is the rescan,
  // and the card it rewrites says `none`, which draws the monogram without asking.
  useEffect(() => {
    const wait = failure?.waiting ? RETRY_FAILED_ICON_MS[failure.tries - 1] : undefined
    if (wait === undefined) return
    const timer = setTimeout(() => setFailure({ ...failure!, waiting: false }), wait)
    return () => clearTimeout(timer)
  }, [failure])
  // A square drawn from kept bytes asks the network for nothing, and the request is what runs the
  // server's lazy rescan, so an icon committed later is still found: once a page, in the background.
  useEffect(() => {
    if (stored) touchProjectIcon(networkSrc)
  }, [stored, networkSrc])
  const showFallback = !hasIcon || failed || (project.iconStatus === "unknown" && !loaded)
  // Below ~22px two letters at 0.4em are 6–8px type, which is noise, not a monogram. A small square —
  // the Console's 16px row mark — carries the first letter alone, larger, the way Slack's do.
  const small = size < 22
  // Geometric tilde (`~`) for the built-in Home directory project, rather than `<House />`: the house
  // glyph already means "Projects" (the home screen `/`) in the rail and breadcrumb, so reusing it for
  // `$HOME` gave one icon two meanings on the same screen.
  const homeGlyphSize = size >= 56 ? 30 : size >= 34 ? Math.round(size * 0.5) : size >= 20 ? 13 : Math.max(8, Math.round(size * 0.68))
  const homeStrokeWidth = size >= 56 ? 1.85 : size >= 34 ? 2 : size >= 20 ? 2.2 : 2.5
  return (
    <span
      className={`relative block overflow-hidden rounded-[30%] ${
        showFallback || !loaded || !fills ? "bg-elevated" : ""
      } ${
        isHome && showFallback ? "border border-border" : ""
      }`}
      style={{
        width: size,
        height: size,
        // Low saturation and lightness: these sit against a near-black rail and must read as a
        // surface with a letter on it, not as a colour chip. The letter carries the same hue at full
        // brightness so the pairing stays legible at any hue. The built-in Home tile uses the same
        // elevated surface + hairline as All projects instead of a random-hue monogram.
        background: !showFallback || isHome ? undefined : `hsl(${hue} 32% 24%)`,
      }}
    >
      {showFallback && (isHome ? (
        <span
          aria-hidden
          data-home-project-icon=""
          className="absolute inset-0 flex items-center justify-center text-fg/80"
        >
          <svg
            width={homeGlyphSize}
            height={homeGlyphSize}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={homeStrokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4.5 14.4C5.8 8.2 9.2 8.2 12 12C14.8 15.8 18.2 15.8 19.5 9.6" />
          </svg>
        </span>
      ) : (
        <span
          aria-hidden
          className="absolute inset-0 flex items-center justify-center font-semibold leading-none"
          // 0.4em of the square: the same proportion Slack's initials use, and small enough that two
          // letters still clear the rounded corners.
          style={{ fontSize: size * (small ? 0.56 : 0.4), color: `hsl(${hue} 55% 78%)` }}
        >
          {/*
            `items-center` centres the LINE BOX, and a line box is half-leading plus a descender the
            monogram never uses — so where the ink lands depends entirely on the font's metrics. THIS
            APP RENDERS IN TWO (html[data-font]), and measured on this tile the same two letters sat
            0.50px BELOW centre in the sans stack and 1.02px ABOVE it in mono: a 1.5px spread, and no
            single constant is right in both.

            `text-box: trim-both cap alphabetic` makes the box the CAP BAND itself — baseline to cap
            height, which for A-Z is exactly the ink — so the browser recomputes it per font and the
            centring is correct in both with nothing to re-measure. Where it is unsupported the line
            box is used as before, which is the ≤1px placement this replaced rather than a broken one.
          */}
          <span style={{ textBox: "trim-both cap alphabetic" } as CSSProperties}>
            {small ? monogram(project.name).slice(0, 1) : monogram(project.name)}
          </span>
        </span>
      ))}
      {hasIcon && !failed && (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        // Not lazy: a rail is a handful of squares, all of them on screen, and deferring them is
        // half of what the swap looked like.
        loading="eager"
        decoding={loaded ? "sync" : "async"}
        onLoad={(event) => {
          // A kept picture's fit is already remembered, and its bytes are what was kept.
          if (src === stored) return
          const img = event.currentTarget
          // A sized copy keeps the original's proportions, so the ratio is the original's.
          const filling = img.naturalWidth > 0 && img.naturalHeight > 0 ? iconFillsTile(img.naturalWidth, img.naturalHeight, iconCornerAlphas(img)) : fills
          setFilled({ key: iconKey, fills: filling })
          setLoadedKey(iconKey)
          rememberProjectIcon(iconKey, filling)
          // The first time this page draws the picture it comes from the network; hold its bytes so no
          // later square for it waits on a request (lib/projectIconSeen.ts).
          if (!shown.held) holdProjectIconCopy(iconKey, networkSrc, px)
          // And keep them on this device for the next page, at this square's own size only: from the
          // network's copy or the page's held copy of it, never a stand-in from another size.
          if (shown.px === px) void captureProjectIcon(project, px, networkSrc)
        }}
        onError={() => {
          // Kept bytes the browser will not draw are forgotten, and the network is asked instead.
          if (src === stored) {
            forgetStoredProjectIcon(iconKey, px)
            forgotStored()
            return
          }
          // A stand-in that will not draw gives way to the exact copy loading behind it.
          if (src !== networkSrc) return
          setFailure((last) => ({ src: networkSrc, tries: last?.src === networkSrc ? last.tries + 1 : 1, waiting: true }))
        }}
        // object-contain, never cover: a logo cropped to fill its square is a mangled logo, and the
        // scan admits some non-square marks (a 300×331 `.github/logo.webp` is a real case). The
        // padding keeps a full-bleed icon off the rounded corners without shrinking a letterboxed one
        // into a stamp.
        className={`relative h-full w-full transition-opacity ${
          fills ? "object-cover" : "object-contain p-[6%]"
        } ${loaded ? "opacity-100" : "opacity-0"}`}
      />
      )}
    </span>
  )
}

const SQUARE = 40
/** A labeled row's icon: the 20px the row's text sits beside. */
const ROW_SQUARE = 20

/** The words for a count of asks, wherever one is read or heard: the rail's tooltip, a phone Projects
 *  row's badge, the phone board's ‹, and a folded Pinned shelf. */
export function asksLabel(asks: number): string {
  return `${asks} ${asks === 1 ? "needs" : "need"} you`
}

/**
 * The tail of a square's tooltip: `1 running, 5 in the queue (2 need you)`. "Running" and "queue" are the
 * sidebar's own band headings (RUNNING, QUEUE), so the rail names what it counts the way the rows it
 * counts are labeled. The badge draws the queue alone (see RailLink), so this is where the rail says that
 * a project has work in flight, and how much of its queue asks something (shared boardAskThread). The asks
 * are a subset of the queue, so they are nested in its clause: beside it, `2 need you, 5 in the queue`
 * read as seven threads.
 */
export function railCountsLabel(queued: number, running: number, asks = 0): string {
  const parts: string[] = []
  if (running) parts.push(`${running} running`)
  if (queued) parts.push(asks ? `${queued} in the queue (${asksLabel(asks)})` : `${queued} in the queue`)
  else if (asks) parts.push(asksLabel(asks))
  return parts.join(", ")
}

/**
 * A project square's tooltip, `zod — 1 running, 2 in the queue (1 needs you)`: the rail's, and the home screen's tile
 * (ProjectGrid), so the two say a project's state in one sentence.
 */
export function projectSquareLabel(project: ProjectCard, queued: number, running: number, asks = 0): string {
  const inPlay = railCountsLabel(queued, running, asks)
  return project.stale ? `${project.name} — directory is missing` : inPlay ? `${project.name} — ${inPlay}` : project.name
}

/** The rail badge's height: CountBadge's `rail` size, and the place a ring laps when nothing is queued. */
const BADGE_PX = 16

/**
 * A project's queue count, and a spinner lapping it while the project has threads in flight: at the end of a
 * labeled row, in the line, or (`corner`) on a square's bottom-right corner. CountBadge at the rail's size.
 *
 * On a square the badge wears a 1px cut-out in the page's colour, so it reads as sitting ON the icon. A WHOLE
 * 1px: it was `border-[1.5px]`, and Chrome floors a fractional border to whole CSS pixels at every scale
 * (computed `1px` at dsf 1, 2 and 3, 2026-09-24), so the face painted 14px where the numbers said 13. A
 * labeled row's badge sits on the row's own fill and needs none.
 *
 * The count is the queue alone (see RailLink). With nothing queued and something running, a ring the size of
 * the badge's face stands in its place (LoneRing), so a project that is only working says so in either style.
 */
export function RailBadge({ queued, running, corner = false }: { queued: number; running: number; corner?: boolean }) {
  if (!queued && !running) return null
  const width = queued ? countBadgeWidth(queued, "rail") : BADGE_PX
  return (
    <span
      data-rail-running={running || undefined}
      // With no corner it sits in the line, lowered with the row's icon onto the label's cap band
      // (railControls.ts SIDEBAR_ICON_SLOT). Either way the wrapper is the badge's size, so the ring is placed
      // from the badge's own box.
      className={`pointer-events-none flex shrink-0 ${corner ? "absolute -bottom-[5px] right-[3px]" : "relative translate-y-[0.375px]"}`}
      style={{ width, height: BADGE_PX }}
    >
      {running ? (queued ? <RunningRing width={width} moat={corner} /> : <LoneRing moat={corner} />) : null}
      {queued ? (
        <CountBadge
          count={queued}
          size="rail"
          label={`${queued} in the queue`}
          data-rail-queue-count={queued}
          className={corner ? "relative border border-bg" : "relative"}
        />
      ) : null}
    </span>
  )
}

/**
 * THE SPINNER LAPPING A PROJECT'S BADGE while the project has threads in flight (maintainer 2026-12-07). It is the ring from colinhacks/frizz#41, on the squares from 2026-09-24
 * until 2026-10-11, when it went with the running count it lapped: BoxSpinner's faint outline and travelling
 * segment at its 1.1s lap (`.frizz-box-spinner-lap`, paused off screen), in the badge's own accent so ring
 * and disc read as one object, 1.25px wide and 1.5px off the badge's face.
 *
 * AN SVG ON A WHOLE-PIXEL BOX, drawn inside at fractional coordinates. #41's first ring was an <svg> inset by
 * half a stroke, and it painted 0.375px off the badge because Chrome snaps an SVG root's BOX; what is drawn
 * inside it keeps its fractions. Here the box sits 2px or 3px outside the badge, on the badge's own whole
 * pixels, and only the drawing is fractional: the stroke's centre is 0.875px in, so its outer edge is 0.25px in.
 *
 * Its middle is clear, so on a labeled row it sits on whatever fill the row has (hover, the current project).
 * On a square it sits over the icon's corner, so `moat` fills the ring and the gap inside it with the page's
 * colour, as #41's did: the faint track reads the same over any icon. There the badge's 1px cut-out is part
 * of the 1.5px gap, so the box is 2px out; on a row the face is the badge's edge, so it is 3px out.
 */
function RunningRing({ width, moat }: { width: number; moat: boolean }) {
  const inset = moat ? 2 : 3
  const w = width + 2 * inset
  const h = BADGE_PX + 2 * inset
  const ring = { x: 0.875, y: 0.875, width: w - 1.75, height: h - 1.75, rx: (h - 1.75) / 2 }
  // The segment laps as a strip under this box (LapStrip), so the compositor runs it; the box is its window.
  return (
    <span
      ref={pauseWhileOffscreen}
      aria-hidden
      data-rail-running-ring
      className="absolute overflow-hidden text-accent-fill"
      style={{ left: -inset, top: -inset, width: w, height: h }}
    >
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="absolute left-0 top-0 block">
        {moat ? <rect x="0.25" y="0.25" width={w - 0.5} height={h - 0.5} rx={(h - 0.5) / 2} fill="var(--color-bg)" /> : null}
        <rect {...ring} pathLength={50} fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.25" />
      </svg>
      <LapStrip width={w} height={h} viewWidth={w} viewHeight={h} shape={{ x: ring.x, y: ring.y, width: ring.width, height: ring.height, r: ring.rx }} strokeWidth={1.25} />
    </span>
  )
}

/**
 * THE SPINNER ALONE, for a project with threads in flight and nothing queued: a ring centered in the place a
 * one-digit badge takes, and exactly as wide as that badge's painted face, so the two are one size down the
 * column. The face is the whole 16px on a labeled row and 14px on a square, inside its 1px cut-out. It was
 * 21.5px until 2026-12-07, the ring round a badge with no badge in it, which read larger than every badge
 * beside it, and then 12px until 2026-12-25, which read smaller than all of them.
 *
 * The same ring and lap as RunningRing, on the same whole-pixel box (the wrapper's), drawn at fractional
 * coordinates inside it. On a square it sits over the icon's corner, so `moat` fills it and the 1px round it
 * with the page's color, as the badge's cut-out does: the faint track reads the same over any icon. Left clear,
 * its middle showed the square's corner on one side of a diagonal and the rail on the other.
 */
function LoneRing({ moat }: { moat: boolean }) {
  const centre = BADGE_PX / 2
  // The stroke's center line, so its outer edge lands on the badge face's edge.
  const r = centre - (moat ? 1 : 0) - 0.625
  return (
    <span ref={pauseWhileOffscreen} aria-hidden data-rail-running-ring className="absolute inset-0 overflow-hidden text-accent-fill">
      <svg width={BADGE_PX} height={BADGE_PX} viewBox={`0 0 ${BADGE_PX} ${BADGE_PX}`} className="absolute left-0 top-0 block">
        {moat ? <circle cx={centre} cy={centre} r={centre} fill="var(--color-bg)" /> : null}
        <circle cx={centre} cy={centre} r={r} pathLength={50} fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.25" />
      </svg>
      {/* A circle is a square with its corners rounded all the way. Its lap starts at twelve o'clock, where the
          rings round a badge start theirs (as a <circle>'s dash it started at three, a quarter-lap ahead of
          them), so a lone ring turns in step with the ring above it (lib/sharedLap.ts). */}
      <LapStrip width={BADGE_PX} height={BADGE_PX} viewWidth={BADGE_PX} viewHeight={BADGE_PX} shape={{ x: centre - r, y: centre - r, width: 2 * r, height: 2 * r, r }} strokeWidth={1.25} />
    </span>
  )
}

/**
 * THE RAIL'S WAY TO THE CONSOLE: the grid's All projects tile (ProjectGrid.tsx AllProjectsTile) as the
 * band's first square, the same folder of the busiest projects' icons. Until 2026-12-01 the grid's tile
 * was a desktop's only way there, so from a board the Console was the house and then the tile.
 *
 * It wears a square's furniture and a square's rules, so it reads as one of them: the pill on the
 * Console, the 75% rest, the lift on hover, and the queue badge, here the sum of the squares' badges
 * below it, with the running count in the tooltip. It is not a project, so it takes no ⌘ chord, no
 * menu and no drag, and it is drawn only while there are two open projects for it to gather
 * (lib/allProjects.ts).
 */
function RailAllProjects({ projects, counts, current, labeled }: {
  projects: readonly ProjectCard[]
  counts: Record<string, ProjectRailCounts>
  current: boolean
  labeled: boolean
}) {
  let queued = 0
  let running = 0
  let asks = 0
  for (const c of Object.values(counts)) {
    queued += c.queued
    running += c.running
    asks += c.asks
  }
  const split = railCountsLabel(queued, running, asks)
  return (
    <Tooltip side="right" label={split ? `${CONSOLE_LABEL} — ${split}` : CONSOLE_LABEL}>
      <Link
        to={CONSOLE_PATH}
        aria-label={CONSOLE_LABEL}
        aria-current={current ? "page" : undefined}
        data-rail-console=""
        data-arrow-nav="projects"
        onDragStart={(event: DragEvent_<HTMLAnchorElement>) => event.preventDefault()}
        className={labeled ? `${SIDEBAR_ROW} ${SIDEBAR_HIT_BAND} ${current ? "bg-elevated text-fg" : SIDEBAR_NAME_INK}` : `group relative flex h-10 w-full shrink-0 items-center justify-center outline-none ${RAIL_HIT_SQUARE}`}
      >
        {labeled ? (
          <>
            <span className={SIDEBAR_ICON_SLOT}><AllProjectsFolder projects={projects} counts={counts} size={ROW_SQUARE} /></span>
            <span className="min-w-0 flex-1 truncate">{CONSOLE_LABEL}</span>
            <RailBadge queued={queued} running={running} />
          </>
        ) : (
          <>
            <span
              aria-hidden
              className={`absolute left-0 w-[3px] rounded-r-full bg-fg transition-all duration-150 ${
                current ? "h-7 opacity-100" : "h-2.5 opacity-0 group-hover:opacity-60"
              }`}
            />
            <span
              className={`rounded-[30%] transition-[transform,opacity] duration-150 group-hover:scale-[1.06] group-focus-visible:ring-1 group-focus-visible:ring-focus-ink-60 ${
                current ? "" : "opacity-75 group-hover:opacity-100"
              }`}
            >
              <AllProjectsFolder projects={projects} counts={counts} size={SQUARE} />
            </span>
            <RailBadge queued={queued} running={running} corner />
          </>
        )}
      </Link>
    </Tooltip>
  )
}

/**
 * The current project's square grows a pill on the rail's left edge.
 *
 * Discord's indicator, because the alternative — marking the square itself — competes with the icon
 * it is drawn on top of. The pill lives in the gutter, where nothing else does.
 */
export function RailLink({
  project,
  current,
  counts,
  index,
  drag,
  pinned = false,
  hint,
  labeled = false,
  onPointerDown,
  onKeyDown,
  onContextMenu,
}: {
  project: ProjectCard
  current: boolean
  /** Drawn as a labeled row (icon and name) rather than a square: lib/projectRail.ts useProjectRailLabeled. */
  labeled?: boolean
  /** This project's queue and Active band, or undefined when this server has not opened the project. */
  counts: ProjectRailCounts | undefined
  index: number
  drag: DragState | null
  /** Pinned built-in project (Home): always first, never dragged out of its slot. */
  pinned?: boolean
  /** The chord that jumps here, `⌘2` (lib/shortcuts.ts projectHint): only in an app window, and only for the first nine. */
  hint?: string | null
  onPointerDown: (event: PointerEvent_<HTMLAnchorElement>, index: number) => void
  onKeyDown: (event: KeyboardEvent_<HTMLAnchorElement>, index: number) => void
  /** A right-click (or the keyboard's menu key) on the square: the project's own menu (RailProjectMenu). */
  onContextMenu?: (event: MouseEvent_<HTMLAnchorElement>, project: ProjectCard) => void
}) {
  const held = !pinned && drag?.fromIndex === index
  const queued = counts?.queued ?? 0
  const running = counts?.running ?? 0
  // The held square follows the pointer; everything between its old slot and its new one slides one
  // step to open the gap. `shiftFor` owns which is which — see lib/railReorder.ts. A pinned square
  // never moves.
  const offset = !pinned && drag
    ? held
      ? drag.deltaY
      : shiftFor(index, drag.fromIndex, drag.toIndex, labeled ? SIDEBAR_STEP_PX : undefined)
    : 0
  return (
    // Suppressed while ANY square is held: the pointer is necessarily inside the square it is
    // dragging, so a delayDuration-0 tooltip would open on grab and then chase the square down the
    // rail. Passing a prop rather than unmounting the wrapper — remounting mid-drag would destroy the
    // element holding pointer capture.
    <Tooltip
      side="right"
      disabled={drag !== null}
      label={projectSquareLabel(project, queued, counts?.running ?? 0, counts?.asks ?? 0)}
      shortcut={hint}
    >
      <Link
        to={projectHref(project.slug)}
        aria-current={current ? "page" : undefined}
        // The rail is a reorderable list, and a link is not one. `listitem` + `aria-grabbed` is the
        // most a native anchor can say about it; the keyboard path below is what makes it true.
        aria-grabbed={held || undefined}
        data-rail-reorderable={!pinned ? "" : undefined}
        // A project the arrow keys walk (lib/arrowNav.ts); the projects column is the whole rail.
        data-arrow-nav="projects"
        onPointerDown={pinned ? undefined : (event: PointerEvent_<HTMLAnchorElement>) => onPointerDown(event, index)}
        // A pinned square never moves, but still takes the chord (index -1), so the pane does not step under it.
        onKeyDown={(event: KeyboardEvent_<HTMLAnchorElement>) => onKeyDown(event, pinned ? -1 : index)}
        onClick={(event: MouseEvent_<HTMLAnchorElement>) => {
          // A drag ENDS over a link, so the browser fires a click on release. Without this, every
          // reorder also navigated to whatever square you dropped on — and under a real router that
          // navigation is instant, so the wrong board would already be mounting.
          if (!pinned && (drag || justDragged())) event.preventDefault()
        }}
        onContextMenu={onContextMenu ? (event: MouseEvent_<HTMLAnchorElement>) => onContextMenu(event, project) : undefined}
        // Native image-drag would fight the pointer drag.
        onDragStart={(event: DragEvent_<HTMLAnchorElement>) => event.preventDefault()}
        className={labeled
          ? `${SIDEBAR_ROW} ${SIDEBAR_HIT_BAND} ${current ? "bg-elevated text-fg" : SIDEBAR_NAME_INK} ${held ? "z-10 cursor-grabbing bg-elevated shadow-lg shadow-shadow-ink/50" : ""} ${project.stale ? "opacity-50" : ""}`
          : `group relative flex h-10 w-full items-center justify-center outline-none ${RAIL_HIT_SQUARE} ${held ? "z-10 cursor-grabbing" : ""}`}
        style={{
          transform: offset ? `translateY(${offset}px)` : undefined,
          // The held square must track the pointer exactly; its neighbours are the ones that animate, and
          // only while a drag is in flight. At the drop a passed square's offset and its move to the new
          // slot land in one render, so a transition left on played the 48px back out: each one jumped a
          // slot past its new place and slid in over 160ms, the first one over the home button (measured
          // frame by frame, 2026-11-12). The pinned band's drag (Sidebar.tsx) has the same rule.
          transition: !pinned && drag && !held ? "transform 160ms ease" : "none",
        }}
      >
        {labeled ? (
          <>
            <span className={`${SIDEBAR_ICON_SLOT} ${project.stale ? "grayscale" : ""}`}>
              <ProjectSquare project={project} size={ROW_SQUARE} />
            </span>
            <span className="min-w-0 flex-1 truncate">{project.name}</span>
            <RailBadge queued={queued} running={running} />
          </>
        ) : (
          <>
            {/* 28 of the square's 40px — 70%. Discord runs 40 of 48 (83%) and 24 of 40 read as a stub
                against the square beside it; 28 is the same confident mark at this size. The hover stub
                is deliberately short: it says "this one" without pretending to be the current page. */}
            <span
              aria-hidden
              className={`absolute left-0 w-[3px] rounded-r-full bg-fg transition-all duration-150 ${
                current ? "h-7 opacity-100" : "h-2.5 opacity-0 group-hover:opacity-60"
              }`}
            />
            <span
              className={`rounded-[30%] transition-[transform,opacity,box-shadow] duration-150 group-focus-visible:ring-1 group-focus-visible:ring-focus-ink-60 ${
                held
                  ? "scale-[1.12] opacity-100 shadow-lg shadow-shadow-ink/50"
                  : `group-hover:scale-[1.06] ${current ? "" : "opacity-75 group-hover:opacity-100"}`
              } ${project.stale ? "grayscale" : ""}`}
            >
              <ProjectSquare project={project} size={SQUARE} />
            </span>
            {queued || running ? (
              // THE QUEUE BADGE — how many threads in this project are waiting on the human, and nothing
              // else. From 2026-09-24 the number was the queue PLUS the threads in flight, with a spinner
              // lapping the badge while any were (issue #41); the maintainer took both back out on
              // 2026-10-11, and asked for the spinner back on 2026-12-07 (RunningRing),
              // the count staying the queue's. How much is running, and how much of the queue asks
              // something, is the square's tooltip. Badging the asks alone was tried and declined on
              // 2026-12-02 (colinhacks/frizz#174): finished handoffs are queue too, and the badge is what sends
              // the human to read and mark them done.
              //
              // THE PLACEMENT is Discord's: on the square's bottom-right corner, overlapping it, with a cut-out
              // border in the rail's own colour so it reads as sitting ON the square rather than beside it.
              // Accent, because the badge answers the queue's question: "go there". A SIBLING of the opacity
              // wrapper, not a child: a non-current square is dimmed to 75%, and a signal must not dim with
              // the surface it is reporting on. Positioned against the LINK (56px wide, the 40px square
              // centred in it), so `right-[3px]` puts the badge 5px past the square's right edge and
              // `-bottom-[5px]` 5px past its bottom — into the 8px gap, clear of the next square, and
              // inside the band's bottom padding for the last one.
              <RailBadge queued={queued} running={running} corner />
            ) : null}
          </>
        )}
      </Link>
    </Tooltip>
  )
}

/**
 * Give this project a picture of your own — the "Choose a file…" row of its icon list (ProjectChoices.tsx).
 * Wearing one the scan found, or handing the icon back to the scan, is that list's own (`useIconChoices`).
 *
 * The server's native picker, opened standing in the project's own directory (`pick` below), with a
 * browser file input as the fallback where the machine has none. `warm` is for the menu's opening: the
 * server builds that picker then, so the click on "Choose a file…" only has to show it. `fileInput` must
 * be rendered by the caller, outside the menu, so it outlives the menu closing on the click.
 *
 * It was a menu of its own until 2026-11-03, opened from an overlay on the old project card's square.
 * The home grid's icons are links with nothing laid over them, so the items moved into the one menu.
 */
export function useProjectIconChange(project: ProjectCard): {
  fileInput: ReactNode
  choose: () => void
  /**
   * The browser's own file picker, skipping the native one: for a tap that must open it synchronously.
   * `onUploaded` runs once the picked file is saved, and not on a cancel or a failed upload.
   */
  chooseFile: (onUploaded?: () => void) => void
  warm: () => void
  uploading: boolean
} {
  const input = useRef<HTMLInputElement>(null)
  // The follow-up of the pick in flight. A ref, not state: it is read in the input's change handler, and a
  // cancelled pick fires nothing at all, so the next pick simply replaces it.
  const afterUpload = useRef<(() => void) | null>(null)
  const queryClient = useQueryClient()
  // The icon list too (ProjectChoices.tsx), which is keyed on the icon's bytes and fresh for 30s: an upload of
  // the very file already pinned from the repository keeps that key, and would leave the list ticking the
  // pinned row and ignoring a tap on it (Pullfrog on colinhacks/frizz#269).
  const invalidate = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ["projectsList"] }),
    queryClient.invalidateQueries({ queryKey: ["projectIconChoices", project.id] }),
  ])
  // A toast, not an inline line: the menu has closed by the time a pick or an upload fails, and the
  // project's icon cell has no room for a paragraph.
  const report = (cause: unknown) => showToast(cause instanceof Error ? cause.message : String(cause), { duration: 7000 })
  const set = useMutation({
    mutationFn: async (file: File) => {
      const bytes = new Uint8Array(await file.arrayBuffer())
      // Chunked: `String.fromCharCode(...bytes)` on a 4 MB icon blows the argument limit and throws
      // a RangeError that reads like a network failure.
      let binary = ""
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
      }
      return rpc.projectIconSet({ id: project.id, name: file.name, data: btoa(binary) })
    },
    onSuccess: () => void invalidate(),
    onError: report,
  })
  /**
   * The NATIVE picker, opened standing in the project's own directory.
   *
   * A browser file input cannot be aimed anywhere — the OS decides, and it lands wherever you last
   * were, which for an icon that almost always lives inside the project means navigating back to a
   * path Frizz already knows. The hidden input below stays as the fallback for a platform with no
   * native dialog, so the menu item never becomes a dead end.
   */
  const pick = useMutation({
    mutationFn: () => rpc.projectIconPick({ id: project.id }),
    onSuccess: (result) => {
      if (result.kind === "cancelled") return
      if (result.kind === "unavailable") { input.current?.click(); return }
      void invalidate()
    },
    onError: () => input.current?.click(),
  })

  return {
    fileInput: (
      <input
        ref={input}
        type="file"
        accept={PROJECT_ICON_EXTENSIONS.map((extension) => `.${extension}`).join(",")}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0]
          // Reset first: picking the same file twice in a row fires no change event otherwise, so a
          // failed upload could not be retried with the same file.
          event.target.value = ""
          const then = afterUpload.current
          afterUpload.current = null
          if (file) set.mutate(file, { onSuccess: () => then?.() })
        }}
      />
    ),
    choose: () => {
      // Its fallback clicks the same input, which must not carry a phone pick's follow-up.
      afterUpload.current = null
      pick.mutate()
    },
    chooseFile: (onUploaded) => {
      afterUpload.current = onUploaded ?? null
      input.current?.click()
    },
    // Opening the menu is the cue: "Choose a file…" is two moves away, and on macOS a panel built at the
    // click took most of a second to draw (server/directory-picker.ts). Speculative, so a failed request
    // is dropped — the click builds its own panel.
    warm: () => void rpc.projectIconPickWarm({ id: project.id }).catch(() => {}),
    uploading: set.isPending,
  }
}

/** A drag in flight. `toIndex` is derived from `deltaY` every move — see lib/railReorder.ts. */
interface DragState {
  id: string
  fromIndex: number
  toIndex: number
  deltaY: number
  /**
   * The list the drag STARTED on, which the rail draws for as long as the square is held.
   *
   * `fromIndex` and `toIndex` are positions in this list and no other. The server now pushes a new
   * order the moment another tab makes one (api/board-stream.ts `refreshProjectList`), and drawing
   * that under a live drag would put a different project in the held slot and slide the wrong
   * neighbours aside. The drop still writes this list with the one move applied — the last
   * arrangement anyone made wins, which is what a whole-list write already means.
   */
  list: readonly ProjectCard[]
}

/**
 * A pointer-down that has not yet travelled far enough to BE a drag.
 *
 * The threshold is the whole reason this is separate state: a rail square is a link first, and
 * starting a drag on contact would mean every click landed a reorder before it navigated.
 */
const DRAG_THRESHOLD_PX = 4

/**
 * A click fires on the element a drag ENDED over, after pointerup. This flag swallows exactly that
 * one, and nothing later — a module-scoped stamp rather than state, so it survives the re-render the
 * drop causes without adding one of its own.
 */
let lastDragEndedAt = 0
function justDragged(): boolean {
  return Date.now() - lastDragEndedAt < 250
}

/**
 * The rail's counts: each project's queue (its badge) and Active band (its tooltip), keyed by project id.
 *
 * TWO SOURCES, one per kind of project. The project on screen has a live board in the store — the
 * same rows the sidebar is drawing a few hundred pixels to the right — so its badge is counted from
 * that, with the same two predicates, and can never lag the rail it sits beside. Every OTHER project is
 * a poll of the server's cached snapshots (`projectsRailCounts`, machine-wide, see
 * lib/queryKeyScope.ts), because the live feed is one socket per project and a rail that opened a
 * socket per square would be forty boards' worth of push for a number. Five seconds on the machine's own tab,
 * thirty elsewhere (railCountsPollMs): a badge for a project you are not looking at is a "go there" cue, not a
 * live readout. A project with no board on the
 * server has no count — it draws no badge, which is honest, rather than a zero, which is not. That is
 * now a transient state: the server opens every registered project within about a second of boot
 * (server/tenant-prime.ts), which is what ended having to click into each square before its badge
 * would appear.
 */
function useRailCounts(currentSlug: string | undefined, projects: readonly ProjectCard[], live: ProjectRailCounts | undefined): (project: ProjectCard) => ProjectRailCounts | undefined {
  const polled = useProjectCounts()
  const currentId = currentSlug === undefined ? undefined : projects.find((project) => project.slug === currentSlug)?.id
  return (project) => (project.id === currentId && live ? live : polled.data?.[project.id])
}

/** The board on screen's own counts, or undefined while no board is loaded or no project is on screen. */
function useLiveRailCounts(currentSlug: string | undefined, drawn: boolean): ProjectRailCounts | undefined {
  // Plain snapshots (hooks.ts § The board's threads, read without tracking): three filters over every
  // thread, Done ones included, are three walks nothing needs recorded.
  // Both board reads take `drawn`: while the rail is hidden, neither a delta nor a board arriving or being
  // cleared renders it (see ProjectRail below).
  const board = useBoardLoaded(drawn)
  const all = useBoardThreads(drawn)
  // THE SAME OVERLAYS THE SIDEBAR FOLDS IN (Sidebar.tsx), so the square's counts and the rows beside
  // it change on the same click: a just-sent steer leaves Queue for Running, a just-clicked Mark as done
  // leaves both. Read off the raw board instead, the badge kept the old count for the whole round-trip
  // while the sidebar had already moved. Hooks cannot be conditional, hence the empty list.
  const overlaid = useOptimisticallyPinned(useOptimisticallyArchived(useOptimisticallySteered(all)))
  const threads = currentSlug !== undefined && board ? overlaid : undefined
  const live = threads && { queued: threads.filter(boardQueuedThread).length, running: threads.filter(activeBandThread).length, asks: threads.filter(boardAskThread).length }
  useRefreshCountsOn(live)
  return live
}

const sameCounts = (a: ProjectRailCounts | undefined, b: ProjectRailCounts | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.queued === b.queued && a.running === b.running && a.asks === b.asks)

/**
 * THE BOARD IS READ HERE, AND THE COLUMN BELOW RE-RENDERS ONLY WHEN ITS THREE NUMBERS MOVE. Every delta to
 * any thread on the board is a new threads array, and a running thread sends several a second. The column
 * read the board itself until 2026-12-18, so each of those re-rendered every square with its Radix tooltip,
 * about fifteen components a project: with 22 projects and 12 running threads, 23,000 renders every 10s, on
 * a phone too, where the rail is mounted hidden. That kept the main thread busy enough to make typing in
 * the prompt box lag (dev build at 4x CPU throttle: idle main thread 35% busy, key events up to 144ms).
 * Reading here costs the three walks above per delta, and the column skips.
 *
 * AND WHILE THE RAIL IS NOT DRAWN IT TAKES NO DELTA AT ALL. RootLayout keeps it mounted where it is hidden (a
 * phone, under 800px, the grid, a phone's thread page), so coming back to it rebuilds nothing, and until
 * 2026-12-18 this wrapper still took every delta there: 12 renders in 15s on a phone's thread page with five
 * workers running (dev build), three walks over every thread each, for a column nobody could see. Hidden, it
 * subscribes to no board update: not a delta, and not a board arriving or being cleared (hooks.ts
 * useBoardThreads and useBoardLoaded `drawn`). The render that shows it again is the one
 * `useProjectRailShowing` flips, and that render reads the board as it is, so the squares come back with the
 * current counts in the same commit that draws them. What a hidden rail still hears is not the board: the
 * optimistic overlays below change on the reader's own click, and the column's project list and counts poll
 * keep answering, so the counts are the poll's latest when the rail comes back.
 *
 * Not React's `<Activity mode="hidden">` (React 19.2), which is built for this but costs more than it saves
 * here: it hides by unmounting every effect inside, which drops the counts poll's observer (on a phone's thread page
 * the only one) and the squares' icon retries, so the rail would come back drawing whatever counts the poll last
 * had before it asked again, the stale flash this must not have; and a hidden Activity still renders its
 * subtree for a changed context, only later. The rail's `display` is the wrapper's already. What it needed was
 * to stop listening, which is one argument to the read.
 */
export function ProjectRail() {
  // From the router's location, so a move to another project re-renders this and the column with it.
  const current = projectSlug(useLocation().pathname)
  return <RailColumn current={current} live={useLiveRailCounts(current, useProjectRailShowing())} />
}

const RailColumn = memo(function RailColumn({ current, live }: { current: string | undefined; live: ProjectRailCounts | undefined }) {
  const { data } = useProjectsList()
  /** The dotted square's press, its panel and its folder browser: the grid's and the phone's too. */
  const addProject = useAddProject()
  const [drag, setDrag] = useState<DragState | null>(null)
  /** The order the operator is looking at, which leads the server for the whole round trip. */
  const { optimistic, write: reorder } = useProjectsReorder()
  /** The square last right-clicked, and where: its menu (RailProjectMenu). A new `key` per click reopens it. */
  const [menu, setMenu] = useState<{ project: ProjectCard; x: number; y: number; key: number } | null>(null)
  const openMenu = useCallback((event: MouseEvent_<HTMLAnchorElement>, project: ProjectCard) => {
    event.preventDefault()
    setMenu({ project, x: event.clientX, y: event.clientY, key: Date.now() })
  }, [])
  // A read-and-answer session keeps the browser's own link menu: the server refuses every project action
  // to it (remote-gate.ts), so the rail's menu would offer nothing that works beyond the links.
  const onContextMenu = useMayChangeProjects() ? openMenu : undefined
  const bandRef = useRef<HTMLDivElement>(null)

  // Built-in Home stays pinned first; only user projects participate in drag reordering.
  const pinned = (data ?? []).filter((project) => project.builtin !== undefined)
  const movableData = (data ?? []).filter((project) => project.builtin === undefined)
  // A held square outranks both: its indices are positions in the list it was picked up from.
  const movable = drag?.list ?? optimistic ?? movableData
  const projects = [...pinned, ...movable]
  const countsFor = useRailCounts(current, projects, live)
  // Each square's own counts, the board's live one included, so the All projects square's badge is the
  // sum of the badges drawn under it.
  const allCounts = hasAllProjects(data)
    ? Object.fromEntries(projects.flatMap((project) => {
      const counts = countsFor(project)
      return counts ? [[project.id, counts] as const] : []
    }))
    : null
  // ⌘1–⌘9 count down the squares as drawn (lib/projectRail.ts railOrder), so each of the first nine says its
  // chord in its tooltip — in an app window only, where the chord is Frizz's (lib/shortcuts.ts).
  const keys = useShortcutContext()
  // The house always goes to the grid (lib/homeView.ts), so it is the current page only there — not on
  // the Console, and not on the launching project's unprefixed board, which names no slug either.
  const here = useLocation()
  // `/?thread=<slug>` is the launching project's board, not the grid (lib/router.ts isGridAddress).
  const onGrid = isGridAddress(here.pathname, here.search)
  /** A labeled sidebar or a column of squares: Settings' "Project sidebar", and the window's width (lib/projectRail.ts). */
  const labeled = useProjectRailLabeled()

  const startDrag = useCallback((event: PointerEvent_<HTMLAnchorElement>, index: number) => {
    // Left button only, and never on a modified click — ⌘/ctrl-click opens a new tab and must not be
    // hijacked into a reorder.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const anchor = event.currentTarget
    const startY = event.clientY
    const list = movable
    let started = false
    let latest: DragState | null = null
    let frame = 0

    const apply = (clientY: number) => {
      const band = bandRef.current
      // Auto-scroll near the band's edges, and FOLD the scroll into the delta: without it, dragging
      // to the top of a 29-project rail is impossible, because the slot you want is never on screen
      // at the same time as the square you are holding.
      let scrolled = 0
      if (band) {
        const bounds = band.getBoundingClientRect()
        const velocity = edgeScrollVelocity(clientY, bounds)
        if (velocity) {
          const before = band.scrollTop
          band.scrollTop += velocity
          scrolled = band.scrollTop - before
        }
      }
      scrollAccumulated += scrolled
      const deltaY = clientY - startY + scrollAccumulated
      latest = { id: list[index]!.id, fromIndex: index, toIndex: dropIndex(index, deltaY, list.length, labeled ? SIDEBAR_STEP_PX : undefined), deltaY, list }
      setDrag(latest)
    }

    let scrollAccumulated = 0
    const onMove = (moveEvent: PointerEvent) => {
      if (!started) {
        if (Math.abs(moveEvent.clientY - startY) < DRAG_THRESHOLD_PX) return
        started = true
        anchor.setPointerCapture(moveEvent.pointerId)
      }
      moveEvent.preventDefault()
      const clientY = moveEvent.clientY
      // Coalesce to one update per frame: the edge auto-scroll must also keep running while the
      // pointer is HELD STILL inside the zone, which a move-driven loop alone would never do.
      cancelAnimationFrame(frame)
      const tick = () => {
        apply(clientY)
        if (bandRef.current && edgeScrollVelocity(clientY, bandRef.current.getBoundingClientRect())) {
          frame = requestAnimationFrame(tick)
        }
      }
      frame = requestAnimationFrame(tick)
    }

    const onUp = () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
      setDrag(null)
      if (!started || !latest) return
      lastDragEndedAt = Date.now()
      const next = moveItem(list, latest.fromIndex, latest.toIndex)
      if (latest.fromIndex === latest.toIndex) return
      reorder(pinned, next)
    }

    window.addEventListener("pointermove", onMove, { passive: false })
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onUp)
  }, [movable, pinned, reorder, labeled])

  /**
   * The keyboard path, because a drag-only reorder is no reorder at all for anyone not using a mouse.
   *
   * Alt+Arrow rather than bare arrows: a bare ArrowUp on a focused link is how you SCROLL, and taking
   * it would make the rail a trap to tab through.
   */
  const onKeyDown = useCallback((event: KeyboardEvent_<HTMLAnchorElement>, index: number) => {
    if (!matchesShortcut(event, "moveProject")) return
    // On a focused square the chord is a move even with no slot to move to (a pinned square, either end of
    // the band): the pane steps the queue on the same chord unless something took it (ThreadPane.tsx).
    event.preventDefault()
    const to = index + (event.key === "ArrowUp" ? -1 : 1)
    if (index < 0 || to < 0 || to >= movable.length) return
    const next = moveItem(movable, index, to)
    reorder(pinned, next)
    // Focus follows the square, not the slot — otherwise a second press moves whatever landed here.
    requestAnimationFrame(() => {
      bandRef.current?.querySelectorAll<HTMLElement>("a[data-rail-reorderable]")[to]?.focus()
    })
  }, [movable, pinned, reorder])

  return (
    <nav
      aria-label="Projects"
      data-project-rail
      data-arrow-column="projects"
      data-rail-style={labeled ? "labeled" : "icons"}
      className={`fixed inset-y-0 left-0 ${Z_CHROME} flex flex-col border-r border-border bg-panel/60 py-3 max-columns:hidden phone:hidden ${
        labeled ? LABELED_RAIL_WIDTH_CLASS : `items-center ${RAIL_WIDTH_CLASS}`
      }`}
    >
      {/* A HOME GLYPH, not the Frizz mark. Two reasons, and the second is why it stopped being the
          mark: this slot is a destination ("all projects"), and the wordmark said whose app you are
          in — which the rail's own presence already says. And `favicon.svg` carries an feDropShadow
          inside a 512 viewBox with 16px of bleed around a 480 tile, so at 26px it cast a soft shadow
          DOWN onto the first project square. A stroke glyph paints only its own strokes.
          ALWAYS THE GRID, through PROJECTS_HREF rather than `/`, which with the rail on forwards to the
          board this browser last showed (routes.tsx GridRoute), and with it off to a kept Console. It
          followed the kept home until 2026-10-27, and wore the Console's queue count while that was the
          Console; the grid's All projects tile carries that count (ProjectGrid.tsx AllProjectsTile).
          Its label is "Projects", the grid's own name. It read "All projects" until 2026-11-11, when the
          grid's way to the Console took that name, and one name cannot point at two pages. */}
      {/* Labeled, the row says its own name, so it carries no tooltip repeating it. */}
      {/* Labeled, the column's 8px inset is on each part rather than on the nav, so the scroll band below can
          span the full width: its overflow clips at its own edge, and a row's reach (SIDEBAR_HIT_BAND) has to
          run to the column's. */}
      <div className={labeled ? "px-2" : "contents"}>
        <Tooltip side="right" label="Projects" disabled={labeled}>
          <Link
            to={PROJECTS_HREF}
            aria-label="Projects"
            aria-current={onGrid ? "page" : undefined}
            data-rail-home
            data-arrow-nav="projects"
            className={labeled ? `${SIDEBAR_ROW} ${SIDEBAR_HIT_HEAD} ${onGrid ? "bg-elevated text-fg" : "text-muted-80"}` : `${RAIL_ACTION} ${RAIL_HIT_HEAD}`}
          >
            {labeled ? (
              <>
                <span className={SIDEBAR_ICON_SLOT}><House size={SIDEBAR_ICON} className={SIDEBAR_HOUSE_NUDGE} /></span>
                Projects
              </>
            ) : (
              <House size={RAIL_ICON} />
            )}
          </Link>
        </Tooltip>
      </div>
      <hr className={`shrink-0 border-0 border-t border-border ${labeled ? "mx-2 mt-2" : "mt-2.5 w-6"}`} />

      {/* Keep both insets inside the scroller so rows clip at the rules, not short of them. */}
      <div
        data-scroll-view="one"
        ref={bandRef}
        className={`frizz-rail-scroll z-[1] flex w-full min-h-0 flex-1 flex-col overflow-y-auto ${labeled ? "gap-0.5 px-2 py-2" : "items-center gap-2 py-2.5"}`}
      >
        {allCounts ? <RailAllProjects projects={projects} counts={allCounts} current={isConsolePath(here.pathname)} labeled={labeled} /> : null}
        {pinned.map((project, index) => (
          <RailLink
            key={project.id}
            project={project}
            index={index}
            current={project.slug === current}
            counts={countsFor(project)}
            drag={drag}
            pinned
            labeled={labeled}
            hint={projectHint(index, keys)}
            onPointerDown={startDrag}
            onKeyDown={onKeyDown}
            onContextMenu={onContextMenu}
          />
        ))}
        {movable.map((project, index) => (
          <RailLink
            key={project.id}
            project={project}
            index={index}
            current={project.slug === current}
            counts={countsFor(project)}
            drag={drag}
            labeled={labeled}
            hint={projectHint(pinned.length + index, keys)}
            onPointerDown={startDrag}
            onKeyDown={onKeyDown}
            onContextMenu={onContextMenu}
          />
        ))}
        {addProject && labeled ? (
          <button
            type="button"
            disabled={addProject.choosing}
            onPointerEnter={addProject.warm}
            onFocus={addProject.warm}
            onClick={addProject.start}
            className={`${SIDEBAR_ROW} ${SIDEBAR_HIT_BAND} text-muted-70 disabled:opacity-50`}
          >
            <span className={SIDEBAR_ICON_SLOT}><Plus size={SIDEBAR_ICON} /></span>
            Add project
          </button>
        ) : addProject ? (
          <Tooltip side="right" label="Add a project">
            <button
              type="button"
              disabled={addProject.choosing}
              onPointerEnter={addProject.warm}
              onFocus={addProject.warm}
              onClick={addProject.start}
              aria-label="Add a project"
              // A DOTTED squircle, matching the project squares' own `rounded-[30%]` so it reads as the empty
              // slot at the end of the list it is. Dotted and not dashed: at 40px a dashed border resolves into
              // four long strokes that read as a frame, where dots read as "nothing here yet". It is the band's
              // last square, and scrolls with the list, since 2026-12-10; it stood fixed under the band until
              // then, 52px of the column's height that a long list could never use.
              className={`${RAIL_HIT_ADD} relative flex h-10 w-10 shrink-0 items-center justify-center rounded-[30%] border border-dotted border-border-strong text-muted-80 outline-none transition-colors hover:border-accent hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60 disabled:opacity-50`}
            >
              <Plus size={16} />
            </button>
          </Tooltip>
        ) : null}
      </div>

      <RailFoot labeled={labeled} />
      <ProjectRailEdgeToggle shown />
      {addProject?.dialog}
      {menu ? <RailProjectMenu key={menu.key} project={menu.project} x={menu.x} y={menu.y} home={homeDirOf(data)} /> : null}
    </nav>
  )
}, (a, b) => a.current === b.current && sameCounts(a.live, b.live))

/**
 * A rail square's own menu, opened by a right-click where the pointer is, as a native context menu opens:
 * the project's ways out and its Project settings… (ProjectActions.tsx), the same items as
 * the home grid's ⋯.
 * It replaces the browser's link menu on a link, so it opens with that menu's two rows, opening the
 * project in a new tab and copying its address, in the same group as Open on GitHub: all three are ways out.
 *
 * It stays MOUNTED after it closes, until the next right-click replaces it: the dialog an item opens is
 * hosted here, and the click that opens one is the click that closes the menu. Closed, it draws nothing.
 * The anchor is a zero-size point at the click, fixed to the viewport, which the rail itself is too.
 */
function RailProjectMenu({ project, x, y, home }: { project: ProjectCard; x: number; y: number; home: string | undefined }) {
  const actions = useProjectActions(project, home)
  const [open, setOpen] = useState(true)
  const href = new URL(projectHref(project.slug), location.origin).href
  const copyLink = () => {
    copyTextToClipboard(href)
      .then(() => showToast("Link copied"))
      .catch((error) => showToast(`Couldn’t copy: ${(error as Error).message.slice(0, 80)}`))
  }
  // Opened by the right-click itself, so there is no onOpenChange(true) to warm the picker from.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => actions?.warm(), [])
  if (!actions) return null
  return (
    <>
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger asChild>
          <span aria-hidden data-rail-project-menu-anchor className="pointer-events-none fixed size-0" style={{ left: x, top: y }} />
        </MenuTrigger>
        <MenuContent align="start" sideOffset={2}>
          <ProjectMenuItems
            items={[
              { key: "tab", label: "Open in a new tab", icon: ExternalLink, group: "open", run: () => window.open(href, "_blank", "noopener,noreferrer") },
              { key: "copy", label: "Copy link", icon: Copy, group: "open", run: copyLink },
              ...actions.items,
            ]}
          />
        </MenuContent>
      </Menu>
      {actions.host}
    </>
  )
}

/**
 * SHOW OR HIDE THE PROJECT SIDEBAR (maintainer 2026-12-07): the knob on its line that every column hides with (EdgeKnob.tsx), wherever the rail
 * could stand (lib/projectRail.ts useProjectRailCanStand: 800px and up, never a phone, never the grid).
 * Shown, it is on the rail's right border, and the nav carries it, so it follows the column between names
 * and squares. Hidden, the rail is not mounted, and RootLayout (routes.tsx) draws it on the window's left
 * edge, the line the rail would stand on, with the dot inside the window and the open knob 2px in from it.
 * It led the status row for a day (maintainer 2026-12-08).
 *
 * It shows or hides the rail on THIS page, and the address says so (lib/projectRail.ts PROJECTS_PARAM), so a
 * reload, Back or a copied link keeps it. Settings' "Project sidebar" is what every page starts from, and the
 * knob leaves it alone: it flipped that machine setting until 2026-12-08, which hid the rail in every tab.
 */
export function ProjectRailEdgeToggle({ shown = false }: { shown?: boolean }) {
  const canStand = useProjectRailCanStand()
  const setShown = useSetProjectRailShown()
  const href = useProjectRailHref(!shown)
  if (!canStand) return null
  return (
    <EdgeKnob
      icon={shown ? PanelLeftClose : PanelLeftOpen}
      label={shown ? "Hide project sidebar" : "Show project sidebar"}
      side="right"
      data-project-rail-toggle={shown ? "shown" : "hidden"}
      href={href}
      onToggle={() => setShown(!shown)}
      // Shown, the dot is centered on the nav's border, its outermost pixel, as the pane's knobs are on theirs,
      // but the button reaches only OUTWARD, 13px over the page: inside the line stand the rail's own rows and
      // squares, each of which owns the column's full width (railSettings.e2e.test.ts scanColumn), and a click
      // on the edge of a badge at mid-height would otherwise hide the rail. So the dot starts at the button's
      // left edge, which is the nav's outer edge, and moves left by half its width and the half pixel to the
      // line's center: 4.5px at rest and 13.5px open, on the size's own curve, so its center holds still as
      // it opens. The half of it over the rail takes the pointer only while the knob is open. (An absolute
      // child's `right` counts from inside the nav's border, so -14px puts the button's right edge 13px past
      // the nav's.)
      // Hidden, the line is the window's edge: a 16px hit area there, inside the board's 16px inset, the dot
      // against the edge and the open knob 2px in from it, so it opens whole.
      // On both lines, in full screen, it stands over 56px of the strip that peeks the sidebar
      // (ThreadPane.tsx `data-pane-edge`), which keeps the rest of the window's height.
      className={shown
        ? "absolute -right-[14px] top-1/2 w-[13px] -translate-y-1/2 justify-items-start"
        : `fixed left-0 top-1/2 ${Z_CHROME} w-4 -translate-y-1/2 justify-items-start`}
      knobClassName={shown
        ? "-translate-x-[4.5px] pointer-events-none group-hover:pointer-events-auto group-hover:-translate-x-[13.5px] group-focus-visible:-translate-x-[13.5px]"
        : "group-hover:translate-x-[2px] group-focus-visible:translate-x-[2px]"}
    />
  )
}

/**
 * THE RAIL'S FOOT: usage, reload, then Settings, pinned under the scrolling band as the house is pinned over it.
 * As squares, each is 32px tall with no gap between them (lib/railControls.ts RAIL_ACTION), and the add
 * slot is the band's last square rather than the foot's first (maintainer 2026-12-10, of a foot that took 221px
 * of the column).
 *
 * The gear is LAST, in the window's bottom-left corner. Reload sits above it and is always drawn
 * (RestartFrizzButton), grayed while there is nothing to install, and the usage gauge above that (QuotaBar.tsx),
 * which is always drawn too. All three are the machine's, not a project's. A hairline sets them apart from the
 * list, as the one under the house does at the top, so the column reads house │ projects │ controls.
 *
 * Rendered only while the rail actually shows. The rail stays MOUNTED below 800px and on a phone (hidden
 * by its classes, so a narrower window does not rebuild it), and those are the widths where the status
 * row draws its own usage, reload and gear; drawing them here too would mount a second update control, with
 * its own click state and its own failure card, and a second quota poll, inside a hidden column. It stays
 * mounted on the `/` grid too (routes.tsx RootLayout hides its wrapper), and there the foot must be gone for
 * another reason: the reload button's and the gauge's panels are portaled, so a card opened here would float
 * over the grid.
 *
 * The gear opens Settings through the store, which App hosts. Every page that draws a showing rail is an
 * App page — a board, the Console, a thread full screen — since the rail is hidden on the `/` grid and on a
 * phone's thread page (lib/projectRail.ts routeShowsRail).
 */
function RailFoot({ labeled }: { labeled: boolean }) {
  const showing = useProjectRailShowing()
  const keys = useShortcutContext()
  if (!showing) return null
  return (
    // The hairline's 10px each side is the head's (the house's `mt-2.5` over it, the band's `pt-2.5` under
    // it). Labeled, the rows sit 2px apart as the list's own do.
    <div data-rail-foot className={`flex w-full shrink-0 flex-col ${labeled ? "px-2" : "items-center"}`}>
      <hr className={`shrink-0 border-0 border-t border-border ${labeled ? "mb-2 w-full" : "mb-2.5 w-6"}`} />
      {/* The three 17px marks round half a pixel low in a 32px row. */}
      <div className={labeled ? "flex w-full flex-col gap-0.5" : "flex flex-col items-center [&_button>svg]:-translate-y-[0.5px]"}>
        <QuotaGauge placement={labeled ? "sidebar" : "rail"} />
        <RestartFrizzButton placement={labeled ? "sidebar" : "rail"} />
        {/* Labeled, the tooltip is for the shortcut: the row already says "Settings". */}
        <Tooltip side="right" label="Settings" shortcut={shortcutHint("settings", keys)}>
          <button
            type="button"
            aria-label="Settings"
            data-rail-settings
            onClick={() => (store.showSettings = true)}
            className={labeled ? `${SIDEBAR_ROW} ${SIDEBAR_HIT_GEAR} text-muted-80` : `${RAIL_ACTION} ${RAIL_HIT_GEAR}`}
          >
            {labeled ? (
              <>
                <span className={SIDEBAR_ICON_SLOT}><SettingsIcon size={SIDEBAR_ICON} aria-hidden="true" /></span>
                Settings
              </>
            ) : (
              <SettingsIcon size={RAIL_ICON} aria-hidden="true" />
            )}
          </button>
        </Tooltip>
      </div>
    </div>
  )
}

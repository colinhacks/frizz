import React, { Fragment, useState, type CSSProperties, type ReactNode } from "react"
import { proxy, useSnapshot } from "valtio"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertTriangle, Check, Download, RefreshCw, Undo2, X } from "lucide-react"
import type { BootView } from "@frizz/shared"
import {
  canRestart,
  canUpdateRestart,
  FRIZZ_SUPERVISOR_STATUS_WAKE_EVENT,
  FrizzAlreadyCurrent,
  isPreparingUpdate,
  RELOAD_AFTER_UPDATE_RESTART,
  requestFrizzRestart,
  requestFrizzUpdateCheck,
  requestFrizzUpdateRestart,
  restartFailureCopy,
  restartFailureOutcome,
  shouldReloadForNewBuild,
  UPDATE_RESTART_FROM_VERSION,
  type RestartFailureOutcome,
  frizzBuildIdentity,
  type FrizzSupervisorStatus,
} from "../api/restart.ts"
import { SUPERVISOR_STATUS_KEY, useSupervisorStatus } from "../api/supervisorStatus.ts"
import { showToast, store } from "../store.ts"
import { rpc } from "../api/rpc.ts"
import { changelogQueryKey, pendingSummaries } from "../lib/changelog.ts"
import { PACKAGE_LABEL } from "../lib/changelogNav.ts"
import { STATUS_ROW_ACTION, STATUS_ROW_ICON } from "../lib/statusRow.ts"
import { RAIL_ACTION, RAIL_HIT_RELOAD, RAIL_ICON, SIDEBAR_HIT_RELOAD, SIDEBAR_ICON, SIDEBAR_ICON_SLOT, SIDEBAR_ROW } from "../lib/railControls.ts"
import { AnchoredLayer, type AnchorRect, type LayerSize, type Viewport } from "./ui/AnchoredLayer.tsx"
import { BootSteps, bootViewFraction, useTickingSteps } from "./BootProgress.tsx"
import { navigate } from "../lib/navigation.ts"
import { relativeAge } from "../lib/activityTime.ts"
import { useNowMs } from "../lib/liveClock.ts"

// RefreshCw's arrowheads advance clockwise, matching Tailwind's clockwise animate-spin keyframes.
// Keep this exported contract covered by the focused component test when either icon or animation changes.
export const UPDATE_RESTART_ICON_ROTATION = "clockwise"

/**
 * The update stays actionable for every newer package, but the passive badge is reserved for a new
 * release line: 0.12.x -> 0.13.0, or 1.x -> 2.0.0. Unknown versions fail quiet rather than turning
 * the status-row accent into a permanent generic update light.
 */
export function isBadgeRelease(currentVersion: string | undefined, updateVersion: string | undefined): boolean {
  const releaseLine = (value: string | undefined): [major: number, minor: number] | null => {
    const match = value && /^v?(\d+)\.(\d+)\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.exec(value)
    return match ? [Number(match[1]), Number(match[2])] : null
  }
  const current = releaseLine(currentVersion)
  const update = releaseLine(updateVersion)
  return current !== null && update !== null && (current[0] !== update[0] || current[1] !== update[1])
}

/**
 * What an update would install, for every mark that announces one: nothing, a patch, or a new release
 * line. `update` is `canUpdateRestart` (the verb is wired and the launcher has not said it is current),
 * and only a version the launcher has NAMED is news. The registry launcher names only a version npm has
 * that is newer than the running one, and clears it once an update commits or it goes back from one
 * (src/production.ts). frizz-dev names the checkout's commit while it has moved past the running build
 * (src/source-update.ts), never a release line, so it reads as a patch.
 *
 * Each surface picks which kinds it marks, and none decides "is there news" for itself: until
 * 2026-11-30 the desktop button, the phone gear and the phone Settings row each had their own predicate.
 * - The desktop button (RestartActionButton) dots a release line only. It shows a patch anyway: grayed
 *   out when Frizz is up to date, full strength when anything newer is out.
 * - The phone gear (MobileBoard.tsx) and the "Update Frizz" row it leads to (SettingsDrawer.tsx
 *   MobileUpdateRow) dot either kind. The gear looks the same either way, so it is the phone's only sign
 *   of an update. It dotted a release line only from 2026-10-08 to 2026-11-30 (#116), and in that time it never
 *   lit: frizz-server shipped some 50 patches and no new release line.
 */
export type UpdateNews = "none" | "patch" | "releaseLine"

export function updateNews({ update, version, updateVersion }: { update: boolean; version?: string; updateVersion?: string }): UpdateNews {
  if (!update || !updateVersion) return "none"
  return isBadgeRelease(version, updateVersion) ? "releaseLine" : "patch"
}

// The generic spelling, kept for a launcher that has not named the target yet: a registry launcher
// whose registry probe has not answered, frizz-dev before its first reading of the checkout, and an
// older launcher that never names one. A launcher that HAS observed a newer version gets the specific
// sentence below instead, which is what actually tells the operator they are behind.
const updateCopy = "Install the latest version of Frizz. Your running threads will not be affected."
const newerVersionCopy = "A newer version of Frizz is available. Your running threads will not be affected."
const restartCopy = "Restart Frizz. Your running threads will not be affected."
// True of a registry launcher that has confirmed it is current AND of a legacy supervisor with no
// update verb at all, which is why it does not claim "the latest version".
const currentCopy = "There is no newer version of Frizz to install."
// The launcher installed `rejected`, it kept stopping, and the launcher went back (FrizzSupervisorStatus
// .rejectedUpdate). The control is greyed as when up to date, and "nothing newer to install" would be
// false: there is something newer, and it did not stay up.
export const UPDATE_UNDONE = "Update undone"
// The command that started Frizz has a newer version too (FrizzSupervisorStatus.launcherUpdate), and
// the Update button cannot reach it: that process holds the port, the terminal and the remote address,
// and only starting it again replaces it. So the popover says how, under whatever else it says. Not
// on the phone's row: a phone cannot stop the terminal Frizz runs in.
//
// It is its own section, labelled with the name the Changelog gives the package and both of its versions,
// because its numbers are a different series from the server's: a popover reading "0.15.68 → 0.15.70"
// under its heading and then "a newer version, 0.13.28" in a sentence left an operator unable to tell
// which number was which (colinhacks/frizz#203, 2026-12-02).
//
// The launcher names the commands (FrizzSupervisorStatus.launcherUpdateCommands), the same ones its own
// terminal prints. One from before `npx frizz restart` names none and is told to stop and start again;
// there a global install (launcherGlobalInstall) gets its own sentence, since `npx frizz` would run the
// new launcher once and the `frizz` the operator types next would still be the old one.
// A source checkout never names a launcher update, so it never shows this section. Each command is held
// on one line (a browser breaks `npm i -g` after its hyphen), and the wrap leaves no word on its own.
const launcherCopy = (commands: readonly string[] | undefined, global: boolean) => {
  const line = (command: string) => <span className="whitespace-nowrap">{command}</span>
  if (commands?.length) return <>Can't be updated from here. Run {commands.map((command, index) => <Fragment key={command}>{index > 0 ? ", then " : null}{line(command)}</Fragment>)}.</>
  return global
    ? <>Can't be updated from here. Stop Frizz, run {line("npm i -g frizz@latest")}, then start it again.</>
    : <>Can't be updated from here. Stop Frizz and run {line("npx frizz")} again.</>
}
// While an update downloads ahead of its restart (FrizzSupervisorStatus.progress, kind "prepare").
export const PREPARING_COPY = "Frizz keeps running while the update gets ready. The restart afterwards takes a few seconds."
const undoneCopy = (rejected: string, version: string | undefined) =>
  `Frizz ${rejected} kept stopping after it was installed, so ${version ?? "the version before it"} is running again. The next version will be offered here.`

// The one anchor both panels that hang off this button use: the button's LEFT edge, opening RIGHTWARD
// into the gutter and the workpane beyond it. The button sits at the right end of the status row above
// the prompt box, so beside the queue there is always a workpane's width to its right and never enough
// room to its left for a 23rem panel — a right-0 anchor pushed it off-screen back when this control was
// corner chrome, and would still push it across the sidebar now. (The stacked layout, where the sidebar
// is the page's full width, is the one place it has to slide back: anchoredPanelPlacement.)
//
// AT THE PROJECT RAIL'S FOOT (from 2026-11-30, while the rail shows) the button stands at the bottom of the
// window, so its panels open to its RIGHT, out over the page, and hang upward from an arrow on its left
// edge (rightPanelPlacement, PANEL_ARROW_RIGHT). Everything below about the row's arrow is the row's.
//
// BOTH PANELS ARE PORTALED TO <body> (AnchoredPanel, below), at the anchored-popover tier. They were
// `absolute z-50` inside the status row until 2026-10-30, on the belief that z-50 was a root-level z
// there. It was not: the sidebar column is `position: sticky`, and a sticky box is a stacking context of
// its own even with no z-index, so the panel's z-50 ranked only against the sidebar's own contents. The
// sidebar as a whole paints at z-auto, under every positioned layer the workpane draws after it, so the
// popover spilled out over the queue and went under each card's sticky z-10 header and under its user
// bubbles while the card's plain body showed through beside them (maintainer 2026-10-30, on the Console). The sidebar keeps no z-index on purpose (Sidebar.tsx), so the panel leaves it.
// This button renders only on the desktop shell, which the phone shell replaces at 700px; the phone's
// update lives on its Settings page (MobileUpdateRow in SettingsDrawer.tsx), and its failure card
// renders inline there (`mobile`), not off this anchor.
//
// The panel's left edge sits PANEL_ARROW_GEOMETRY.panelLeft (-17px) from the button's wrapper, and that
// offset is DERIVED from the arrow, not chosen: PANEL_ARROW below carries the arithmetic and the
// readings. It is not the offset that lines the panel's own edge up with anything — the panel hangs
// 11px further left than the button's box, which is what it costs to put the arrow's base on a straight
// run of border while its apex stays on the mark. The 0.65rem drop clears the arrow's 7px tent.
//
// Out of the row, the panel has to bring two things the row used to give it. `relative`: PANEL_ARROW is
// measured from the PANEL's padding edge, and without it the arrow measured from the portal's wrapper
// instead and sat 1px up and 1px left. And the row's type: App's `text-sm` leading at the row's own
// 12px. <body> is 13px at 1.5, which grew the heading's line box by 0.93px and moved the chip centred on
// it (measured against the in-row panel, 2026-10-30).
const ANCHORED_PANEL = "relative text-left font-sans text-[12px] leading-[calc(1.25/0.875)]"
const PANEL_DROP = "0.65rem"

// ONE arrow for both panels; only the border tone differs. Every number is measured, and the two that
// look arbitrary are the two the old spelling (`-top-1.5 left-1.5`) got wrong — it drew the left foot
// 4.51px from the panel's edge, 7.5px INSIDE the card's own 12px corner arc, so the tent grew straight
// out of the curve with no flat border to its left and the corner read as bent (maintainer, 2026-08-26).
//
// `left-4`: a 12px square rotated 45° spans 16.97px, so its feet sit 8.49px either side of the apex.
//   An absolute offset is measured from the PADDING edge, 1px inside the border, so the left foot lands
//   1 + 16 - 8.49 = 14.51px from the panel's left edge and clears the `rounded-xl` 12px arc by 2.5px.
// `-top-[7px]`: 1px border + 6px half-square puts the square's CENTRE on the panel's border-box top, so
//   the base diagonal lies along the top border and the arrow's own fill covers it. `-top-1.5` sat that
//   centre 1px lower, leaving 1px of border painted across the base as a notch at each foot.
// `panelLeft: -17` follows: the apex is at panelLeft + 1 + 16 + 6, and the mark it points at is the
//   button's 12px glyph centre, 6px into the wrapper that STATUS_ROW_ACTION's `-mx-1.5` ink trim
//   (lib/statusRow.ts) leaves behind — so panelLeft = 6 - 23 = -17.
// `--panel-shift`: how far AnchoredPanel pulled the panel LEFT to keep it on screen (0 almost always —
//   see anchoredPanelPlacement). The arrow moves back right by the same amount, so the apex stays on
//   the mark while the card slides under it.
//
// RE-DERIVE, don't re-guess, if the corner radius, the arrow size, the panel border or that ink trim
// moves. `nub scripts/shot.mjs http://localhost:<vite>/restart-frizz-button-fixture.html?failure
// out.png --clip=.rotate-45 --pad=18 --dsf=8` is the crop that shows the join.
const PANEL_ARROW = "absolute -top-[7px] left-4 h-3 w-3 translate-x-[var(--panel-shift,0px)] rotate-45 border-l border-t bg-elevated"

// THE RAIL'S ARROW: the same tent turned to point LEFT, for the panel that opens beside the button at the
// project rail's foot (2026-11-30). `border-l border-b` because rotate-45 turns the square's bottom-left
// corner to the left. `-left-[7px]` puts the square's center on the panel's left border edge, as `-top-[7px]`
// does above, and `--panel-arrow-top` (placeRightPanel) puts its center on the button's glyph whatever
// height the panel grows to.
const PANEL_ARROW_RIGHT = "absolute -left-[7px] top-[var(--panel-arrow-top,0px)] h-3 w-3 rotate-45 border-b border-l bg-elevated"

/**
 * Which way a panel hangs off the button: `below` it in the status row (PANEL_ARROW), or to its `right` at
 * the project rail's foot (PANEL_ARROW_RIGHT), where below is off the bottom of the window.
 */
export type PanelSide = "below" | "right"
const arrowFor = (side: PanelSide) => (side === "right" ? PANEL_ARROW_RIGHT : PANEL_ARROW)

/**
 * The same geometry as numbers, in CSS px, so the focused test can check the ARITHMETIC above rather
 * than the literals it happens to compile to. Keep the two in step — the test asserts both.
 */
export const PANEL_ARROW_GEOMETRY = {
  /** `h-3 w-3`: the square `rotate-45` turns into the tent. */
  square: 12,
  /** The panel's own border. An absolute offset is measured from the padding edge, just inside it. */
  border: 1,
  /** `rounded-xl` on PANEL_SURFACE — the arc the base has to clear. */
  radius: 12,
  /** `left-4` on PANEL_ARROW. */
  left: 16,
  /** `-top-[7px]` on PANEL_ARROW. */
  top: -7,
  /** The panel's left edge against the button's wrapper, as AnchoredPanel places it. */
  panelLeft: -17,
  /** The mark: the button's glyph centre, 6px into the wrapper STATUS_ROW_ACTION's ink trim leaves. */
  markCentre: 6,
} as const

// Width is per-panel and each panel applies EXACTLY ONE of these — never both. Tailwind resolves a
// same-property collision by CSS source order, not class order, so stacking two `w-*` utilities on
// one element is a coin flip (the same trap lib/overlaySurface.ts documents for `z-*`).
//
// 23rem holds the popover's one sentence. The failure card is wider because its content is BUILD
// OUTPUT: at 23rem, ~45 mono characters fit per line, so each ~110-character snapshot path wrapped
// across three lines and a routine typecheck failure became 20 wrapped lines — which pushed the one
// `error TS…` line that says what actually broke below the scroll fold. At 34rem the same failure
// reads in about half that, so the actionable line is visible without scrolling.
const POPOVER_WIDTH = "w-[min(23rem,calc(100vw-1.5rem))]"
const NOTICE_WIDTH = "w-[min(34rem,calc(100vw-1.5rem))]"

// Both panels are OPAQUE. Anything anchored here hangs over the sidebar list and the dispatch
// composer, and a tinted-but-transparent fill let every one of those lines read straight through the
// text on top of it — the failure message became unreadable exactly when it mattered most
// (maintainer, 2026-08-01, on a wall of build log over the board). Same contract as lib/overlaySurface.ts states for portal menus: opaque from the
// first painted frame.
const PANEL_SURFACE = "rounded-xl bg-elevated p-3.5 shadow-xl shadow-shadow-ink/45"

export function UpdateRestartPopover({
  open,
  update,
  current = false,
  version,
  updateVersion,
  rejected,
  launcherVersion,
  launcherUpdate,
  launcherGlobalInstall = false,
  launcherUpdateCommands,
  preparing,
  side = "below",
  check,
  news = [],
}: {
  open: boolean
  update: boolean
  /** Nothing to install: the greyed button's popover says so instead of offering a verb. */
  current?: boolean
  /** The running application-server version. Absent keeps legacy/monolithic versionless UI unchanged. */
  version?: string
  /** The newer application-server version, once the launcher has observed one. */
  updateVersion?: string
  /** A version the launcher installed and went back from. Read only while nothing is offered. */
  rejected?: string
  /** The running launcher's version, shown beside `launcherUpdate` so the two read as one pair. */
  launcherVersion?: string
  /** A newer version of the launcher itself, which only starting Frizz again installs. */
  launcherUpdate?: string
  /** The launcher is a global install, which `npx frizz` does not replace: the section says to reinstall it. */
  launcherGlobalInstall?: boolean
  /** What to run to get `launcherUpdate`, in order. Absent from a launcher too old to name it. */
  launcherUpdateCommands?: readonly string[]
  /** The update is downloading ahead of its restart: the launcher's checklist instead of the verb. */
  preparing?: BootView
  /** Which way the panel hangs off the button, and so which way its arrow points. */
  side?: PanelSide
  /** Up to date, and a click looks again: the state of that look, for the line under the copy. */
  check?: { checking: boolean; checked: string | null; error?: string }
  /** What the offered update brings: the opening line of each release's notes, newest first. */
  news?: readonly { version: string; summary: string }[]
}) {
  if (!open) return null
  if (preparing) {
    return (
      <div
        id="update-restart-popover"
        role="tooltip"
        aria-label={preparing.title}
        data-preparing
        className={`${ANCHORED_PANEL} ${POPOVER_WIDTH} ${PANEL_SURFACE} border border-border-strong`}
      >
        <span aria-hidden="true" className={`${arrowFor(side)} border-border-strong`} />
        <div className="relative flex items-center gap-2.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-fg/10 text-fg">
            <Download aria-hidden="true" size={14} strokeWidth={2.25} />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="text-[13px] font-semibold tracking-[-0.01em] text-fg">{preparing.title}</span>
            {version && updateVersion ? <span className="font-mono text-[11px] leading-snug text-muted">{`${version} → ${updateVersion}`}</span> : null}
          </div>
        </div>
        <BootSteps steps={preparing.steps} className="relative mt-3 leading-[1.55]" />
        <p className="relative mt-2.5 text-[12px] leading-relaxed text-muted">{PREPARING_COPY}</p>
      </div>
    )
  }
  const undone = current ? rejected : undefined
  const action = undone ? UPDATE_UNDONE : current ? "Frizz is up to date" : update ? "Update Frizz" : "Restart Frizz"
  // Name the newer version only on the verb that installs it: in plain-restart mode the board is
  // confirmed current, so `updateVersion` is never present there anyway.
  const newer = update ? updateVersion : undefined
  return (
    <div
      id="update-restart-popover"
      role="tooltip"
      aria-label={action}
      // The arrow's apex tracks the button's glyph; PANEL_ARROW owns the geometry.
      className={`${ANCHORED_PANEL} ${POPOVER_WIDTH} ${PANEL_SURFACE} border border-border-strong`}
    >
      <span aria-hidden="true" className={`${arrowFor(side)} border-border-strong`} />
      <div className="relative flex items-center gap-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-fg/10 text-fg">
          {/* Not the check: that says all is well, and this says the launcher took an update back. */}
          {undone ? <Undo2 aria-hidden="true" size={14} strokeWidth={2.25} /> : current ? <Check aria-hidden="true" size={14} strokeWidth={2.25} /> : <RefreshCw aria-hidden="true" size={14} strokeWidth={2.25} />}
        </span>
        <div className="flex min-w-0 flex-col">
          <span className="text-[13px] font-semibold tracking-[-0.01em] text-fg">{action}</span>
          {version && (
            // Always mono, whatever the board font: version numbers are identifiers, not prose.
            <span className="font-mono text-[11px] leading-snug text-muted">{newer ? `${version} → ${newer}` : version}</span>
          )}
        </div>
      </div>
      <p className="relative mt-2.5 text-[12px] leading-relaxed text-muted">{undone ? undoneCopy(undone, version) : current ? currentCopy : update ? (newer ? newerVersionCopy : updateCopy) : restartCopy}</p>
      {newer && news.length > 0 ? <UpdateNews news={news} /> : null}
      {current && check ? (
        <p data-update-check className={`relative mt-2 text-[12px] leading-relaxed ${check.error && !check.checking ? "text-danger" : "text-muted"}`}>
          {check.checking ? "Checking for updates…" : check.error ?? `${check.checked ? `Checked ${check.checked}. ` : ""}Click to check again.`}
        </p>
      ) : null}
      {launcherUpdate && (
        <div data-launcher-update className="relative mt-2.5 border-t border-border/60 pt-2.5">
          <p className="flex items-baseline gap-1.5">
            <span className="text-[12px] font-semibold text-fg">{PACKAGE_LABEL.shell}</span>
            <span data-launcher-versions className="font-mono text-[11px] text-muted">{launcherVersion ? `${launcherVersion} → ${launcherUpdate}` : `${launcherUpdate} available`}</span>
          </p>
          <p className="mt-1 text-pretty text-[12px] leading-relaxed text-muted">{launcherCopy(launcherUpdateCommands, launcherGlobalInstall)}</p>
        </div>
      )}
    </div>
  )
}

// The two newest releases' opening lines, in full: the popover is for deciding whether to update NOW, and
// that is what the newest notes are for. Older releases in the same jump are left to the changelog (⌘K, or
// the toast the update leaves); the version range above says how far the jump goes. No heading and no
// count: the version beside each line says what it is. Text only, because this panel is a tooltip: it opens
// on hover and focus, and closes when focus moves on, so nothing in it can take a click.
const NEWS_SHOWN = 2

function UpdateNews({ news }: { news: readonly { version: string; summary: string }[] }) {
  return (
    <div data-update-news className="relative mt-2.5 border-t border-border/60 pt-1.5">
      {news.slice(0, NEWS_SHOWN).map((item) => (
        <p key={item.version} className="mt-1 line-clamp-3 text-[12px] leading-relaxed text-muted">
          <span className="font-mono text-[11px] tabular-nums text-fg/80">{item.version}</span> {item.summary}
        </p>
      ))}
    </div>
  )
}

/**
 * The release notes between the running server and the one the update installs, for the popover. Asked
 * only while an update is offered; `want` makes the server refetch when the newest release is not in its
 * cache yet (server/src/changelog.ts), so a release published minutes ago still has its line. Summaries
 * only (`bodies: false`): the popover quotes two lines, and every release's full notes are hundreds of KB,
 * which a phone on a remote session would download again every five minutes an update sits unclaimed.
 */
function usePendingNews(control: { update: boolean; version?: string; updateVersion?: string }): readonly { version: string; summary: string }[] {
  const want = control.update ? control.updateVersion : undefined
  const changelog = useQuery({
    queryKey: [...changelogQueryKey, { want, bodies: false }],
    queryFn: () => rpc.changelog({ want, bodies: false }),
    enabled: want !== undefined,
    staleTime: 5 * 60_000,
    retry: false,
  })
  return pendingSummaries(changelog.data?.entries ?? [], control.version, want)
}

const PREVIOUS_KEPT: RestartFailureOutcome = { kind: "previous-kept" }

/**
 * The failure panel, built on the SAME opaque card as the popover it replaces — an error is the one
 * message that has to stay readable, so it is the last thing that should be see-through.
 *
 * `outcome` decides the sentence under the title (finding 11, audit 2026-09-11). The default is the
 * old one — the previous version kept running — which is true for a request the supervisor rejected
 * and for a durable frizz-dev rollback, but NOT for a successor that came up and then failed to
 * start its board: by then the previous version is gone, and saying it kept running was a lie.
 *
 * The supervisor's `message` is raw build output: a `nub run typecheck` failure arrives as several
 * hundred characters of absolute snapshot paths wrapped around the one `error TS…` line that actually
 * says what broke. Dumped into a paragraph it filled a 23rem column with ~15 lines of prose-set path
 * fragments. It reads as what it is — a terminal excerpt — inside a scrolling mono block, and the card
 * keeps a fixed height whatever the supervisor hands it.
 */
export function RestartFailureNotice({
  update,
  message,
  outcome = PREVIOUS_KEPT,
  onDismiss,
  mobile = false,
  side = "below",
}: {
  update: boolean
  message: string
  /** Judged from the failed status's version against the version at click — api/restart.ts. */
  outcome?: RestartFailureOutcome
  onDismiss: () => void
  /** The phone Settings sheet: the card sits inline under its row, inside the Status card, with no arrow. */
  mobile?: boolean
  /** Which way the panel hangs off the button, and so which way its arrow points. */
  side?: PanelSide
}) {
  return (
    <div role="alert" className={`${mobile ? "m-3 text-left font-sans" : `${ANCHORED_PANEL} ${NOTICE_WIDTH}`} ${PANEL_SURFACE} border border-danger-fill/45`}>
      {!mobile && <span aria-hidden="true" className={`${arrowFor(side)} border-danger-fill/45`} />}
      <div className="relative flex items-center gap-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-danger-fill/15 text-danger-soft">
          <AlertTriangle aria-hidden="true" size={14} strokeWidth={2.25} />
        </span>
        <span className="text-[13px] font-semibold tracking-[-0.01em] text-fg">{update ? "Update failed" : "Restart failed"}</span>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="icon-focus-outline -mr-1 ml-auto flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted outline-none transition-colors hover:bg-hover-strong hover:text-fg focus-visible:ring-1 focus-visible:ring-border-strong"
        >
          <X aria-hidden="true" size={14} strokeWidth={2.25} />
        </button>
      </div>
      <p className="relative mt-2.5 text-[12px] leading-relaxed text-muted">{restartFailureCopy(outcome).detail}</p>
      {/* The cap comes from the CARD's ceiling, not from any one log: ~360px is as tall as a transient
          notice hanging off a status-row button should ever get, and the chrome above takes ~100px of
          that. Chrome reserves this block's scrollbar gutter but paints no thumb at rest, so a fold
          that lands mid-glyph reads as broken rather than as "scroll me" — at 256px an ordinary build
          failure lands inside the box entirely and only genuinely huge output ever meets the fold. */}
      <pre className="relative mt-2.5 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border bg-panel px-2.5 py-2 font-mono text-[11px] leading-relaxed text-fg/70" data-scroll-view="one">{message}</pre>
    </div>
  )
}

export function RestartActionButton({
  update,
  busy,
  current = false,
  version,
  updateVersion,
  rejected,
  preparing,
  placement = "row",
  onFocus,
  onBlur,
  onClick,
  onCheck,
  checking = false,
}: {
  update: boolean
  busy: boolean
  /** The status row's 24px square (the default), the project rail's 40×32 foot control, or a labeled rail's row. */
  placement?: "row" | "rail" | "sidebar"
  /** The update is downloading ahead of its restart: the button carries its progress and takes no click. */
  preparing?: BootView
  /** Nothing to install: greyed and inert, but still focusable and hoverable so its popover can say why. */
  current?: boolean
  /** A version the launcher installed and went back from: the greyed control is named for that instead. */
  rejected?: string
  /** The running registry version, used with updateVersion to decide whether this is a new release line. */
  version?: string
  /** A confirmed newer registry version. Patch updates stay actionable but do not earn the badge dot. */
  updateVersion?: string
  onFocus?: () => void
  onBlur?: () => void
  onClick: () => void
  /** Up to date, and the launcher can look on request: the button checks instead of sitting greyed. */
  onCheck?: () => void
  /** That check is running: the arrows turn. */
  checking?: boolean
}) {
  const rail = placement === "rail"
  // A labeled rail's row (ProjectRail.tsx RailFoot): the glyph in the row's icon slot, and what it would do as its label.
  const sidebar = placement === "sidebar"
  // UP TO DATE IS NOT A DEAD END (2026-12-01): where the launcher can look on request, the button that
  // greyed out says nothing is newer and checks again on a click. A launcher that cannot keeps it greyed.
  const checks = current && onCheck !== undefined
  const square = sidebar ? `${SIDEBAR_ROW} ${SIDEBAR_HIT_RELOAD} text-muted-80` : rail ? `${RAIL_ACTION} ${RAIL_HIT_RELOAD}` : STATUS_ROW_ACTION
  if (preparing) {
    return (
      <button
        type="button"
        aria-describedby="update-restart-popover"
        aria-label={preparing.title}
        // Not `disabled`: the popover with the checklist hangs off this button's focus and hover. A click
        // does nothing — the update is already under way — so it paints no hover fill either.
        aria-disabled
        data-preparing
        className={`relative ${square} cursor-default hover:bg-transparent`}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        <PrepareRing fraction={bootViewFraction(preparing)} />
        {sidebar ? <span className="flex-1 text-left">Updating</span> : null}
      </button>
    )
  }
  return (
    <button
      type="button"
      aria-describedby="update-restart-popover"
      // An undone update keeps its name even where a click checks again: the rollback is the news.
      aria-label={current && rejected ? UPDATE_UNDONE : checks ? "Check for updates" : current ? "Frizz is up to date" : update ? "Update Frizz" : "Restart Frizz"}
      disabled={busy}
      aria-busy={busy || checking || undefined}
      // aria-disabled, not the native attribute, for the same reason as AiRenameButton: the popover
      // that explains the grey hangs off this button's focus and its wrapper's hover. The button
      // itself takes no pointer, so it paints no hover fill and a click never reaches it.
      aria-disabled={(current && !checks) || undefined}
      className={`relative ${square}${current && !checks ? " pointer-events-none opacity-40" : current ? " text-muted" : ""}`}
      onFocus={onFocus}
      onBlur={onBlur}
      onClick={checks ? onCheck : current ? undefined : onClick}
    >
      {sidebar ? (
        <span className={SIDEBAR_ICON_SLOT}>
          <RefreshCw size={SIDEBAR_ICON} aria-hidden="true" className={busy || checking ? "animate-spin" : undefined} />
        </span>
      ) : (
        <RefreshCw size={rail ? RAIL_ICON : STATUS_ROW_ICON} aria-hidden="true" className={busy || checking ? "animate-spin" : undefined} />
      )}
      {sidebar ? <span className="flex-1 text-left">{current && rejected ? "Update undone" : checks ? "Check for updates" : current ? "Up to date" : update ? "Update Frizz" : "Restart Frizz"}</span> : null}
      {/* The popover only opens on hover, so the mark calls out a new RELEASE LINE, not routine patch
          churn. frizz-dev stays unbadged: it names commits, never a release line. */}
      {/* 4px at a 2px inset, both MEASURED (dsf-8 crop + geometry, 2026-08-24): RefreshCw's ink corner
          sits at 4.75px inset, so a 5px dot at 2.5px touched the top-right arrowhead tip; this circle's
          ink clears that tip by ~1.9px, and the 2px inset keeps the whole dot inside the focus ring's
          rounded-md corner arc (an inset under ~1.76px pokes through it at 45°). */}
      {/* On the rail the glyph is 17px, so the row's placement scaled by 17/14: a 5px dot, 7px in from the
          control's right edge, its top 4.5px above the glyph's box. Measured 2026-11-30 in a 40px square, at 7px from
          its top, against the arrowhead's round cap (13.6px from the square's right edge and 2.1px below the
          glyph box's top, radius 0.7): 2.6px of clearance, the row's 1.9 scaled up; at 8px in it was 1.2 and
          read as touching. The control is 32px tall since 2026-12-10 (lib/railControls.ts RAIL_ACTION), so
          the glyph box starts 7.5px down rather than 11.5px and the dot sits 3px from the top, the same spot on
          the glyph. Its far edge stays 6px from the 9px corner arc's center, inside the focus ring. */}
      {!busy && updateNews({ update, version, updateVersion }) === "releaseLine" && (
        <span
          aria-hidden="true"
          data-update-dot=""
          className={sidebar ? "h-[6px] w-[6px] shrink-0 rounded-full bg-accent" : rail ? "absolute right-[7px] top-[3px] h-[5px] w-[5px] rounded-full bg-accent" : "absolute right-[2px] top-[2px] h-[4px] w-[4px] rounded-full bg-accent"}
        />
      )}
    </button>
  )
}

// THE RING AN UPDATE WEARS WHILE IT DOWNLOADS AHEAD OF ITS RESTART, so the button reads from across the
// board. A download arrow inside a thin ring that fills with the live step's bar; with no total yet (the
// release's own npm install, a registry that sends no length) a quarter arc turns instead.
// The arrow is 11px, three under the row's 14: inside a ring at the row's full icon size it would touch
// the ring. The ring's 20px span stays inside the 24px hover square.
const RING_RADIUS = 9.25
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
function PrepareRing({ fraction }: { fraction: number | undefined }) {
  const known = typeof fraction === "number"
  const filled = known ? Math.max(0.02, Math.min(1, fraction)) : 0.25
  return (
    <span className="relative flex h-5 w-5 items-center justify-center" data-prepare-ring={known ? Math.round(filled * 100) : "indeterminate"}>
      <svg aria-hidden="true" viewBox="0 0 20 20" className={`absolute inset-0 h-5 w-5 -rotate-90 ${known ? "" : "animate-spin"}`}>
        <circle cx="10" cy="10" r={RING_RADIUS} fill="none" stroke="currentColor" strokeOpacity="0.16" strokeWidth="1.5" />
        <circle
          cx="10"
          cy="10"
          r={RING_RADIUS}
          fill="none"
          className="stroke-accent transition-[stroke-dashoffset] duration-[400ms]"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - filled)}
        />
      </svg>
      <Download aria-hidden="true" size={11} strokeWidth={2.5} />
    </span>
  )
}

/**
 * THIS PAGE'S CLICK AND WHAT CAME OF IT, held by the module rather than by any one copy of the control
 * (2026-11-30). The control is drawn in one place at a time: the status row, the project rail's foot while
 * the rail shows (lib/projectRail.ts useProjectRailShowing), or the phone's Settings page. A window resized across
 * 800px, or narrowed onto a phone, swaps one copy for another, and in component state the swap dropped a
 * failure card mid-read and forgot the click that a supervisor's later "failed" is read against, so that
 * reason never came back. Here every copy reads the same click. The page reloads at the end of every
 * restart that works, which is what clears it.
 */
const updateSession = proxy<{
  busy: boolean
  /** A rejected POST's reason, from the server that was clicked on. */
  error?: string
  // The dismissed message, not a boolean: the supervisor keeps reporting "failed" on every poll, so a
  // boolean would either re-open the panel one poll after the close or swallow the NEXT, different
  // failure. Keyed on the text, a repeat of the same reason stays closed and a new reason re-opens.
  dismissed?: string
  // Set at click, with the version that was running THEN: a later "failed" is read against it to
  // tell "the old launcher gave up" from "the new version came up and failed" (finding 11). `update`
  // says the click asked for an update rather than a plain restart, so the label stays "Updating…"
  // once the new build answers that there is nothing newer.
  requested: { version?: string; update: boolean } | null
}>({ busy: false, requested: null })

/**
 * IS AN UPDATE UNDER WAY FOR THIS PAGE? From the click until a failure is reported, the attempt ends
 * with this page's build still serving, or the page reloads onto the new build (2026-12-01, #128). The
 * POST resolving was the end of `busy`, but it is the start of the update: until a poll carried the
 * launcher's prepare view, the control fell back to "Update Frizz" for a beat, and once the new build
 * answered "ready" it read "Frizz is up to date" on the old page until the reload landed (seen on a
 * phone, where the reload takes a second or more).
 *
 * Every clause is the launcher's word or a fact PageFrame acts on, so the label cannot outlast or
 * undercut it: the POST in the air; the attempt PageFrame holds against the poll (ended by
 * api/restart.ts answerSettles); the successor booting under the overlay; and, in EVERY open tab, a
 * "ready" the launcher stamps `preparing` (it does for as long as any tab's update runs) or one from a
 * build other than the one that served this page, which is the answer PageFrame reloads on
 * (shouldReloadForNewBuild). A plain "ready" from this page's own build is the old version still
 * serving, and offers the update again.
 */
export function updateInFlight(input: {
  busy: boolean
  /** This page clicked Update and has not seen a failure since. */
  requested: boolean
  failed: boolean
  attemptPending: boolean
  status: FrizzSupervisorStatus | null
  /** The build this page was served by (store.servedBuild). */
  servedBuild: string | null
}): boolean {
  if (input.busy) return true
  if (input.failed) return false
  if (input.status?.preparing === true || shouldReloadForNewBuild(input.servedBuild, input.status)) return true
  return input.requested && (input.attemptPending || input.status?.state === "restarting")
}

/**
 * The update control's state and its one verb, shared by the desktop status-row button below and the
 * phone Settings page's "Update Frizz" row (SettingsDrawer.tsx), so a click means the same thing on
 * both: the same request, the same blocking RestartOverlay (PageFrame.tsx), the same reload-after-ready
 * hand-off and the same failure reading. Only the markup differs.
 *
 * The control is live only while there is something to install; on a current Frizz it stays greyed and
 * inert rather than offering a plain restart that changes nothing (2026-09-25). A click in flight or a failure on screen keeps it live, so neither
 * greys out mid-read.
 */
export function useUpdateRestart() {
  const snap = useSnapshot(store)
  const { busy: posting, error, dismissed, requested } = useSnapshot(updateSession)

  // Read straight off the shared supervisor poll (api/supervisorStatus.ts) rather than a private probe
  // copied into local state on mount. Two things follow. This control no longer contributes one of the
  // three /_frizz/control/status requests a single navigation used to make (t+58/61/63ms, 2026-09-04).
  // And it now tracks a status that CHANGES: a registry launcher starts update-optimistic and
  // versionless, so the version pair that decides whether to light the badge dot normally lands after
  // the first answer, and the frozen mount snapshot could never show it.
  const status = useSupervisorStatus().data ?? null
  const updateAvailable = canUpdateRestart(status)
  const versions = { version: status?.version, updateVersion: status?.updateVersion }
  // An update downloading ahead of its restart, from whichever tab started it: every open tab shows it.
  // Its running step counts up on this page's clock between polls (BootProgress.tsx useTickingSteps).
  const preparing = useTickingSteps(isPreparingUpdate(status) ? status?.progress : undefined)

  // A failure the SUPERVISOR reports (a build that won't compile, an artifact that won't promote)
  // never reaches the click handler's catch — the POST was accepted, and the overlay simply drops
  // when a poll observes "failed". Its only trace was a 7-second toast, which is why a broken update
  // read as "the modal flashed and nothing happened". Once this session has asked for an update,
  // keep the supervisor's own reason on screen. It clears itself when the state leaves "failed".
  const reported = requested !== null && snap.controlPlaneState === "failed"
  const reportedFailure = reported ? snap.controlPlaneMessage ?? "Frizz did not become ready" : undefined
  const failure = error ?? reportedFailure
  const shownError = failure && failure !== dismissed ? failure : undefined
  // A rejected POST (`error`) came from the server we clicked on, so the previous version is by
  // definition still running; only a failure the POLL reports can be the successor's.
  const outcome: RestartFailureOutcome = !error && reported && requested
    ? restartFailureOutcome(requested.version, { version: status?.version })
    : PREVIOUS_KEPT
  const busy = updateInFlight({
    busy: posting,
    requested: requested !== null,
    failed: failure !== undefined,
    attemptPending: snap.controlPlaneRestartAttempt !== null,
    status,
    servedBuild: snap.servedBuild,
  })

  // Greyed once it says the running version is the newest. A click in flight or a failure on screen
  // keeps the control live, so the answer that flips `updateAvailable` cannot grey out the spinner or
  // leave the failure card hanging off an inert control.
  const current = !updateAvailable && !busy && !shownError && !preparing

  const updateAndRestart = async () => {
    if (busy || current || preparing) return
    const from = { version: status?.version, update: updateAvailable }
    updateSession.requested = from
    updateSession.busy = true
    updateSession.error = undefined
    updateSession.dismissed = undefined
    const destination = `${window.location.pathname}${window.location.search}${window.location.hash}`
    // A launcher that reports its prepare phase (`prepareProgress`) keeps the board serving through it,
    // so the click raises no overlay: the button shows the download, and the overlay rises when the
    // launcher actually stops the server. The attempt is recorded all the same, so no "ready" read
    // before the restart can reload this tab onto the old bundle.
    const quiet = updateAvailable && status?.prepareProgress === true
    if (quiet) {
      store.controlPlaneRestartAttempt = { startedAt: Date.now(), ackedAt: null, build: frizzBuildIdentity(status) }
    } else if (updateAvailable) {
      // Raise the blocking overlay the instant the click lands — the update-restart POST can round-trip
      // slowly while the supervisor spins up the candidate build, and the user must see the block now,
      // not a second later. The recorded attempt holds it across the pre-ack window and withholds the
      // reload destination until the supervisor has actually accepted the transition (armed below), so a
      // stray status poll can neither drop the overlay nor reload onto the still-live old child. Its
      // `ackedAt` stays null until then: with no ack instant, NO answer can speak for this attempt.
      store.controlPlaneState = "restarting"
      store.controlPlaneMessage = null
      store.controlPlaneRestartAttempt = { startedAt: Date.now(), ackedAt: null, build: frizzBuildIdentity(status) }
    }
    try {
      if (updateAvailable) await requestFrizzUpdateRestart()
      else await requestFrizzRestart()
      // Do not reload onto the same old child while an immutable candidate is still building. PageFrame's
      // supervisor monitor reloads this exact route only after the durable owner reports readiness.
      if (updateAvailable) {
        // Arm the reload destination now that the supervisor owns the transition, and ramp the poll.
        // The attempt is deliberately NOT cleared here: it must outlive the ack until a poll OBSERVES
        // the server-confirmed transition (a non-"ready" status), so a stale in-flight poll that
        // captured the pre-flip "ready" can't slip past the guard and reload onto the old child. What
        // IS recorded is the ack instant — and before the wake below, so the refetch it triggers is
        // stamped at or after it: from here on only an answer requested after this moment counts, and
        // a "failed" from a poll that was already in flight at the click (the retry-from-failed path,
        // pullfrog on #35) can no longer settle this attempt (nextControlPlane in api/restart.ts).
        sessionStorage.setItem(RELOAD_AFTER_UPDATE_RESTART, destination)
        if (from.version) sessionStorage.setItem(UPDATE_RESTART_FROM_VERSION, from.version)
        else sessionStorage.removeItem(UPDATE_RESTART_FROM_VERSION)
        const attempt = store.controlPlaneRestartAttempt
        if (attempt) store.controlPlaneRestartAttempt = { ...attempt, ackedAt: Date.now() }
        window.dispatchEvent(new Event(FRIZZ_SUPERVISOR_STATUS_WAKE_EVENT))
        updateSession.busy = false
      } else {
        navigate(destination, { replace: true, reason: "Restart Frizz" })
      }
    } catch (caught) {
      if (quiet) {
        store.controlPlaneRestartAttempt = null
      } else if (updateAvailable) {
        store.controlPlaneRestartAttempt = null
        store.controlPlaneState = "ready"
        store.controlPlaneMessage = null
      }
      // Nothing to install: no attempt was made, so nothing failed. Forget the click and refetch the
      // status, whose `updateAvailable` the launcher has just corrected, and the control under the
      // click turns into "Frizz is up to date" itself, so no toast repeats it (2026-12-01).
      if (caught instanceof FrizzAlreadyCurrent) {
        updateSession.busy = false
        updateSession.requested = null
        window.dispatchEvent(new Event(FRIZZ_SUPERVISOR_STATUS_WAKE_EVENT))
        return
      }
      const message = (caught as Error).message.slice(0, 140)
      updateSession.busy = false
      updateSession.error = message
      // The reason goes in the failure panel, not the toast — see the same call in PageFrame.tsx.
      showToast(`${updateAvailable ? "Update & Restart" : "Restart Frizz"} failed`)
    }
  }

  return {
    /** A supervisor has affirmatively answered — an unreachable one and a poll that has not landed yet read the same.
     *  The phone's update row waits on it and shows its fallback until then; the desktop icon draws regardless. */
    visible: canRestart(status),
    // Still an update while one is in flight: the new build's "ready" says there is nothing newer, and
    // the row would read "Restarting…" until the reload landed. A tab that did not click is in flight
    // only because a new build answered, which is an update too.
    update: updateAvailable || (busy && requested?.update !== false),
    busy,
    current,
    version: versions.version,
    updateVersion: versions.updateVersion,
    /** A version the launcher went back from, while it is still the newest one there is. */
    rejected: status?.rejectedUpdate,
    /** The running launcher's version, and a newer one when npm has it. */
    launcherVersion: status?.launcherVersion,
    launcherUpdate: status?.launcherUpdate,
    launcherGlobalInstall: status?.launcherGlobalInstall === true,
    launcherUpdateCommands: status?.launcherUpdateCommands,
    /** The update downloading ahead of its restart, as the launcher reports it. */
    preparing,
    /** A click here updates without raising the overlay: the launcher reports the download first. */
    quiet: updateAvailable && status?.prepareProgress === true,
    shownError,
    outcome,
    dismiss: () => { updateSession.dismissed = shownError },
    run: updateAndRestart,
  }
}

function checkedAgo(at: number | undefined, now: number): string | null {
  if (!at) return null
  return now - at < 60_000 ? "just now" : relativeAge(new Date(at).toISOString(), now)
}

/** A check that answers faster than this still reads as one: the words hold for at least this long. */
const CHECK_MIN_MS = 700
/** When this page last finished a check, for a launcher that does not say when it last looked (frizz-dev). */
let checkedHere: number | undefined

/**
 * "Check for updates": the launcher looks for a newer version now (requestFrizzUpdateCheck) instead of at
 * its next half-hourly probe, and the shared status poll is refetched so every reader sees the answer.
 * The phone's update row and the desktop's up-to-date button both run it.
 */
export function useUpdateCheck() {
  const queryClient = useQueryClient()
  const status = useSupervisorStatus().data ?? null
  const now = useNowMs()
  const check = useMutation({
    mutationFn: async () => {
      const started = Date.now()
      try {
        await requestFrizzUpdateCheck()
        // The whole status, refetched rather than taken from the answer: what this request's session may
        // do rides only on a status read.
        await queryClient.refetchQueries({ queryKey: SUPERVISOR_STATUS_KEY, exact: true })
        checkedHere = Date.now()
      } finally {
        const left = CHECK_MIN_MS - (Date.now() - started)
        if (left > 0) await new Promise((resolve) => window.setTimeout(resolve, left))
      }
    },
  })
  return {
    /** The launcher can look on request. */
    available: status?.checkUpdate === true,
    checking: check.isPending,
    /** Why the last check could not look, until the next one starts. */
    error: check.error instanceof Error ? check.error.message : undefined,
    /** How long ago the launcher last looked ("just now", "4m ago"): its own reading, or this page's last
     *  check where it sends none. Null before either. */
    checked: checkedAgo(status?.updateCheckedAt ?? checkedHere, now),
    run: () => { if (!check.isPending) check.mutate() },
  }
}

/** The least room a shifted panel keeps from the viewport's edge — the Popover primitive's own margin. */
const PANEL_VIEWPORT_MARGIN = 12

/**
 * Where a panel hanging off the button's wrapper goes, in viewport px: PANEL_ARROW_GEOMETRY's left
 * offset, and PANEL_DROP under the wrapper's bottom edge. A panel that would run past the viewport's
 * right edge is pulled left by `shift`, and its arrow pushed back right by the same (PANEL_ARROW).
 *
 * Only the stacked layout ever shifts: between the 700px phone switch and the 800px stack point the
 * sidebar is the page's full width, so the button sits a few px from the right edge and a 23rem panel
 * opened rightward ran ~300px off screen. In the row it widened the page instead, which at least let the
 * failure card's Dismiss be scrolled to; a `fixed` panel is clipped, so it has to fit.
 */
export function anchoredPanelPlacement(
  anchor: { left: number; bottom: number },
  width = 0,
  viewport = Number.POSITIVE_INFINITY,
): { left: number; top: string; shift: number } {
  const natural = anchor.left + PANEL_ARROW_GEOMETRY.panelLeft
  const overflow = natural + width - (viewport - PANEL_VIEWPORT_MARGIN)
  const shift = Math.max(0, Math.min(overflow, natural - PANEL_VIEWPORT_MARGIN))
  return { left: natural - shift, top: `calc(${anchor.bottom}px + ${PANEL_DROP})`, shift }
}

/**
 * Hangs a panel off the element it is rendered INSIDE (the button's wrapper), outside the sidebar's
 * stacking context (see ANCHORED_PANEL), through ui/AnchoredLayer: portaled to <body> at the popover
 * layer, so it also clears a thread drawer the human can still reach the sidebar beside, and re-measured
 * while it stays up (the failure card stays until dismissed; in the stacked layout the sidebar scrolls
 * with the page). Mounted only while its panel shows: the hover popover closes as the pointer leaves.
 */
export function AnchoredPanel({ children, side = "below" }: { children: ReactNode; side?: PanelSide }) {
  return <AnchoredLayer place={side === "right" ? placeRightPanel : placeUpdatePanel}>{children}</AnchoredLayer>
}

function placeUpdatePanel(anchor: AnchorRect, size: LayerSize, viewport: Viewport): CSSProperties {
  const placement = anchoredPanelPlacement(anchor, size.width, viewport.width)
  return { left: placement.left, top: placement.top, "--panel-shift": `${placement.shift}px` } as CSSProperties
}

/**
 * The rail's panel geometry, in CSS px, for the test that checks the arithmetic (as PANEL_ARROW_GEOMETRY
 * does for the row's). The tent is the same 12px square, so its apex stands 8.49px out from the panel's
 * left border edge.
 */
export const RIGHT_PANEL_GEOMETRY = {
  /** The apex's distance from the button's right edge: the rail tooltips' own 5px `sideOffset`. */
  apexGap: 5,
  /** Half the rotated square's diagonal: how far the apex stands out from the panel's border edge. */
  tent: 8.49,
  /** The arrow's center is kept this far inside the panel's top and bottom edges: the 12px corner arc and half the tent. */
  arrowInset: 21,
  /** The panel's least distance from the window's top and bottom. */
  margin: PANEL_VIEWPORT_MARGIN,
  /** `h-3`: half of it is how far `--panel-arrow-top` sits above the arrow's center. */
  square: 12,
} as const

/**
 * Where a panel hanging off the rail's button goes: to its RIGHT, out over the page, with its arrow on the
 * glyph's center. The button stands at the foot of the window, so below it is off screen and a panel the
 * row's way would be clipped. The panel hangs UP from the arrow, its arrow near its own bottom, and only
 * slides down when it would run off the top; the arrow then moves within it to stay on the glyph.
 */
export function rightPanelPlacement(
  anchor: { right: number; top: number; height: number },
  height: number,
  viewportHeight = Number.POSITIVE_INFINITY,
): { left: number; top: number; arrowCentre: number } {
  const g = RIGHT_PANEL_GEOMETRY
  const left = anchor.right + g.apexGap + Math.round(g.tent)
  const center = anchor.top + anchor.height / 2
  const natural = center - (height - g.arrowInset)
  const top = Math.max(g.margin, Math.min(natural, viewportHeight - g.margin - height))
  const arrowCentre = Math.max(g.arrowInset, Math.min(height - g.arrowInset, center - top))
  return { left, top, arrowCentre }
}

function placeRightPanel(anchor: AnchorRect, size: LayerSize, viewport: Viewport): CSSProperties {
  const placement = rightPanelPlacement(anchor, size.height, viewport.height)
  // Measured from the panel's PADDING edge, as every absolute offset is: one border in, then half the square.
  const arrowTop = placement.arrowCentre - 1 - RIGHT_PANEL_GEOMETRY.square / 2
  return { left: placement.left, top: placement.top, "--panel-arrow-top": `${arrowTop}px` } as CSSProperties
}

/**
 * The desktop update action: an icon button, its hover popover, and its anchored failure card. In the
 * status row above the prompt box, or at the project rail's foot while the rail is showing
 * (lib/projectRail.ts useProjectRailShowing), where its panels open to the right instead of below.
 */
export function RestartFrizzButton({ placement = "row" }: { placement?: "row" | "rail" | "sidebar" } = {}) {
  const side: PanelSide = placement === "row" ? "below" : "right"
  const [open, setOpen] = useState(false)
  const control = useUpdateRestart()
  const check = useUpdateCheck()
  const news = usePendingNews(control)
  // ALWAYS DRAWN, whether or not there is anything to install (maintainer 2026-12-04). Before a supervisor has answered, and
  // where none ever does, it sits grayed as when up to date: `current` holds with no status, so it takes
  // no click and its popover says there is nothing to install. It used to wait for that answer, so it
  // popped into the row a beat after the page and never appeared on a board no launcher serves.

  return (
    // React routes enter/leave through the component tree, so the portaled panels still count as inside
    // this wrapper: a pointer that reaches the popover keeps it open, exactly as when it was a DOM child.
    //
    // `mx-1` while an update downloads ahead: the ring paints 20px of ink where the row's trim
    // (STATUS_ROW_ACTION's `-mx-1.5`) assumes a 12px glyph, so its ink overhangs this wrapper by 4px a
    // side and sat 8px from its neighbours' against the row's 12px. The margin goes on the WRAPPER, not
    // the button, because the panels anchor to it: the ring's centre stays 6px into it, where
    // PANEL_ARROW_GEOMETRY.markCentre points the arrow.
    //
    // On the rail the control is 40×32 with no trim, so the ring's 20px fits inside it and needs no margin.
    //
    // On the rail the wrapper takes the button's hit area too (lib/railControls.ts RAIL_HIT_RELOAD): when
    // there is nothing to install the button takes no pointer, and the popover saying so opens on the
    // wrapper's hover, which would otherwise stop at the square.
    <div className={placement === "sidebar" ? `relative w-full ${SIDEBAR_HIT_RELOAD}` : placement === "rail" ? `relative ${RAIL_HIT_RELOAD}` : control.preparing ? "mx-1" : undefined} data-restart-frizz={placement} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <RestartActionButton
        update={control.update}
        busy={control.busy}
        current={control.current}
        version={control.version}
        updateVersion={control.updateVersion}
        rejected={control.rejected}
        preparing={control.preparing}
        placement={placement}
        onCheck={check.available ? check.run : undefined}
        checking={check.checking}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => {
          // An update that keeps the board up (`quiet`) leaves the popover open under the pointer: it turns
          // into the download's checklist as soon as the launcher reports one. Anything else closes it,
          // because the overlay rises (or the page reloads) at once.
          if (!control.quiet) setOpen(false)
          void control.run()
        }}
      />
      {control.shownError ? (
        <AnchoredPanel side={side}>
          <RestartFailureNotice update={control.update} message={control.shownError} outcome={control.outcome} onDismiss={control.dismiss} side={side} />
        </AnchoredPanel>
      ) : open ? (
        <AnchoredPanel side={side}>
          <UpdateRestartPopover open update={control.update} current={control.current} version={control.version} updateVersion={control.updateVersion} rejected={control.rejected} launcherVersion={control.launcherVersion} launcherUpdate={control.launcherUpdate} launcherGlobalInstall={control.launcherGlobalInstall} launcherUpdateCommands={control.launcherUpdateCommands} preparing={control.preparing} side={side} check={check.available ? { checking: check.checking, checked: check.checked, error: check.error } : undefined} news={news} />
        </AnchoredPanel>
      ) : null}
    </div>
  )
}

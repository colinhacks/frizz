import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react"
import { useSnapshot } from "valtio"
import { Check, ChevronLeft, ChevronRight, Copy, Laptop, Megaphone } from "lucide-react"
import { type Settings } from "@frizz/shared"
import { pushChangelogDrawer, store, type ConnectionState } from "../store.ts"
import { copyTextToClipboard } from "../lib/clipboard.ts"
import { isThreadWidth, prefs } from "../lib/prefs.ts"
import { getThemeSnapshot, setThemePreference, subscribeTheme, type ThemePreference } from "../lib/theme.ts"
import { closeSettingsAnimated, registerSettingsClose } from "../lib/overlays.ts"
import { SETTINGS_DESCRIPTION } from "../lib/settingsHelp.ts"
import { SHEET_SCRIM_CLASS, prefersReducedMotion } from "../lib/sheet.ts"
import { SETTINGS_SHEET_CLOSE_MS, useSettingsSheetMotion } from "../lib/settingsSheetMotion.ts"
import { SaveStatus, useSettingsDraft, type SaveState } from "../hooks/useSettingsAutosave.tsx"
import { useIsMobile } from "../lib/mobile.ts"
import { resetProjectRailChoice } from "../lib/projectRail.ts"
import { SNOOZE_PRESETS, isSnoozePreset } from "../lib/snooze.ts"
import { useSupervisorStatus } from "../api/supervisorStatus.ts"
import { UsageCard } from "./UsageCard.tsx"
import { BatteryRow, MemoryRow, ProcessorRow, StorageRow, UptimeRow } from "./MachineRows.tsx"
import { useMachineStatus } from "../api/machineStatus.ts"
import { formatBytes } from "../lib/machineReadings.ts"
import { navigate } from "../lib/navigation.ts"
import { RestartFailureNotice, updateNews, useUpdateCheck, useUpdateRestart } from "./RestartFrizzButton.tsx"
import { useTickingElapsed } from "./BootProgress.tsx"
import { SignOutThisDeviceRow } from "./SignOutThisDeviceRow.tsx"
import { GithubAccountRow } from "./GithubAccountField.tsx"
import { PhonePickerControl, SettingsAction, SettingsControlEnd, SettingsGroup, SettingsRow, SettingsSwitch } from "./SettingsParts.tsx"
import { SegmentedControl } from "./ui/SegmentedControl.tsx"
import { SheetHeader } from "./ui/SheetHeader.tsx"
import { Select } from "./ui/Select.tsx"
import { PalettePicker } from "./PalettePicker.tsx"
import { Z_MODAL } from "../lib/layers.ts"
import { ModalSurface } from "./ui/ModalSurface.tsx"
import { ChangelogView } from "./lazySurfaces.tsx"
import { BackStep, useBackClosesLayer } from "../lib/backDismiss.ts"
import { releaseTitle, useChangelogNav } from "../lib/changelogNav.ts"

export type NotifPerm = "default" | "granted" | "denied" | "unsupported"
// A PHONE'S BROWSER CANNOT SHOW THESE, whatever `Notification.permission` says. Frizz raises a notification
// from the page itself (`new Notification`, api/board-stream.ts) once the page is hidden. Chrome for Android
// refuses that constructor (it throws: a notification there comes from a service worker, and Frizz has
// none), and iOS suspends a hidden page before the event that would raise one reaches it. Until 2026-11-19
// a phone's Settings offered the switch and "Allow notifications", took the permission, and nothing ever
// came of it; the denied state then gave the desktop Safari's menu path. A phone reads as unsupported, and
// its settings sheet draws no Notifications group (SettingsBody).
function currentPerm(): NotifPerm {
  if (typeof Notification === "undefined" || isPhoneBrowser()) return "unsupported"
  return Notification.permission as NotifPerm
}
/** A phone's or tablet's browser. An iPad asks for the desktop site, so it is told by its touch points. */
function isPhoneBrowser(): boolean {
  if (typeof navigator === "undefined") return false
  return /Android|iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
}

/** The desktop drawer's exit: it fades as it eases 24px right, quicker than it came in. */
const DESKTOP_CLOSE_MS = 200

// The drawer holds ONLY what belongs to the machine and this browser — appearance, the rail, how local
// links open, code wrapping, queue order, notifications. Everything that belongs to a project or to one
// runtime is edited where it applies: a runtime's launch settings behind the gear on its band in the
// model picker (AgentSettingsPopover), the GitHub triage prompt behind the gear in the GitHub picker's
// header (GithubPromptPopover). A "Project settings" tab stood here for a few hours on 2026-09-19
// carrying that prompt a second time; the maintainer's call was that moving a setting to its context
// means it no longer lives here at all, so the tab strip went with it.
//
// ONE MAP, TWO SURFACES (2026-12-01 redesign). Below the phone breakpoint Settings is a sheet that rises
// over the page (PhoneSettingsSheet); above it, a drawer at the right edge (the rest of SettingsDrawer). Both
// draw the SAME body, SettingsBody, in the same groups and order, so a setting is found in the same place
// on either. Where a row is on one surface only, the fork is in SettingsBody with its reason.
export function SettingsDrawer({ offerUpdate = false }: {
  /**
   * Show the phone sheet's update row. Only the board passes it: an update is finished by
   * PageFrame's supervisor monitor and RestartOverlay (PageFrame.tsx), which the board and the full-screen
   * thread page stand in and the Projects page (`/`) does not, so the same row there would raise no
   * overlay and never reload onto the new version. Without it the row reads the running version only.
   */
  offerUpdate?: boolean
} = {}) {
  const { draft, update, saveState, flush } = useSettingsDraft()
  const isMobile = useIsMobile()
  const [perm, setPerm] = useState<NotifPerm>(currentPerm())

  // Enter/exit animation. `shown` drives the motion (mount → next frame flips it true → moves in;
  // close flips it false → moves out). App renders <SettingsDrawer> only while showSettings is true,
  // so we keep ourselves mounted through the exit by delaying the store write until the motion ends.
  const [shown, setShown] = useState(false)
  const [closing, setClosing] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(id)
  }, [])

  // Let App's window-level Esc handler trigger THIS animated close rather than flipping the store flag
  // and unmounting instantly. `close` is a hoisted declaration, so referencing it here is safe.
  useEffect(() => {
    registerSettingsClose(close)
    return () => registerSettingsClose(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function close() {
    if (closing) return
    // Send whatever is still sitting in the debounce before the drawer goes away.
    flush()
    setClosing(true)
    setShown(false)
    const exitMs = prefersReducedMotion() ? 0 : isMobile ? SETTINGS_SHEET_CLOSE_MS : DESKTOP_CLOSE_MS
    window.setTimeout(() => (store.showSettings = false), exitMs && exitMs + 10)
  }

  // Turning notifications on requests browser permission if not yet decided; we keep the toggle
  // truthful about the OS-level grant so a switch that reads On can't imply notifications that won't fire.
  async function toggleNotifications(on: boolean) {
    if (!draft) return
    if (on && typeof Notification !== "undefined" && Notification.permission === "default") {
      const result = (await Notification.requestPermission()) as NotifPerm
      setPerm(result)
    }
    update({ ...draft, notifications: on })
  }

  // The hint's own way to grant the permission. The setting ships On and the browser has not been
  // asked, so until 2026-11-10 a new install read On and never showed a notification, and the only way
  // to be asked was to click the On that was already selected.
  async function allowNotifications() {
    if (typeof Notification === "undefined") return
    setPerm((await Notification.requestPermission()) as NotifPerm)
  }

  const body = (
    <SettingsBody
      phone={isMobile}
      draft={draft}
      update={update}
      perm={perm}
      onNotifications={toggleNotifications}
      onAllowNotifications={allowNotifications}
      offerUpdate={offerUpdate}
    />
  )

  if (isMobile) {
    return <PhoneSettingsSheet shown={shown} closing={closing} onClose={close} saveState={saveState}>{body}</PhoneSettingsSheet>
  }

  return (
    // A real modal dialog, not just a panel that looks like one: assistive tech reads it as one, and it
    // sits in Radix's layer stack (ui/ModalSurface), so a thread drawer under it defers its Escape, its
    // pointer and its focus to Settings. Opened from ⌘K over a drawer, Escape closed the drawer instead.
    <ModalSurface
      label="Settings"
      // `text-sm`: the app frame's type (App.tsx), which a portal to <body> leaves behind.
      className={`${SHEET_SCRIM_CLASS} ${Z_MODAL} flex justify-end text-sm ${shown ? "opacity-100" : "opacity-0"}`}
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      {/* It eases in from 24px off its resting place while it fades, on the phone sheet's curve, and
          leaves the same way in less time. Until 2026-12-01 it slid its whole 560px width each way. */}
      <div
        data-settings-panel
        className={`frizz-sheet-panel flex h-full w-[520px] max-w-[94vw] flex-col border-l border-border bg-panel shadow-2xl shadow-shadow-ink/50 transition-[transform,opacity] motion-reduce:transition-none ${
          shown ? "translate-x-0 opacity-100 duration-[240ms] ease-[cubic-bezier(0.32,0.72,0,1)]" : "translate-x-6 opacity-0 duration-[160ms] ease-in"
        }`}
      >
        <SheetHeader title="Settings" actions={<SaveStatus state={saveState} />} onClose={close} />
        <div data-scroll-view="one" className="flex-1 overflow-y-auto px-5 pb-8">{body}</div>
      </div>
    </ModalSurface>
  )
}

// ── THE PHONE'S SETTINGS SHEET ───────────────────────────────────────────────────────────────────────
//
// It rises over the page that opened it, and the page steps back behind it (lib/settingsSheetMotion.ts
// has the motion and the drag). Done, a tap on the strip of page above it, Escape and a drag down all
// close it the same way. It replaced, on 2026-12-01, a full-screen page that slid in from the right
// with a ← and plain full-width rows (phone design 2026-09-30, scratch/mobile-simplify/v2.html § 6); the
// rows are now the drawer's grouped cards at the phone's scale.

// The header's two corners, Back and Done, are drawn about 40px tall. Each one's target is its whole corner: up
// over the grabber's strip to the sheet's top edge, down to the header's foot, and out to the sheet's side.
const HEADER_CORNER_TARGET = "relative after:absolute after:-top-[21px] after:-bottom-[3px] after:-left-2 after:-right-2"

function PhoneSettingsSheet({ shown, closing, onClose, saveState, children }: { shown: boolean; closing: boolean; onClose: () => void; saveState: SaveState; children: ReactNode }) {
  const { sheetRef, scrimRef, reduced } = useSettingsSheetMotion({ shown, onDismiss: onClose })
  // BACK CLOSES SETTINGS FIRST, as it does every other phone layer (lib/backDismiss): with no history entry
  // of its own, a swipe in from the left edge went Back under the sheet, to the page that opened it or past it.
  useBackClosesLayer(true, closing, onClose)
  const changelog = useSettingsPage()
  const nav = useChangelogNav()
  // WHICH page slides in: the changelog, or the computer behind the Connected row. One at a time, so they
  // share the one page slot and its motion; the kind is kept while it slides back out.
  const [kind, setKind] = useState<SettingsPage>("changelog")
  const machine = useSupervisorStatus().data?.remoteHost
  const openPage = (page: SettingsPage) => {
    setKind(page)
    nav.back()
    changelog.open()
  }
  // Each level of the page steps back one: a release to the changelog, the changelog to Settings.
  const back = () => (kind === "changelog" && nav.release ? nav.back() : changelog.close())
  const title = !changelog.shown ? "Settings"
    : kind === "computer" ? computerTitle(machine)
    : nav.release ? releaseTitle(nav.release) : "Changelog"
  return (
    <ModalSurface
      data-mobile-settings-page
      // A modal dialog in Radix's layer stack for the same reasons as the desktop drawer (see
      // SettingsDrawer). On the phone it matters more: a thread drawer there is a MODAL Radix layer, so a
      // sheet outside that stack would draw over it and take no tap.
      label="Settings"
      // Closed as it starts to slide away, not once it has gone: the board's bar and + are back before
      // the sheet unmounts, and a toast held at the bottom until then sat on them (ui/ModalSurface).
      leaving={closing}
      className={`fixed inset-0 ${Z_MODAL} text-sm`}
    >
      <div ref={scrimRef} aria-hidden onClick={onClose} className="absolute inset-0 bg-black opacity-0" />
      <div
        ref={sheetRef}
        data-settings-sheet
        // Where it rests before its first frame: below the screen, or invisible where it only fades.
        style={reduced ? { opacity: 0 } : { transform: "translateY(100%)" }}
        className="absolute inset-x-0 bottom-0 top-[calc(env(safe-area-inset-top)+12px)] flex flex-col overflow-hidden rounded-t-[14px] bg-bg shadow-[0_-10px_40px_-10px_rgb(0_0_0/0.5)]"
      >
        <div aria-hidden className="flex h-[18px] shrink-0 items-center justify-center">
          <span className="h-[5px] w-9 rounded-full bg-border-strong" />
        </div>
        <header className="grid h-11 shrink-0 grid-cols-[1fr_auto_1fr] items-center px-2">
          <span className="min-w-0 justify-self-start">
            {changelog.shown ? (
              <button
                type="button"
                data-settings-back
                onClick={back}
                className={`flex max-w-full items-center rounded-md py-2 pl-0.5 pr-2 text-[16px] text-accent outline-none focus-visible:ring-2 focus-visible:ring-focus active:opacity-60 ${HEADER_CORNER_TARGET}`}
              >
                <ChevronLeft aria-hidden size={24} strokeWidth={2.2} className="-mr-0.5 shrink-0" />
                <span className="truncate">{kind === "changelog" && nav.release ? "Changelog" : "Settings"}</span>
              </button>
            ) : (
              <span className="pl-2">
                <SaveStatus state={saveState} />
              </span>
            )}
          </span>
          <h1 className="m-0 max-w-[46vw] truncate text-[16.5px] font-semibold tracking-[-0.01em] text-fg">{title}</h1>
          <button
            type="button"
            data-settings-done
            onClick={onClose}
            className={`justify-self-end rounded-md px-2.5 py-2 text-[16px] font-semibold text-accent outline-none focus-visible:ring-2 focus-visible:ring-focus active:opacity-60 ${HEADER_CORNER_TARGET}`}
          >
            Done
          </button>
        </header>
        {/* A PAGE INSIDE SETTINGS (2026-12-03). The changelog slides in over the settings list, as a page in
            iOS Settings does, and its way back leads to Settings. It was opened as a sheet of its own after
            closing Settings, so the ← dropped the reader on the board, with Settings gone. The settings list
            stays mounted under it, so it keeps its place. */}
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <div
            inert={changelog.shown}
            className={`absolute inset-0 flex flex-col transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none ${changelog.shown ? "-translate-x-1/4 opacity-0" : ""}`}
          >
            <div data-scroll-view="one" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(28px+env(safe-area-inset-bottom))]">
              <SettingsPages.Provider value={openPage}>{children}</SettingsPages.Provider>
            </div>
          </div>
          {changelog.mounted ? (
            <div
              data-settings-changelog
              inert={!changelog.shown}
              onTransitionEnd={(e) => e.target === e.currentTarget && changelog.settled()}
              className={`absolute inset-0 flex flex-col bg-bg pb-[env(safe-area-inset-bottom)] transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none ${changelog.shown ? "translate-x-0" : "translate-x-full"}`}
            >
              {kind === "computer" ? <ComputerPage /> : <ChangelogView nav={nav} />}
            </div>
          ) : null}
          {/* The changelog's own step back to Settings; a release's page takes one more (ChangelogView). */}
          {changelog.shown ? <BackStep onBack={changelog.close} /> : null}
        </div>
      </div>
    </ModalSurface>
  )
}

type SettingsPage = "changelog" | "computer"

/** The computer page's title: the supervisor's "the Mac" as a heading ("Mac"), or "This computer" on its own. */
function computerTitle(host: string | undefined): string {
  const name = host?.replace(/^the /, "")
  return name ? name[0]!.toUpperCase() + name.slice(1) : "This computer"
}

/** Opens a page inside the phone Settings sheet. Null outside it (the desktop drawer has no pages). */
const SettingsPages = createContext<((page: SettingsPage) => void) | null>(null)

/**
 * THE COMPUTER BEHIND THE CONNECTED ROW (2026-12-03): what this phone is connected to, and how that machine is
 * doing. Storage was its own Status row until then, and when the connection dropped two rows said so; the
 * connection and the readings now sit together, and the Connected row keeps the free space on its line.
 * Every reading here is asked only while the page is open (api/machineStatus.ts).
 */
function ComputerPage() {
  return (
    <div data-scroll-view="one" data-settings-computer className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(28px+env(safe-area-inset-bottom))]">
      {/* Is the computer there, and has it been running all along (a reboot is the other thing that stops a
          thread), then what it has left, each a ring: the battery first, since it is the one that runs out
          soonest. (2026-12-04) The memory sits beside the processor: a machine deep in swap reads as idle
          cores while everything on it crawls, and the two together say which it is. (2026-12-20) */}
      <SettingsGroup label="Connection" phone>
        <ConnectionRow />
        <UptimeRow phone />
      </SettingsGroup>
      <SettingsGroup label="Resources" phone>
        <BatteryRow phone />
        <StorageRow phone />
        <ProcessorRow phone />
        <MemoryRow phone />
      </SettingsGroup>
    </div>
  )
}

/**
 * A page pushed inside the Settings sheet: mounted off the right edge first, then slid in on the next frames,
 * and unmounted once it has slid back out.
 */
function useSettingsPage() {
  const [mounted, setMounted] = useState(false)
  const [shown, setShown] = useState(false)
  return {
    mounted,
    shown,
    open: () => {
      setMounted(true)
      requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)))
    },
    close: () => {
      setShown(false)
      if (prefersReducedMotion()) setMounted(false)
    },
    settled: () => {
      if (!shown) setMounted(false)
    },
  }
}

// ── THE BODY BOTH SURFACES DRAW ──────────────────────────────────────────────────────────────────────

const THEME_OPTIONS: readonly { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
]
const ORDER_OPTIONS = [
  { value: "fifo", label: "Oldest" },
  { value: "lifo", label: "Newest" },
] as const
const QUEUE_SHOW_OPTIONS = [
  { value: "all", label: "All" },
  { value: "asks", label: "Needs you" },
] as const
const SNOOZE_OPTIONS = SNOOZE_PRESETS.map((p) => ({ value: p.value, label: p.kind === "calendar" ? `Until ${p.label}, ${p.detail}` : p.label }))

// EVERY ROW IS ONE TARGET where it has one thing to do (2026-12-01): a switch's row toggles from anywhere
// on it, as the snooze row opens its list from anywhere, and the GitHub row opens the account. The phone's
// rows are 52px tall, so the target is the row and never the 31px switch. A row with several choices
// (Theme, Order) keeps them as separate targets.
export function SettingsBody({
  phone,
  draft,
  update,
  perm,
  onNotifications,
  onAllowNotifications,
  offerUpdate,
}: {
  phone: boolean
  /** Null while the server settings load: the rows that write them wait, disabled, rather than guess. */
  draft: Settings | null
  update: (next: Settings) => void
  perm: NotifPerm
  onNotifications: (on: boolean) => void
  onAllowNotifications: () => void
  offerUpdate: boolean
}) {
  const { queueOrder, phoneQueueShow, snoozePreset, wrapCode, threadWidth, dictation, questionsRow } = useSnapshot(prefs)
  const theme = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot)
  return (
    <>
      {/* The readings lead. The desktop's status row under the prompt box carries the connection and the
          version, and its usage gauge (at the rail's foot, or in that row) opens the same usage card, so its
          Status group holds what nothing else on the page shows: the disk and the changelog. The phone has none
          of those, and these are what it opens Settings to check. */}
      <SettingsGroup label="Status" phone={phone}>
        {phone ? <StatusRows offerUpdate={offerUpdate} /> : (
          <>
            <StorageRow phone={false} />
            <ChangelogRow phone={false} />
          </>
        )}
      </SettingsGroup>
      {phone ? (
        <SettingsGroup label="Usage" phone>
          <UsageCard phone />
        </SettingsGroup>
      ) : null}

      {/* FIRST of the settings, on purpose: the one row that is an account rather than a preference, and
          the PR and issue watchers and the GitHub picker are off without it. It reads and writes through
          its own RPCs, so it does not wait for the draft. */}
      <SettingsGroup label="Account" phone={phone}>
        <GithubAccountRow phone={phone} />
        {/* Renders only on a tab holding a remote session, which in practice is a phone; the desktop's
            own loopback tab has nothing to sign out. */}
        {phone ? <SignOutThisDeviceRow /> : null}
      </SettingsGroup>

      <SettingsGroup label="Appearance" phone={phone}>
        <SettingsRow phone={phone} setting="theme" label="Theme" control={<SegmentedControl size={phone ? "md" : "sm"} label="Theme" value={theme.preference} options={THEME_OPTIONS} onChange={setThemePreference} />} />
        <SettingsRow phone={phone} setting="palette" label="Palette" description={SETTINGS_DESCRIPTION.palette} below={<PalettePicker touch={phone} />} />
        {/* DESKTOP ONLY: a phone's thread is narrower than the narrowest width, and a phone has no rail. */}
        {phone ? null : (
          <SettingsRow
            phone={false}
            setting="thread-width"
            label="Thread width"
            description={SETTINGS_DESCRIPTION.threadWidth}
            control={
              <div className="w-[132px] shrink-0">
                <Select
                  variant="bordered"
                  value={threadWidth}
                  onValueChange={(value) => {
                    if (isThreadWidth(value)) prefs.threadWidth = value
                  }}
                  options={[{ value: "standard", label: "Standard" }, { value: "wide", label: "Wide" }, { value: "widest", label: "Widest" }]}
                  indicatorPosition="right"
                  ariaLabel="Thread width"
                />
              </div>
            }
          />
        )}
        {phone ? null : (
          // One choice over two machine settings: Off is `projectRail: false`, and the other two keep the rail on
          // in a style (Settings.projectRailStyle). Turning it off keeps the style for when it comes back.
          <SettingsRow
            phone={false}
            setting="project-rail"
            label="Project sidebar"
            description={SETTINGS_DESCRIPTION.projectRail}
            control={
              <div className="w-[132px] shrink-0">
                <Select
                  variant="bordered"
                  value={!draft ? "labeled" : draft.projectRail ? draft.projectRailStyle : "off"}
                  disabled={!draft}
                  onValueChange={(value) => {
                    if (!draft) return
                    // A choice made here shows on this page, over whatever its knob chose (lib/projectRail.ts).
                    resetProjectRailChoice()
                    if (value === "off") update({ ...draft, projectRail: false })
                    else if (value === "labeled" || value === "icons") update({ ...draft, projectRail: true, projectRailStyle: value })
                  }}
                  options={[{ value: "labeled", label: "Labeled" }, { value: "icons", label: "Icons" }, { value: "off", label: "Off" }]}
                  indicatorPosition="right"
                  ariaLabel="Project sidebar"
                />
              </div>
            }
          />
        )}
        {/* This browser's own preference (lib/codeWrap.ts), and the phone is where it bites: at 393px a
            line of code holds about 36 characters, so most lines wrap. */}
        <SettingsRow
          phone={phone}
          setting="wrap-code"
          onPress={() => (prefs.wrapCode = !wrapCode)}
          label="Wrap code"
          description={SETTINGS_DESCRIPTION.wrapCode}
          control={<SettingsSwitch phone={phone} label="Wrap code" checked={wrapCode} onChange={(on) => (prefs.wrapCode = on)} />}
        />
      </SettingsGroup>

      <SettingsGroup label="Queue" phone={phone}>
        <SettingsRow
          phone={phone}
          setting="queue-order"
          label="Order"
          description={SETTINGS_DESCRIPTION.queueOrder}
          control={<SegmentedControl size={phone ? "md" : "sm"} label="Queue order" value={queueOrder} options={ORDER_OPTIONS} onChange={(v) => (prefs.queueOrder = v)} />}
        />
        <SettingsRow
          phone={phone}
          setting="queue-pinned"
          onPress={draft ? () => update({ ...draft, queuePinnedThreads: !draft.queuePinnedThreads }) : undefined}
          label="Include pinned threads"
          description={SETTINGS_DESCRIPTION.queuePinnedThreads}
          control={<SettingsSwitch phone={phone} label="Include pinned threads" checked={draft?.queuePinnedThreads ?? false} disabled={!draft} onChange={(queuePinnedThreads) => draft && update({ ...draft, queuePinnedThreads })} />}
        />
        {/* PHONE ONLY: a filter on the phone board's Queue tab (MobileBoard). The desktop cue has no tab to
            filter, and steps through every waiting thread. */}
        {phone ? (
          <SettingsRow
            phone
            setting="queue-show"
            label="Show"
            description={SETTINGS_DESCRIPTION.queueShow}
            control={<SegmentedControl size="md" label="Queue shows" value={phoneQueueShow} options={QUEUE_SHOW_OPTIONS} onChange={(v) => (prefs.phoneQueueShow = v)} />}
          />
        ) : null}
        {/* PHONE ONLY: the length the board's swipe and the ⋯ sheet snooze for. The desktop asks for a
            length on every snooze, so this would set nothing there. */}
        {phone ? (
          <SettingsRow
            phone
            setting="snooze-length"
            label="Snooze length"
            description={SETTINGS_DESCRIPTION.snoozeLength}
            control={<PhonePickerControl label="Snooze length" value={snoozePreset} options={SNOOZE_OPTIONS} onChange={(v) => { if (isSnoozePreset(v)) prefs.snoozePreset = v }} />}
          />
        ) : null}
      </SettingsGroup>

      {/* DESKTOP ONLY: the phone's prompt box draws no microphone (Composer.tsx), and no phone browser has
          the on-device recognizer it needs (lib/dictation.ts). */}
      {phone ? null : (
        <SettingsGroup label="Prompt box" phone={false}>
          <SettingsRow
            phone={false}
            setting="dictation"
            onPress={() => (prefs.dictation = !dictation)}
            label="Dictation"
            description={SETTINGS_DESCRIPTION.dictation}
            control={<SettingsSwitch phone={false} label="Dictation" checked={dictation} onChange={(on) => (prefs.dictation = on)} />}
          />
        </SettingsGroup>
      )}

      {/* Not on a browser that cannot show one (`currentPerm`), which is every phone: the switch is the
          machine's setting, and there it would turn on notifications for the desktop with nothing to show
          here. A tablet or a narrow desktop window that can show them keeps the group. */}
      {phone && perm === "unsupported" ? null : (
        <SettingsGroup label="Notifications" phone={phone}>
          <SettingsRow
            phone={phone}
            setting="notifications"
            onPress={draft ? () => onNotifications(!draft.notifications) : undefined}
            label="Show notifications"
            description={SETTINGS_DESCRIPTION.notifications}
            control={<SettingsSwitch phone={phone} label="Show notifications" checked={draft?.notifications ?? false} disabled={!draft} onChange={onNotifications} />}
          />
          {draft?.notifications ? (
            <div className={`relative px-[14px] ${phone ? "py-2.5" : "py-[11px]"}`}>
              <PermHint perm={perm} onAllow={onAllowNotifications} touch={phone} />
            </div>
          ) : null}
        </SettingsGroup>
      )}

      {/* DESKTOP ONLY: it picks the editor or Finder window a local file opens in on the machine running
          Frizz, which is not the phone in your hand. */}
      {phone ? null : (
        <SettingsGroup label="Files" phone={false}>
          <SettingsRow
            phone={false}
            setting="local-file-links"
            label="Local file links"
            description={SETTINGS_DESCRIPTION.localFileOpener}
            control={
              <div className="w-[150px] shrink-0">
                <Select
                  variant="bordered"
                  disabled={!draft}
                  value={draft?.localFileOpener ?? "system"}
                  onValueChange={(v) => draft && update({ ...draft, localFileOpener: v as Settings["localFileOpener"] })}
                  options={[
                    { value: "system", label: "System default" },
                    { value: "cursor", label: "Cursor" },
                    { value: "vscode", label: "VS Code" },
                    { value: "finder", label: "Reveal in Finder" },
                    { value: "copy", label: "Copy path" },
                  ]}
                  indicatorPosition="right"
                  ariaLabel="Local file link opener"
                />
              </div>
            }
          />
        </SettingsGroup>
      )}

      {/* LAST, on purpose: an experiment sits below every preference an operator ordinarily adjusts. On the
          phone too since 2026-12-01: a thread dispatched from the phone can start child threads. Off by
          default (Settings.childThreads). */}
      <SettingsGroup label="Experiments" phone={phone}>
        <SettingsRow
          phone={phone}
          setting="child-threads"
          onPress={draft ? () => update({ ...draft, childThreads: !draft.childThreads }) : undefined}
          label="Child threads"
          description={SETTINGS_DESCRIPTION.childThreads}
          control={<SettingsSwitch phone={phone} label="Child threads" checked={draft?.childThreads ?? false} disabled={!draft} onChange={(childThreads) => draft && update({ ...draft, childThreads })} />}
        />
        {/* On the phone too: a phone labels a thread from its ⋯ sheet and filters its board (MobileLabels.tsx).
            Machine-level (Settings.threadLabels), so one switch turns them on in every browser. */}
        <SettingsRow
          phone={phone}
          setting="thread-labels"
          onPress={draft ? () => update({ ...draft, threadLabels: !draft.threadLabels }) : undefined}
          label="Labels"
          description={SETTINGS_DESCRIPTION.threadLabels}
          control={<SettingsSwitch phone={phone} label="Labels" checked={draft?.threadLabels ?? false} disabled={!draft} onChange={(threadLabels) => draft && update({ ...draft, threadLabels })} />}
        />
        {/* On the phone too: the phone opens the same palette from its search button. Machine-level
            (Settings.transcriptSearch): one index serves every project on the machine, and turning it off deletes it. */}
        <SettingsRow
          phone={phone}
          setting="transcript-search"
          onPress={draft ? () => update({ ...draft, transcriptSearch: !draft.transcriptSearch }) : undefined}
          label="Message search"
          description={SETTINGS_DESCRIPTION.transcriptSearch}
          control={<SettingsSwitch phone={phone} label="Message search" checked={draft?.transcriptSearch ?? false} disabled={!draft} onChange={(transcriptSearch) => draft && update({ ...draft, transcriptSearch })} />}
        />
        {/* This browser's own (lib/prefs.ts): the way into the questions view, a row at the head of the sidebar
            on a desktop (QuestionsRow.tsx) and a Threads | Questions switch atop the Queue on a phone (MobileBoard.tsx). */}
        <SettingsRow
          phone={phone}
          setting="questions-row"
          onPress={() => (prefs.questionsRow = !questionsRow)}
          label="Questions view"
          description={SETTINGS_DESCRIPTION.questionsRow}
          control={<SettingsSwitch phone={phone} label="Questions view" checked={questionsRow} onChange={(on) => (prefs.questionsRow = on)} />}
        />
      </SettingsGroup>
    </>
  )
}

/** The live connection, in the words the board's ⋯ sheet used before Settings took its reading over. */
const CONNECTION_WORD: Record<ConnectionState, { dot: string; word: string }> = {
  open: { dot: "bg-live", word: "Connected" },
  connecting: { dot: "bg-muted", word: "Connecting" },
  closed: { dot: "bg-danger-fill", word: "Disconnected" },
}

/** The phone's Status group: the connection, then Frizz's version and its update. Quota is its own Usage group. */
function StatusRows({ offerUpdate }: { offerUpdate: boolean }) {
  const supervisor = useSupervisorStatus()
  const version = supervisor.data?.version
  // Always drawn, and always two lines like the update row that replaces it once the supervisor
  // answers: the card must not grow or shrink by a pixel as the readings arrive.
  const versionRow = (
    <SettingsRow
      phone
      setting="version"
      leading={<FrizzMark />}
      label={<FrizzVersion version={version} />}
      description={<span className="block truncate">{supervisor.isPending ? "Checking for updates…" : version ? "Updates are not offered here" : "Version unknown"}</span>}
    />
  )
  return (
    <>
      <ConnectionRow />
      <MobileUpdateRow installable={offerUpdate} fallback={versionRow} />
      <ChangelogRow phone />
    </>
  )
}

/**
 * WHAT THIS PHONE IS CONNECTED TO, AND WHAT IT MAY DO THERE (2026-12-01). The row named the page's own host
 * until then: the address already in the address bar, which said nothing the dot did not. It names the
 * machine instead (the supervisor's `remoteHost`, "the Mac"), says what this session may do there, and
 * offers the one thing a phone can do about a dropped connection, which is to load the page again.
 *
 * In Settings it is also the way to the computer's page (2026-12-03): a press anywhere opens it, and the line
 * carries the free space, the one reading worth a glance. On that page it is the plain row, with no way
 * further in.
 */
function ConnectionRow() {
  const { connection } = useSnapshot(store)
  const status = useSupervisorStatus().data
  const openPage = useContext(SettingsPages)
  const disk = useMachineStatus().status?.disk
  const conn = CONNECTION_WORD[connection]
  const machine = status?.remoteSession ? status.remoteHost ?? "the computer running Frizz" : undefined
  const label = connection === "open" ? `${conn.word}${machine ? ` to ${machine}` : ""}`
    : connection === "connecting" ? `${conn.word}${machine ? ` to ${machine}` : ""}…`
    : `${conn.word}${machine ? ` from ${machine}` : ""}`
  const state = connection === "closed" ? "Threads stop updating until it reconnects"
    : connection === "connecting" ? "Threads catch up once it connects"
    : !machine ? "Threads update as they change"
    : status?.remoteAccess === "read-and-answer" ? "Can read threads and answer questions"
    : "Full control"
  const description = openPage && disk ? `${state} · ${formatBytes(disk.freeBytes)} free` : state
  const open = openPage ? () => openPage("computer") : undefined
  return (
    <SettingsRow
      phone
      setting="connection"
      leading={<ConnectionMark dot={conn.dot} />}
      label={label}
      description={<span className="block truncate tabular-nums">{description}</span>}
      onPress={open}
      control={connection === "closed" ? <SettingsAction phone data="data-connection-reload" onClick={() => navigate(null, { reason: "the phone's Settings asked to reconnect" })}>Reload</SettingsAction>
        : open ? <PageChevron label="Open this computer's details" onClick={open} /> : undefined}
    />
  )
}

/**
 * The way into a page, as iOS Settings draws it: a chevron at the row's edge, the one control a keyboard or a
 * screen reader reaches (the row's own press is hidden from them). Ink placed as the picker's chevron
 * (SettingsParts' PhonePickerControl): it paints 6 of its 15 box px, so -mr-[5px] puts it on the card's inset.
 */
function PageChevron({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="flex shrink-0 items-center self-stretch rounded-md text-muted outline-none focus-visible:ring-2 focus-visible:ring-focus">
      <ChevronRight size={15} aria-hidden className="-mr-[5px]" />
    </button>
  )
}

/**
 * The release notes. On the phone the changelog opens as a page inside Settings, so back returns to Settings
 * (PhoneSettingsSheet). The desktop has no pages, so it closes Settings and opens the changelog's own sheet,
 * as ⌘K and the toast an update leaves do; it was phone-only until 2026-12-03, which left the desktop's
 * Settings with no way to it.
 */
function ChangelogRow({ phone }: { phone: boolean }) {
  const openPage = useContext(SettingsPages)
  const open = () => {
    if (openPage) return openPage("changelog")
    if (!closeSettingsAnimated()) store.showSettings = false
    pushChangelogDrawer()
  }
  return (
    <SettingsRow
      phone={phone}
      setting="changelog"
      leading={<ChangelogMark phone={phone} />}
      label="Changelog"
      onPress={open}
      control={<SettingsAction phone={phone} data="data-changelog-open" onClick={open}>Open</SettingsAction>}
    />
  )
}

// Two ink corrections, read off 8x pixels in sans on a phone (2026-12-02): the megaphone's ink sat 0.69px low
// in its circle, and on this one-line row the circle sat 0.375px high of the name's cap band. Within 0.125px
// of both after. The desktop's 28px circle (the GitHub row's size) takes the glyph's correction scaled to its
// 14px, and on the desktop's one-line row the circle sat 0.75px high of the name's cap band (2026-12-03, sans,
// ink-align); the glyph read +0.1px after.
function ChangelogMark({ phone }: { phone: boolean }) {
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-full border border-border-strong bg-panel-2 text-fg ${phone ? "size-[30px] translate-y-[0.5px]" : "size-7 translate-y-[0.75px]"}`}>
      <Megaphone size={phone ? 15 : 14} className={phone ? "-translate-y-[0.7px]" : "-translate-y-[0.65px]"} />
    </span>
  )
}

// THE STATUS ROWS LEAD WITH A MARK, as the GitHub row under them does, so all three names start on one
// line (2026-12-01): the connection's bare 8px dot pushed its name in by 20px and the Frizz row's not at
// all. The connection is the machine with its state on it; Frizz is the app's own icon.
function ConnectionMark({ dot }: { dot: string }) {
  return (
    <span aria-hidden className="relative flex size-[30px] shrink-0 items-center justify-center rounded-full border border-border-strong bg-panel-2 text-fg">
      <Laptop size={16} />
      <span className={`absolute -bottom-0.5 -right-0.5 size-[10px] rounded-full ring-2 ring-panel ${dot}`} />
    </span>
  )
}

function FrizzMark() {
  return <img aria-hidden alt="" src="/favicon.svg" className="size-[30px] shrink-0" />
}

/** "Frizz" and the running version, the update row's name in every state. */
function FrizzVersion({ version, dot = false }: { version?: string; dot?: boolean }) {
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <span className="shrink-0">Frizz</span>
      {version ? <span data-mobile-update-version className="min-w-0 truncate tabular-nums text-muted">{version}</span> : null}
      {dot ? <span data-mobile-update-row-notification aria-hidden className={UPDATE_DOT} /> : null}
    </span>
  )
}

/**
 * The phone's update row: the desktop status row's button as a Status row (same hook, same request, same
 * blocking overlay), always two lines.
 *
 * ONE PLACE FOR EACH THING (2026-12-01). Its name was "Frizz", "Update available", "Update undone",
 * "Updating…" or the launcher's download title by turns, and the version moved between the name and the
 * line under it. The name is now always Frizz and the RUNNING version, and the line under it is always the
 * state: "Up to date · checked 4m ago", "0.14.0 is available", the download's live reading, "Updating…".
 * A newer version OBSERVED, a patch included, dots the name, as the board gear's dot (`updateNews`) does.
 *
 * ITS VERB FOLLOWS THE STATE: Update while something newer is there, Check while nothing is. Check asks the
 * launcher to look now (useUpdateCheck), rather than waiting up to half an hour for its own probe; a
 * launcher that cannot look on request draws no Check. `installable` is false where nothing could finish an
 * update (see SettingsDrawer's offerUpdate): the row still checks and says what it found, but offers no
 * Update. A rejected request leaves its failure card inline under the row, dismissible.
 *
 * When the launcher installed a version and went back from it because it kept stopping, the line says so:
 * "Up to date" would be false there, since the launcher has only stopped offering that version.
 *
 * With no supervisor to update through, the row is `fallback`: the bare version, or nothing.
 */
export function MobileUpdateRow({ fallback = null, installable = true }: { fallback?: ReactNode; installable?: boolean }) {
  const control = useUpdateRestart()
  const check = useUpdateCheck()
  // Before the early return: a hook runs on every render or on none.
  const total = useTickingElapsed(control.preparing)
  if (!control.visible) return <>{fallback}</>
  // The launcher installed this version and went back from it: the row says so, with the step it undid.
  const undone = control.current ? control.rejected : undefined
  // Downloading ahead of the restart: the line is the launcher's title, with the live step's reading.
  const preparing = control.preparing
  // One line has no room to say WHICH step a count belongs to, so a build's row counts the whole build:
  // the running step's own count fell back to 0s each time one step handed over to the next.
  // A download's share stays its own.
  const live = preparing?.steps.find((step) => step.state === "live" || step.state === "stalled")
  const reading = live?.elapsedMs !== undefined ? total : live?.note
  const newer = updateNews(control) !== "none" && !preparing ? control.updateVersion : undefined
  const busy = control.busy || preparing !== undefined
  // EVERY STATE IS TWO LINES. The row goes offered → updating → reloaded, or offered → failed, and a state
  // that dropped its second line moved everything under it by that line. The line is cut, never wrapped,
  // so a long reading cannot add a third.
  const state: ReactNode = preparing
    ? [preparing.title, reading].filter(Boolean).join(" · ")
    : control.busy
      ? control.update ? "Updating…" : "Restarting…"
      : check.checking
        ? "Checking for updates…"
        : check.error
          ? <span data-mobile-update-check-error className="text-danger">{check.error}</span>
          : undone
            ? <span data-mobile-update-undone>{undone} kept stopping, so it was undone</span>
            : newer
              ? <span data-mobile-update-step>{newer} is available</span>
              : control.update
                ? "A newer build is ready"
                : control.current
                  ? `Up to date${check.checked ? ` · checked ${check.checked}` : ""}`
                  : "Restart to recover"
  const verb = busy ? null
    : control.update ? (installable ? "Update" : null)
    : control.current ? (check.available ? "Check" : null)
    : installable ? "Restart" : null
  const act = verb === "Check" ? (check.checking ? undefined : check.run) : verb ? () => void control.run() : undefined
  return (
    <div
      data-mobile-update
      // The row's state for tests, read from what it does rather than its words: "offer" while a tap can
      // start something, "updating" from the tap until the reload, "preparing" while the launcher shows its
      // download, and "current" when it is up to date. The same states the old row's button carried as
      // disabled, aria-busy and data-preparing (#128).
      data-mobile-update-state={preparing ? "preparing" : control.busy ? "updating" : control.current ? "current" : "offer"}
      aria-busy={busy || check.checking || undefined}
    >
      <SettingsRow
        phone
        setting="update"
        leading={<FrizzMark />}
        label={<FrizzVersion version={control.version} dot={Boolean(newer) && !control.busy} />}
        description={<span data-mobile-update-reading className="block min-h-[17px] truncate">{state}</span>}
        // The whole row is its verb's target, as the Changelog row under it is Open's (SettingsBody's rule).
        onPress={verb ? () => act?.() : undefined}
        control={verb ? (
          <SettingsAction
            phone
            primary={verb === "Update" && Boolean(newer)}
            disabled={verb === "Check" && check.checking}
            data="data-mobile-update-action"
            onClick={() => act?.()}
          >
            {verb}
          </SettingsAction>
        ) : null}
      />
      {control.shownError ? (
        <RestartFailureNotice mobile update={control.update} message={control.shownError} outcome={control.outcome} onDismiss={control.dismiss} />
      ) : null}
    </div>
  )
}

// The row's dot: the board gear's 5px dot (MobileBoard.tsx GEAR_DOT), so the two read as one mark.
// It sits on the label's CAP BAND, not its line box: an empty flex item's baseline is its bottom edge,
// so `self-baseline` puts that edge on the text baseline, and the translate lifts the dot by half the
// resolved cap height less its own radius — centered on the capitals in any font, at any size.
const UPDATE_DOT = "size-[5px] shrink-0 self-baseline translate-y-[calc(2.5px_-_0.5cap)] rounded-full bg-accent"

// Quiet, small permission-state line under the notifications toggle. Everything is muted (the old
// loud-red denied line read as an error); the denied state additionally offers a recovery assist,
// since a page can't re-prompt once denied.
//
// NOT YET ASKED is the one state the page can do something about, so it carries the button that asks:
// the line and its action on one row, the action at the right, as the GitHub account's row has them.
// `touch` is the phone's sheet, at its scale.
export function PermHint({ perm, onAllow, touch = false }: { perm: NotifPerm; onAllow: () => void; touch?: boolean }) {
  const line = touch ? "text-[13px] leading-[17px]" : "text-[12px] leading-4"
  if (perm === "denied") return <NotifDeniedHelp />
  const text: Record<Exclude<NotifPerm, "denied" | "default">, string> = {
    granted: "Browser permission granted — notifications fire when the window is hidden.",
    unsupported: "This browser does not support desktop notifications.",
  }
  if (perm !== "default") return <span className={`text-muted ${line}`}>{text[perm]}</span>
  return (
    <div className="flex items-center justify-between gap-3">
      <span className={`text-muted ${line}`}>Not yet allowed in this browser, so none are shown.</span>
      <SettingsControlEnd phone={touch}>
        <SettingsAction phone={touch} data="data-allow-notifications" onClick={onAllow}>Allow notifications</SettingsAction>
      </SettingsControlEnd>
    </div>
  )
}

type Browser = "chrome" | "edge" | "safari" | "firefox" | "other"
function detectBrowser(): Browser {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : ""
  if (/Firefox\//.test(ua)) return "firefox"
  if (/Edg\//.test(ua)) return "edge"
  if (/OPR\/|Brave\//.test(ua)) return "other"
  if (/Chrome\//.test(ua)) return "chrome"
  if (/Safari\//.test(ua)) return "safari"
  return "other"
}

// Once a site's notification permission is DENIED, the page can no longer meaningfully re-invoke
// requestPermission, and chrome://about: URLs can't be opened from a web page — so no real deep link
// exists. Best UX: browser-specific one-line instructions, plus (Chromium) the exact site-settings
// address as selectable + copyable mono text. Muted + small; only shown in the denied state.
function NotifDeniedHelp() {
  const browser = useMemo(detectBrowser, [])
  const origin = typeof location !== "undefined" ? location.origin : ""
  const chromiumUrl = `${browser === "edge" ? "edge" : "chrome"}://settings/content/siteDetails?site=${encodeURIComponent(origin)}`

  return (
    <div className="flex flex-col gap-1 text-[11px] text-muted-70">
      <span>Notifications are blocked for this site. Re-enable them in your browser, then reload.</span>
      {browser === "chrome" || browser === "edge" ? (
        <CopyableAddress url={chromiumUrl} hint="Paste this into a new tab, set Notifications → Allow:" />
      ) : browser === "safari" ? (
        <span>Safari → Settings → Websites → Notifications → allow {hostOf(origin)}, then reload.</span>
      ) : browser === "firefox" ? (
        <span>Firefox → Settings → Privacy &amp; Security → Permissions → Notifications → Settings → allow this site.</span>
      ) : (
        <span>Open this site's notification permission in your browser's settings and set it to Allow.</span>
      )}
    </div>
  )
}

function hostOf(origin: string) {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

function CopyableAddress({ url, hint }: { url: string; hint: string }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await copyTextToClipboard(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard blocked — the address is still selectable inline */
    }
  }
  return (
    <span className="flex w-full flex-col gap-1">
      <span>{hint}</span>
      <span className="flex min-w-0 items-center gap-1.5">
        <code className="min-w-0 flex-1 font-mono-keep select-all rounded border border-border bg-bg px-1.5 py-0.5 text-[10.5px] text-fg/90 break-all">
          {url}
        </code>
        <button
          type="button"
          onClick={copy}
          aria-label="Copy address"
          // Drawn 22px. Its target is 42 by 44: over the gap before it, out to the card's edge, and 11px above and below.
          className="relative shrink-0 rounded border border-border p-1 text-muted hover:bg-panel-2 hover:text-fg transition-colors after:absolute after:-inset-y-[12px] after:-left-[7px] after:-right-[15px]"
        >
          {copied ? <Check size={11} className="text-live" /> : <Copy size={11} />}
        </button>
      </span>
    </span>
  )
}

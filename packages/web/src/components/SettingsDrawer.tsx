import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { useSnapshot } from "valtio"
import { ArrowLeft, Check, ChevronRight, Copy } from "lucide-react"
import { type Settings } from "@frizz/shared"
import { store, type ConnectionState } from "../store.ts"
import { copyTextToClipboard } from "../lib/clipboard.ts"
import { isThreadWidth, prefs } from "../lib/prefs.ts"
import { getThemeSnapshot, setThemePreference, subscribeTheme, type ThemePreference } from "../lib/theme.ts"
import { registerSettingsClose } from "../lib/overlays.ts"
import { SETTINGS_HELP } from "../lib/settingsHelp.ts"
import { SHEET_CLOSE_MS, SHEET_PANEL_CLASS, SHEET_SCRIM_CLASS, prefersReducedMotion } from "../lib/sheet.ts"
import { SaveStatus, useSettingsDraft, type SaveState } from "../hooks/useSettingsAutosave.tsx"
import { useIsMobile } from "../lib/mobile.ts"
import { SNOOZE_PRESETS, isSnoozePreset } from "../lib/snooze.ts"
import { useSupervisorStatus } from "../api/supervisorStatus.ts"
import { isRemoteSession } from "../api/signOut.ts"
import { QuotaMeters } from "./QuotaBar.tsx"
import { RestartFailureNotice, UPDATE_UNDONE, updateNews, useUpdateRestart } from "./RestartFrizzButton.tsx"
import { useTickingElapsed } from "./BootProgress.tsx"
import { SignOutThisDeviceRow } from "./SignOutThisDeviceRow.tsx"
import { GithubAccountField } from "./GithubAccountField.tsx"
import { SheetHeader } from "./ui/SheetHeader.tsx"
import { Select } from "./ui/Select.tsx"
import { SettingsField } from "./SettingsField.tsx"
import { PalettePicker } from "./PalettePicker.tsx"
import { Z_MODAL } from "../lib/layers.ts"
import { ModalSurface } from "./ui/ModalSurface.tsx"

export type NotifPerm = "default" | "granted" | "denied" | "unsupported"
// A PHONE'S BROWSER CANNOT SHOW THESE, whatever `Notification.permission` says. Frizz raises a notification
// from the page itself (`new Notification`, api/board-stream.ts) once the page is hidden. Chrome for Android
// refuses that constructor (it throws: a notification there comes from a service worker, and Frizz has
// none), and iOS suspends a hidden page before the event that would raise one reaches it. Until 2026-11-19
// a phone's Settings offered the switch and "Allow notifications", took the permission, and nothing ever
// came of it; the denied state then gave the desktop Safari's menu path. A phone reads as unsupported, and
// its settings page draws no row for it (MobileSettings).
function currentPerm(): NotifPerm {
  if (typeof Notification === "undefined" || isPhoneBrowser()) return "unsupported"
  return Notification.permission as NotifPerm
}
/** A phone's or tablet's browser. An iPad asks for the desktop site, so it is told by its touch points. */
function isPhoneBrowser(): boolean {
  if (typeof navigator === "undefined") return false
  return /Android|iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
}

// The drawer holds ONLY what belongs to the machine and this browser — appearance, the rail, how local
// links open, code wrapping, queue order, notifications. Everything that belongs to a project or to one
// runtime is edited where it applies: a runtime's launch settings behind the gear on its band in the
// model picker (AgentSettingsPopover), the GitHub triage prompt behind the gear in the GitHub picker's
// header (GithubPromptPopover). A "Project settings" tab stood here for a few hours on 2026-09-19
// carrying that prompt a second time; the maintainer's call was that moving a setting to its context
// means it no longer lives here at all, so the tab strip went with it.
export function SettingsDrawer({ offerUpdate = false }: {
  /**
   * Show the phone page's "Update Frizz" row. Only the board passes it: an update is finished by
   * PageFrame's supervisor monitor and RestartOverlay (PageFrame.tsx), which the board and the full-screen
   * thread page stand in and the Projects page (`/`) does not, so the same row there would raise no
   * overlay and never reload onto the new version.
   */
  offerUpdate?: boolean
} = {}) {
  const { draft, update, saveState, flush } = useSettingsDraft()
  const isMobile = useIsMobile()
  const [perm, setPerm] = useState<NotifPerm>(currentPerm())

  // Enter/exit animation. `shown` drives the slide (mount → next frame flips it true → slides in;
  // close flips it false → slides out). App renders <SettingsDrawer> only while showSettings is true,
  // so we keep ourselves mounted through the exit by delaying the store write until the slide ends.
  const [shown, setShown] = useState(false)
  const [closing, setClosing] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(id)
  }, [])

  // Let App's window-level Esc handler trigger THIS animated close (slide-out) rather than flipping the
  // store flag and unmounting instantly. `close` is a hoisted declaration, so referencing it here is safe.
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
    window.setTimeout(() => (store.showSettings = false), prefersReducedMotion() ? 0 : SHEET_CLOSE_MS)
  }

  // Turning notifications on requests browser permission if not yet decided; we keep the toggle
  // truthful about the OS-level grant so a green checkbox can't imply notifications that won't fire.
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

  if (isMobile) {
    return (
      <MobileSettingsPage
        shown={shown}
        onClose={close}
        saveState={saveState}
        notifications={draft ? draft.notifications : null}
        onNotifications={toggleNotifications}
        perm={perm}
        onAllowNotifications={allowNotifications}
        offerUpdate={offerUpdate}
      />
    )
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
      <div
        data-settings-panel
        className={`${SHEET_PANEL_CLASS} w-[560px] max-w-[94vw] ${shown ? "translate-x-0" : "translate-x-full"}`}
      >
        <SheetHeader title="Settings" actions={<SaveStatus state={saveState} />} onClose={close} />

        <div data-scroll-view="one" className="flex-1 overflow-y-auto p-5 flex flex-col gap-6">
          {/* FIRST, on purpose: the one row that is an account rather than a preference, and the PR and
              issue watchers and the GitHub picker are off without it. Frizz's OWN GitHub sign-in
              (machine-wide, read-only) is not a server Settings value: it reads and writes through its
              own RPCs, so it does not wait for the draft. */}
          <SettingsField label="GitHub" help={SETTINGS_HELP.github}>
            <GithubAccountField />
          </SettingsField>

          {/* Browser appearance remains usable even while server settings are unavailable. */}
          <SettingsField label="Appearance" help={SETTINGS_HELP.appearance}>
            <AppearanceControl />
          </SettingsField>
          <SettingsField label="Palette" help={SETTINGS_HELP.palette}>
            <PalettePicker />
          </SettingsField>
          {/* Client-only too (localStorage prefs proxy), so it does not wait for the draft either. Not in the
              phone's settings below: a phone's thread is narrower than the narrowest choice. */}
          <SettingsField label="Thread width" help={SETTINGS_HELP.threadWidth}>
            <ThreadWidthControl />
          </SettingsField>
          {!draft ? (
            <div className="text-[13px] text-muted">Loading server settings…</div>
          ) : (
            <>
            <SettingsField label="Project sidebar" help={SETTINGS_HELP.projectRail}>
              <OnOffToggle value={draft.projectRail} onChange={(projectRail) => update({ ...draft, projectRail })} />
            </SettingsField>

            {/* Client-only (localStorage, not server Settings): whether a long line of code wraps or
                scrolls its block. It never travels to the server, so it's wired straight to the prefs
                proxy rather than the draft. */}
            <SettingsField label="Wrap code" help={SETTINGS_HELP.wrapCode}>
              <WrapCodeToggle />
            </SettingsField>

            {/* Client-only (localStorage): whether the prompt box offers its own microphone. */}
            <SettingsField label="Dictation" help={SETTINGS_HELP.dictation}>
              <DictationToggle />
            </SettingsField>

            {/* Same segmented Off/On control as every other row (the old bare checkbox matched
                nothing else in the form). Off left, On right — switch convention. */}
            <SettingsField label="Desktop notifications" help={SETTINGS_HELP.notifications}>
              <OnOffToggle value={draft.notifications} onChange={toggleNotifications} />
              {draft.notifications && <PermHint perm={perm} onAllow={allowNotifications} />}
            </SettingsField>

            {/* An experiment, so it sits below every preference an operator ordinarily adjusts and
                above only the one power-user knob. Off by default (Settings.childThreads). */}
            <SettingsField label="Child threads" experimental help={SETTINGS_HELP.childThreads}>
              <OnOffToggle value={draft.childThreads} onChange={(childThreads) => update({ ...draft, childThreads })} />
            </SettingsField>

            {/* LAST, on purpose: which editor a vetted local path opens in is the one power-user
                knob in the drawer, so it sits below everything an ordinary operator adjusts. */}
            <SettingsField label="Local file links" help={SETTINGS_HELP.localFileOpener}>
              <Select
                variant="bordered"
                value={draft.localFileOpener ?? "system"}
                onValueChange={(v) => update({ ...draft, localFileOpener: v as Settings["localFileOpener"] })}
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
            </SettingsField>
            </>
          )}
        </div>
      </div>
    </ModalSurface>
  )
}

// ── THE PHONE'S SETTINGS PAGE ────────────────────────────────────────────────────────────────────────
//
// Below the phone breakpoint Settings is a full page, not a sheet beside a board (phone design
// 2026-09-30, scratch/mobile-simplify/v2.html § 6). Two things differ from the desktop drawer, and each
// is the design's call:
//
//   · IT LEADS WITH THE READINGS. The board's ⋯ sheet used to carry the connection dot and the quota
//     chips; that sheet is gone and its gear opens this page, so the readings arrive here first — they
//     are what a phone opens Settings to check.
//   · IT HOLDS ONLY WHAT MEANS SOMETHING ON A PHONE. The project sidebar, local file links and GitHub
//     sign-in (a once-per-machine setup, which a phone reaches through the new-thread "Issue or PR" chip)
//     are desktop-only rows and do not render here; the SERVER values behind them are untouched, so the
//     desktop reads exactly what it did. Snooze length is here instead: it sets the preset the
//     board's swipe and the ⋯ sheet use, and the phone has no other place to choose it. So is Wrap
//     code, a preference of this browser that a narrow screen meets on nearly every line of code.
//
// Plain full-width rows under section labels — no grouped-inset cards, no iOS chrome.
//
// ADDED 2026-10-08 (maintainer, on #52): "Update Frizz", as a row beside the `Frizz {version}` footer.
// The phone had no way to update at all; #52 proposed bringing back a ⋯ sheet on the board to hold it,
// and the maintainer kept the gear instead, with a dot on it when a new release line is out. From
// 2026-11-30 (#116) that dot lights for a patch too (`updateNews`).

/** The live connection, in the words the board's ⋯ sheet used before this page took its reading over. */
const CONNECTION_WORD: Record<ConnectionState, { dot: string; word: string }> = {
  open: { dot: "bg-live", word: "Connected" },
  connecting: { dot: "bg-muted", word: "Connecting…" },
  closed: { dot: "bg-danger-fill", word: "Disconnected" },
}

const MOBILE_ROW = "flex min-h-[52px] items-center gap-3 border-b border-border/70 px-[18px] text-[15.5px] text-fg"

function MobileSection({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="m-0 px-[18px] pb-1.5 pt-[18px] text-[12.5px] font-semibold leading-[17px] text-muted">{label}</h2>
      <div className="border-t border-border/70">{children}</div>
    </section>
  )
}

/**
 * A row whose value opens the phone's own picker: the row shows the value and a chevron, and an
 * invisible native `<select>` covers the whole row, so a tap anywhere on it raises the platform's
 * wheel or list — the control a phone already knows how to drive.
 */
function MobilePickerRow<V extends string>({
  label,
  value,
  options,
  onChange,
  data,
}: {
  label: string
  value: V
  options: readonly { value: V; label: string }[]
  onChange: (value: V) => void
  data: string
}) {
  const shown = options.find((o) => o.value === value)?.label ?? value
  return (
    <label data-mobile-setting={data} className={`${MOBILE_ROW} relative`}>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="flex shrink-0 items-center gap-1 text-[14px] text-muted">
        {shown}
        {/* Ink, not box: the chevron paints 6 of its 15 box px, centred. -mr-[5px] lands its ink on the
            row's 18px inset, the same right edge the theme segments and the switch draw to, and
            -ml-[3px] leaves ~6px of ink after the value (measured 9.6 → 6.6 and 23.6 → 18.6 from the
            row's edge, sans, 2026-09-30). */}
        <ChevronRight size={15} aria-hidden className="-ml-[3px] -mr-[5px]" />
      </span>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value as V)}
        className="absolute inset-0 cursor-pointer appearance-none opacity-0"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  )
}

/** Theme as three joined segments. Each segment is 30px of ink with a 44px hit area around it. */
function MobileThemeSegments() {
  const theme = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot)
  const options: { value: ThemePreference; label: string }[] = [
    { value: "system", label: "System" },
    { value: "dark", label: "Dark" },
    { value: "light", label: "Light" },
  ]
  return (
    <div role="radiogroup" aria-label="Theme" className="flex shrink-0 rounded-[9px] border border-border-strong">
      {options.map((o, i) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={theme.preference === o.value}
          onClick={() => setThemePreference(o.value)}
          className={`relative h-[30px] px-[11px] text-[13px] after:absolute after:inset-x-0 after:-inset-y-[7px] after:content-[''] ${
            i > 0 ? "border-l border-border-strong" : ""
          } ${i === 0 ? "rounded-l-[8px]" : ""} ${i === options.length - 1 ? "rounded-r-[8px]" : ""} ${
            theme.preference === o.value ? "bg-fg text-bg" : "text-muted"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** On/off as a switch: 40×24 of ink, the row's full height to hit. */
function MobileSwitch({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-10 shrink-0 rounded-full after:absolute after:-inset-x-2 after:-inset-y-[10px] after:content-[''] disabled:opacity-45 ${checked ? "bg-fg" : "bg-border-strong"}`}
    >
      <span className={`absolute top-[3px] size-[18px] rounded-full ${checked ? "right-[3px] bg-bg" : "left-[3px] bg-muted"}`} />
    </button>
  )
}

function MobileSettingsPage({
  shown,
  onClose,
  saveState,
  notifications,
  onNotifications,
  perm,
  onAllowNotifications,
  offerUpdate,
}: {
  shown: boolean
  onClose: () => void
  saveState: SaveState
  /** Null while the server settings are still loading — the switch waits rather than guessing. */
  notifications: boolean | null
  onNotifications: (on: boolean) => void
  perm: NotifPerm
  onAllowNotifications: () => void
  offerUpdate: boolean
}) {
  const { connection } = useSnapshot(store)
  const { queueOrder, snoozePreset, wrapCode } = useSnapshot(prefs)
  const conn = CONNECTION_WORD[connection]
  const supervisor = useSupervisorStatus()
  const version = supervisor.data?.version
  return (
    <ModalSurface
      data-mobile-settings-page
      // A modal dialog in Radix's layer stack for the same reasons as the desktop sheet (see
      // SettingsDrawer). On the phone it matters more: a thread drawer there is a MODAL Radix layer, so a
      // page outside that stack would draw over it and take no tap.
      label="Settings"
      className={`fixed inset-0 ${Z_MODAL} flex flex-col bg-bg text-sm pt-[env(safe-area-inset-top)] transition-transform duration-200 ease-out motion-reduce:transition-none ${
        shown ? "translate-x-0" : "translate-x-full"
      }`}
    >
      <header className="flex h-[56px] shrink-0 items-center gap-0.5 border-b border-border/70 pl-0.5 pr-[18px]">
        <button
          aria-label="Back"
          onClick={onClose}
          className="flex size-[44px] shrink-0 items-center justify-center rounded-full text-fg/85 active:bg-hover-strong"
        >
          <ArrowLeft size={21} strokeWidth={2.1} />
        </button>
        <h1 className="m-0 min-w-0 flex-1 truncate pl-0.5 text-[16.5px] font-semibold tracking-[-0.01em] text-fg">Settings</h1>
        <SaveStatus state={saveState} />
      </header>

      <div data-scroll-view="one" className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
        <div data-mobile-connection className="flex items-center gap-2 px-[18px] pb-1 pt-[14px] text-[14px] leading-[20px] text-fg">
          <span aria-hidden className={`size-2 shrink-0 rounded-full ${conn.dot}`} />
          <span className="min-w-0 truncate">
            {conn.word}
            {connection === "open" ? ` · ${location.host}` : null}
          </span>
        </div>
        <div className="px-[18px] pb-1 pt-2.5">
          <QuotaMeters />
        </div>

        <MobileSection label="Appearance">
          <div className={MOBILE_ROW}>
            <span className="min-w-0 flex-1 truncate">Theme</span>
            <MobileThemeSegments />
          </div>
          {/* Its own block, not a row: four tiles need the page's width, so the label sits above them. */}
          <div data-mobile-setting="palette" className="flex flex-col gap-2.5 border-b border-border/70 px-[18px] pb-3.5 pt-3 text-[15.5px] text-fg">
            <span>Palette</span>
            <PalettePicker touch />
          </div>
          {/* This browser's own preference (lib/codeWrap.ts), and the phone is where it bites: at 393px a
              line of code holds about 36 characters, so most lines wrap, and until 2026-11-19 only the
              desktop drawer could turn that off. */}
          <div className={MOBILE_ROW}>
            <span className="min-w-0 flex-1 truncate">Wrap code</span>
            <MobileSwitch label="Wrap code" checked={wrapCode} onChange={(on) => (prefs.wrapCode = on)} />
          </div>
        </MobileSection>

        <MobileSection label="Queue">
          <MobilePickerRow
            data="queue-order"
            label="Order"
            value={queueOrder}
            options={[
              { value: "fifo", label: "Oldest first" },
              { value: "lifo", label: "Newest first" },
            ]}
            onChange={(v) => (prefs.queueOrder = v)}
          />
          <MobilePickerRow
            data="snooze-length"
            label="Snooze length"
            value={snoozePreset}
            options={SNOOZE_PRESETS.map((p) => ({ value: p.value, label: p.kind === "calendar" ? `Until ${p.label}, ${p.detail}` : p.label }))}
            onChange={(v) => {
              if (isSnoozePreset(v)) prefs.snoozePreset = v
            }}
          />
          {/* Not where the browser cannot show one (`currentPerm`): the switch is the machine's setting, and
              on a phone it would be a switch for the desktop's notifications with nothing to show here. */}
          {perm !== "unsupported" && (
            <div className={MOBILE_ROW}>
              <span className="min-w-0 flex-1 truncate">Notifications</span>
              <MobileSwitch
                label="Notifications"
                checked={notifications === true}
                disabled={notifications === null}
                onChange={onNotifications}
              />
            </div>
          )}
          {notifications && perm !== "unsupported" ? (
            <div className="border-b border-border/70 px-[18px] py-2.5">
              <PermHint perm={perm} onAllow={onAllowNotifications} touch />
            </div>
          ) : null}
        </MobileSection>

        {/* THIS DEVICE — only on a tab that holds a remote session. The row itself renders nothing on the
            operator's own loopback tab, so the heading has to follow the same rule or it would label an
            empty section. Not a MobileSection: the row draws its own top and bottom rules. */}
        {isRemoteSession(supervisor.data) ? (
          <section>
            <h2 className="m-0 px-[18px] pb-1.5 pt-[18px] text-[12.5px] font-semibold leading-[17px] text-muted">This device</h2>
            <SignOutThisDeviceRow />
          </section>
        ) : null}

        {offerUpdate ? <MobileUpdateRow /> : null}

        {version ? (
          <div data-mobile-version className="px-[18px] py-[14px] text-[12.5px] text-faint">Frizz {version}</div>
        ) : null}
      </div>
    </ModalSurface>
  )
}

/**
 * The phone's update verb: the desktop status row's button as a Settings row (same hook, same request,
 * same blocking overlay). The label says what a tap does, the right column names the step it installs
 * (`0.13.8 → 0.14.0`, the desktop popover's line), and a dot rides the label whenever a newer version
 * has been OBSERVED, a patch included. The board gear wears the same dot by the same rule
 * (`updateNews`), so it says there is news and this dot says which row it is.
 * frizz-dev names commits, so its row is dotted while the checkout has moved past the running build.
 *
 * Up to date, it stays as a muted, inert "Frizz is up to date", the desktop's grey state; the version
 * itself is the footer under it. A rejected request leaves its failure card inline under the row,
 * dismissible, rather than anchored to a button the phone does not have.
 *
 * When the launcher installed a version and went back from it because it kept stopping, the inert
 * row reads "Update undone" with the step it undid (`0.14.0 → 0.13.8`), where the desktop popover has
 * a sentence. "Up to date" would be false there: the launcher has stopped offering that version.
 */
export function MobileUpdateRow() {
  const control = useUpdateRestart()
  // Before the early return: a hook runs on every render or on none.
  const total = useTickingElapsed(control.preparing)
  if (!control.visible) return null
  // The launcher installed this version and went back from it: the row says so, with the step it undid.
  const undone = control.current ? control.rejected : undefined
  // Downloading ahead of the restart: the row is the launcher's title, with the live step's reading.
  const preparing = control.preparing
  const label = preparing
    ? preparing.title
    : control.busy
      ? control.update ? "Updating…" : "Restarting…"
      : undone ? UPDATE_UNDONE : control.current ? "Frizz is up to date" : control.update ? "Update Frizz" : "Restart Frizz"
  // One line has no room to say WHICH step a count belongs to, so a build's row counts the whole build:
  // the running step's own count fell back to 0s each time one step handed over to the next.
  // A download's share stays its own.
  const live = preparing?.steps.find((step) => step.state === "live" || step.state === "stalled")
  const reading = live?.elapsedMs !== undefined ? total : live?.note
  const newer = updateNews(control) !== "none" && !preparing ? control.updateVersion : undefined
  return (
    <div data-mobile-update>
      <MobileSection label="Version">
        <button
          type="button"
          data-mobile-update-row
          disabled={control.busy || control.current || preparing !== undefined}
          aria-busy={control.busy || preparing !== undefined || undefined}
          // As on the desktop button (RestartActionButton): the download ahead of the restart, told apart from the click in flight.
          data-preparing={preparing ? "" : undefined}
          onClick={() => void control.run()}
          // Muted, not faded, when inert: opacity would fade the row's rule with its words.
          className={`${MOBILE_ROW} w-full text-left active:bg-hover disabled:text-muted`}
        >
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
            <span className="truncate">{label}</span>
            {newer && !control.busy ? (
              <span data-mobile-update-row-notification aria-hidden className={UPDATE_DOT} />
            ) : null}
          </span>
          {preparing ? (
            reading ? <span data-mobile-update-reading className="shrink-0 text-[14px] tabular-nums text-muted">{reading}</span> : null
          ) : newer && control.version ? (
            <span data-mobile-update-step className="shrink-0 text-[14px] tabular-nums text-muted">
              {control.version} → {newer}
            </span>
          ) : undone && control.version ? (
            <span data-mobile-update-undone className="shrink-0 text-[14px] tabular-nums text-muted">
              {undone} → {control.version}
            </span>
          ) : null}
        </button>
      </MobileSection>
      {control.shownError ? (
        <RestartFailureNotice mobile update={control.update} message={control.shownError} outcome={control.outcome} onDismiss={control.dismiss} />
      ) : null}
    </div>
  )
}

// The row's dot: the board gear's 5px dot (MobileBoard.tsx GEAR_DOT), so the two read as one mark.
// It sits on the label's CAP BAND, not its line box: an empty flex item's baseline is its bottom edge,
// so `self-baseline` puts that edge on the text baseline, and the translate lifts the dot by half the
// resolved cap height less its own radius — centred on the capitals in any font, at any size. The
// 6px box gap draws ~6.8px of ink after the label's last letter (sans, 15.5px, 2026-10-08).
const UPDATE_DOT = "size-[5px] shrink-0 self-baseline translate-y-[calc(2.5px_-_0.5cap)] rounded-full bg-accent"

function AppearanceControl() {
  const theme = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot)
  return (
    <Select
      variant="bordered"
      value={theme.preference}
      onValueChange={(value) => setThemePreference(value as ThemePreference)}
      options={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]}
      indicatorPosition="right"
      ariaLabel="Appearance"
    />
  )
}

// The most a thread's column grows to (lib/fullLayout.ts THREAD_WIDTH_PX): client-only, and live — the pane
// and full screen read the proxy, so every open thread takes the new width the instant it changes.
function ThreadWidthControl() {
  const { threadWidth } = useSnapshot(prefs)
  return (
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
  )
}

// The ONE boolean control shape for the whole form: a segmented Off|On pair, Off always on the LEFT
// (switch convention — right = on). Active segments use the primary button treatment.
function OnOffToggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const opts: { v: boolean; label: string }[] = [
    { v: false, label: "Off" },
    { v: true, label: "On" },
  ]
  return (
    <div className="inline-flex w-fit rounded-md border border-border bg-bg p-0.5">
      {opts.map((o) => (
        <button
          key={o.label}
          onClick={() => onChange(o.v)}
          aria-pressed={value === o.v}
          className={`rounded px-3 py-1 text-[12px] transition-colors ${
            value === o.v ? "bg-fg text-bg" : "text-muted hover:text-fg"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

// The prompt box's microphone: client-only (localStorage prefs proxy), applies live — every composer on
// the page drops or regains its button the instant it flips (lib/dictation.ts reads it as `enabled`).
function DictationToggle() {
  const { dictation } = useSnapshot(prefs)
  return <OnOffToggle value={dictation} onChange={(on) => (prefs.dictation = on)} />
}

// Long lines of code: client-only (localStorage prefs proxy), applies live — lib/codeWrap.ts mirrors it
// onto <html>, and the stylesheet re-flows every code block and Edit diff already on the page.
function WrapCodeToggle() {
  const { wrapCode } = useSnapshot(prefs)
  return <OnOffToggle value={wrapCode} onChange={(on) => (prefs.wrapCode = on)} />
}

// Quiet, small permission-state line under the notifications toggle. Everything is muted (the old
// loud-red denied line read as an error); the denied state additionally offers a recovery assist,
// since a page can't re-prompt once denied.
//
// NOT YET ASKED is the one state the page can do something about, so it carries the button that asks:
// the line and its action on one row, the action at the right, as the GitHub account's row has them.
// `touch` is the phone's page, where the 30px button takes a 44px press.
export function PermHint({ perm, onAllow, touch }: { perm: NotifPerm; onAllow: () => void; touch?: boolean }) {
  if (perm === "denied") return <NotifDeniedHelp />
  const text: Record<Exclude<NotifPerm, "denied" | "default">, string> = {
    granted: "Browser permission granted — notifications fire when the window is hidden.",
    unsupported: "This browser does not support desktop notifications.",
  }
  if (perm !== "default") return <span className="text-[11px] text-muted-70">{text[perm]}</span>
  return (
    <div className="flex items-center justify-between gap-3">
      {/* Shorter than the line this state had alone ("… won't fire until you allow them."): the button
          beside it now says how, and at 11px this one stays on a single line in the 512px drawer. */}
      <span className="text-[11px] text-muted-70">Not yet allowed in this browser, so none are shown.</span>
      <button
        type="button"
        data-allow-notifications
        onClick={onAllow}
        className={`button-outline shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-[12px] text-fg outline-none transition-colors hover:bg-panel-2 ${
          touch ? "relative after:absolute after:inset-x-0 after:-inset-y-[7px] after:content-['']" : ""
        }`}
      >
        Allow notifications
      </button>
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
          className="shrink-0 rounded border border-border p-1 text-muted hover:bg-panel-2 hover:text-fg transition-colors"
        >
          {copied ? <Check size={11} className="text-live" /> : <Copy size={11} />}
        </button>
      </span>
    </span>
  )
}

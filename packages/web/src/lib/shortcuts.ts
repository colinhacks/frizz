// EVERY KEYBOARD SHORTCUT FRIZZ ANSWERS, in one list: what the "?" sheet shows (components/ShortcutSheet.tsx),
// what a tooltip's key hint says (components/Tooltip.tsx `shortcut`), and, where the handler is a plain
// chord, what the handler matches (App.tsx, ThreadPane.tsx). Until 2026-11-30 no shortcut was shown
// anywhere, and the chords were spelled once per handler; a sheet typed out beside them would have been a
// third copy free to drift. The prompt box's keys stay in lib/composerKeyboard.ts, which has IME and
// empty-box cases no chord can say, and shortcuts.test.ts holds the entries here to what that file does.
//
// THE GOVERNING RULE: IN A BROWSER TAB, FRIZZ NEVER TAKES A CHORD THAT DRIVES THE BROWSER ITSELF — its tabs
// and windows (⌘1–⌘9, ⌘N, ⌘T, ⌘W) and its settings (⌘,). ⌘1–⌘9 (Ctrl+1–9 off a Mac) switch tabs in every
// major browser, and ⌘, opens the browser's own settings on macOS, so in a tab those are the browser's and
// the ⌘K palette is the keyboard's way to a project and to Settings. In an installed app window there are no
// tabs and nothing of the browser's to take, so there they are Frizz's (lib/displayMode.ts says which
// windows count). App.tsx's KEYBOARD MODEL comment states the same rule beside the handler, with ⌘N, the
// first chord it kept Frizz away from.
//
// IT IS NARROWER THAN "ANY CHORD A BROWSER BINDS", on purpose. ⌘K and ⌘I predate it and stay Frizz's in a
// tab, as most web apps take ⌘K: Firefox binds ⌘K/Ctrl+K to web search and ⌘I/Ctrl+I to Page Info, and Chrome
// and Edge off a Mac bind Ctrl+K to address-bar search, all with other doors in the browser and all handed
// to a page that calls preventDefault (Chromium keeps only tab/window open, close and cycle; Firefox only the
// keys it marks reserved, the same set). Checked against each vendor's shortcut list and source 2026-11-30.
// No browser binds ⌘\ in a page, but 1Password's desktop app takes ⌘\ (Ctrl+\) system-wide for Autofill,
// so with it running the fold chord never reaches the page.
//
// ⌘ AND CTRL ARE ONE MODIFIER, as everywhere else in the app (lib/composerKeyboard.ts): a handler accepts
// either, and the label says the one this machine's keyboard calls it.

export type ShortcutGroup = "General" | "Navigation" | "Queue" | "Thread" | "Composer"

/** When a shortcut works: always, only in an installed app window, or only while the project rail shows. */
export type Availability = "always" | "app-window" | "rail"

/**
 * One way to press it: the modifiers, then the key. `mod` is ⌘ on a Mac and Ctrl elsewhere. The key is a
 * `KeyboardEvent.key` value ("k", "Enter", "ArrowDown", "\\", ","), or `1-9` for the digit row.
 */
export type Chord = readonly string[]

export type Shortcut = {
  readonly id: string
  readonly group: ShortcutGroup
  /** What it does, in the sheet. Sentence case. */
  readonly label: string
  /** Every chord that does it. The first is the one a tooltip names. */
  readonly chords: readonly Chord[]
  readonly availability: Availability
}

export const SHORTCUTS = [
  // GENERAL
  { id: "palette", group: "General", label: "Command palette", chords: [["mod", "k"]], availability: "always" },
  { id: "shortcuts", group: "General", label: "Keyboard shortcuts", chords: [["?"]], availability: "always" },
  { id: "settings", group: "General", label: "Settings", chords: [["mod", ","]], availability: "app-window" },
  { id: "close", group: "General", label: "Close", chords: [["Escape"]], availability: "always" },
  // NAVIGATION
  { id: "project", group: "Navigation", label: "Go to a project", chords: [["mod", "1-9"]], availability: "app-window" },
  // The board's three columns, projects · threads · thread (lib/arrowNav.ts, which the pane's handler asks).
  { id: "arrowMove", group: "Navigation", label: "Move up and down", chords: [["ArrowUp"], ["ArrowDown"]], availability: "always" },
  { id: "arrowOpen", group: "Navigation", label: "Open, then into the prompt box", chords: [["ArrowRight"]], availability: "always" },
  { id: "arrowBack", group: "Navigation", label: "Back to the sidebar, then the projects", chords: [["ArrowLeft"]], availability: "always" },
  // A focused rail square moves on it (ProjectRail.tsx), and so does a focused pinned row (Sidebar.tsx).
  { id: "moveProject", group: "Navigation", label: "Move the focused project", chords: [["alt", "ArrowUp"], ["alt", "ArrowDown"]], availability: "rail" },
  // QUEUE — the one-thread pane's (ThreadPane.tsx): they step it through the queue.
  { id: "queueNext", group: "Queue", label: "Next thread in the queue", chords: [["j"], ["alt", "ArrowDown"]], availability: "always" },
  { id: "queuePrevious", group: "Queue", label: "Previous thread in the queue", chords: [["k"], ["alt", "ArrowUp"]], availability: "always" },
  { id: "openFirst", group: "Queue", label: "Open the first thread in the queue", chords: [["Enter"]], availability: "always" },
  // THREAD
  { id: "fullScreen", group: "Thread", label: "Toggle fullscreen", chords: [["mod", "\\"]], availability: "always" },
  { id: "details", group: "Thread", label: "Thread details", chords: [["mod", "i"]], availability: "always" },
  // TranscriptComments.tsx and FileViewerPanel.tsx answer it, each over a selection of its own.
  { id: "comment", group: "Thread", label: "Comment on the selected text", chords: [["mod", "i"]], availability: "always" },
  // COMPOSER — lib/composerKeyboard.ts answers these; the entries are its documentation.
  { id: "send", group: "Composer", label: "Send", chords: [["Enter"]], availability: "always" },
  { id: "newline", group: "Composer", label: "New line", chords: [["shift", "Enter"]], availability: "always" },
  { id: "sendNow", group: "Composer", label: "Send now", chords: [["mod", "Enter"]], availability: "always" },
  { id: "sendAndNext", group: "Composer", label: "Send and go to the next thread", chords: [["shift", "mod", "Enter"]], availability: "always" },
  // Composer.tsx's own Escape, which lands on the thread's row (lib/arrowNav.ts leavePromptBox).
  { id: "leaveBox", group: "Composer", label: "Back to the sidebar", chords: [["Escape"]], availability: "always" },
] as const satisfies readonly Shortcut[]

export type ShortcutId = (typeof SHORTCUTS)[number]["id"]

/** The order the sheet draws the groups in: what you reach for first, then where you type. */
export const GROUP_ORDER: readonly ShortcutGroup[] = ["General", "Navigation", "Queue", "Thread", "Composer"]

/** What a shortcut's availability is asked against. */
export type ShortcutContext = {
  /** A Mac's keyboard: ⌘ and the ⌥⇧ glyphs rather than Ctrl, Alt and Shift spelled out. */
  readonly mac: boolean
  /** An installed app window, where the browser's own chords are free (lib/displayMode.ts). */
  readonly appWindow: boolean
  /** The project rail is on screen (lib/projectRail.ts useProjectRailShowing). */
  readonly rail?: boolean
}

export function shortcut(id: ShortcutId): Shortcut {
  return SHORTCUTS.find((entry) => entry.id === id)!
}

export function isAvailable(entry: Shortcut, context: Pick<ShortcutContext, "appWindow" | "rail">): boolean {
  if (entry.availability === "app-window") return context.appWindow
  if (entry.availability === "rail") return context.rail === true
  return true
}

/** The sheet's contents for this window: the groups in order, each with only what works here. */
export function shortcutsByGroup(context: ShortcutContext): { group: ShortcutGroup; shortcuts: Shortcut[] }[] {
  return GROUP_ORDER.map((group) => ({
    group,
    shortcuts: SHORTCUTS.filter((entry) => entry.group === group && isAvailable(entry, context)),
  })).filter((section) => section.shortcuts.length > 0)
}

/** Is this a Mac's keyboard? `userAgentData` where the browser has it, the older `platform` where not. */
export function isMacPlatform(nav: { platform?: string; userAgentData?: { platform?: string } } | undefined = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { userAgentData?: { platform?: string } })): boolean {
  const platform = nav?.userAgentData?.platform || nav?.platform || ""
  return /mac|iphone|ipad|ipod/i.test(platform)
}

const MAC_MODIFIERS: Record<string, string> = { ctrl: "⌃", alt: "⌥", shift: "⇧", mod: "⌘" }
const OTHER_MODIFIERS: Record<string, string> = { ctrl: "Ctrl", alt: "Alt", shift: "Shift", mod: "Ctrl" }
// Apple's order for the glyphs (⌃⌥⇧⌘), and the same order spelled out elsewhere (Ctrl+Alt+Shift).
const MODIFIER_ORDER = ["ctrl", "mod", "alt", "shift"]
const MAC_MODIFIER_ORDER = ["ctrl", "alt", "shift", "mod"]

function keyName(key: string, mac: boolean, alone: boolean): string {
  switch (key) {
    case "Enter": return mac ? "⏎" : "Enter"
    case "Escape": return "Esc"
    case "ArrowUp": return "↑"
    case "ArrowDown": return "↓"
    case "ArrowLeft": return "←"
    case "ArrowRight": return "→"
    case "1-9": return "1–9"
    default:
      // A letter alone is lower case, so `j` does not read as Shift-J; in a chord it is the key cap's capital.
      return key.length === 1 && /[a-z]/.test(key) && !alone ? key.toUpperCase() : key
  }
}

/** The keys of one chord, one string per key cap: `["⌘", "K"]`, `["Ctrl", "K"]`. For the sheet's caps. */
export function chordKeys(chord: Chord, mac: boolean): string[] {
  const modifiers = chord.filter((part) => part in MAC_MODIFIERS)
  const key = chord.find((part) => !(part in MAC_MODIFIERS))!
  const order = mac ? MAC_MODIFIER_ORDER : MODIFIER_ORDER
  const names = mac ? MAC_MODIFIERS : OTHER_MODIFIERS
  return [...order.filter((m) => modifiers.includes(m)).map((m) => names[m]!), keyName(key, mac, modifiers.length === 0)]
}

/** One chord as one string: `⇧⌘⏎` on a Mac, run together as macOS menus write it; `Ctrl+Shift+Enter` elsewhere. */
export function formatChord(chord: Chord, mac: boolean): string {
  return chordKeys(chord, mac).join(mac ? "" : "+")
}

/** A tooltip's hint: the shortcut's first chord, or null where it does not work. */
export function shortcutHint(id: ShortcutId, context: ShortcutContext): string | null {
  const entry = shortcut(id)
  return isAvailable(entry, context) ? formatChord(entry.chords[0]!, context.mac) : null
}

/** The Nth project's hint on the rail: `⌘2`, for the second square. Null past nine, or in a tab. */
export function projectHint(index: number, context: ShortcutContext): string | null {
  if (index < 0 || index > 8 || !isAvailable(shortcut("project"), context)) return null
  return formatChord(["mod", String(index + 1)], context.mac)
}

type KeyEventLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">

/**
 * Does this keystroke press the chord? ⌘ or Ctrl for `mod`, and no modifier the chord does not name, so
 * ⇧⌘⏎ is not also ⌘⏎. `?` is Shift-/ on most layouts, so its Shift is the key's own and not asked about.
 */
export function matchesChord(event: KeyEventLike, chord: Chord): boolean {
  const key = chord.find((part) => !(part in MAC_MODIFIERS))!
  if (chord.includes("mod") !== (event.metaKey || event.ctrlKey)) return false
  if (chord.includes("alt") !== event.altKey) return false
  if (key !== "?" && chord.includes("shift") !== event.shiftKey) return false
  if (key === "1-9") return /^[1-9]$/.test(event.key)
  return event.key.length === 1 ? event.key.toLowerCase() === key.toLowerCase() : event.key === key
}

/** Does this keystroke press any of the shortcut's chords? Availability is the caller's to ask. */
export function matchesShortcut(event: KeyEventLike, id: ShortcutId): boolean {
  return shortcut(id).chords.some((chord) => matchesChord(event, chord))
}

/** ⌘1–⌘9: which project, 0 to 8, this keystroke asks for; null for anything else. */
export function projectIndexOf(event: KeyEventLike): number | null {
  return matchesShortcut(event, "project") ? Number(event.key) - 1 : null
}

/**
 * Does this keystroke press any shortcut that works in this window? The restart overlay swallows each one
 * (components/RestartOverlay.tsx), so no chord opens, steps or navigates anything behind its scrim, and a
 * chord added to this list is swallowed there with no second list to update. Escape is left out: it
 * unwinds from listeners of its own, which PageFrame holds back while the overlay blocks.
 */
export function pressesShortcut(event: KeyEventLike, context: Pick<ShortcutContext, "appWindow">): boolean {
  // The rail's own chord counts whether or not the rail shows: swallowing it costs nothing while blocked.
  return SHORTCUTS.some((entry) => isAvailable(entry, { ...context, rail: true }) && entry.chords.some((chord: Chord) => !chord.includes("Escape") && matchesChord(event, chord)))
}

/**
 * Where a key is not Frizz's to take: a field it types into, and a menu, a listbox or a dialog with keys of
 * its own. App's "?" and the pane's j, k and Enter (ThreadPane.tsx) both stand down inside one.
 */
export const OWN_KEYS_SELECTOR =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='menu'], [role='menubar'], [role='listbox'], [role='dialog'], [role='alertdialog']"

/** Is this event's target inside an element that keeps its keys (OWN_KEYS_SELECTOR)? */
export function targetOwnsKeys(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest(OWN_KEYS_SELECTOR) !== null
}

/** What App's window-level handler does with a keystroke (App.tsx), decided here so a test can ask it. */
export type GlobalChord =
  | { kind: "palette" }
  | { kind: "details" }
  | { kind: "settings" }
  | { kind: "project"; index: number }
  | { kind: "shortcuts" }

/**
 * Which app-wide chord a keystroke is, in this window, or null for one Frizz leaves alone.
 *
 * `appWindow` is the governing rule's switch: without it ⌘, and ⌘1–⌘9 are not Frizz's and come back null,
 * so the browser gets them. `ownKeys` is a keystroke from a text field, a menu or a dialog, where a "?" is
 * that element's. A key another handler already took (`defaultPrevented`) is left to it, except ⌘K and ⌘I,
 * which have answered regardless since before this list.
 */
export function globalChord(
  event: KeyEventLike & Pick<KeyboardEvent, "defaultPrevented" | "repeat">,
  { appWindow, ownKeys }: { appWindow: boolean; ownKeys: boolean },
): GlobalChord | null {
  if (matchesShortcut(event, "palette")) return { kind: "palette" }
  if (matchesShortcut(event, "details")) return { kind: "details" }
  if (event.defaultPrevented) return null
  if (appWindow && matchesShortcut(event, "settings")) return { kind: "settings" }
  const index = appWindow ? projectIndexOf(event) : null
  if (index !== null) return { kind: "project", index }
  if (matchesShortcut(event, "shortcuts") && !event.repeat && !ownKeys) return { kind: "shortcuts" }
  return null
}

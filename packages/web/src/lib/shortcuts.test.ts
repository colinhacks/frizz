import assert from "node:assert/strict"
import test from "node:test"
import { shouldInterruptSubmitComposerEnter, shouldSubmitComposerEnter } from "./composerKeyboard.ts"
import { projectChordTarget, railOrder } from "./projectRail.ts"
import {
  chordKeys, formatChord, globalChord, isMacPlatform, matchesChord, matchesShortcut, OWN_KEYS_SELECTOR, pressesShortcut,
  projectHint, projectIndexOf, shortcut, shortcutHint, shortcutsByGroup, SHORTCUTS, targetOwnsKeys, type Chord,
} from "./shortcuts.ts"

// lib/shortcuts.ts is the one list the "?" sheet, the tooltips and App's and the pane's handlers read. These
// pin its spelling, the rule that a tab keeps the browser's chords, and that the entries it only documents
// (the prompt box's) say what lib/composerKeyboard.ts actually does.

const TAB_MAC = { mac: true, appWindow: false }
const APP_MAC = { mac: true, appWindow: true }
const TAB_PC = { mac: false, appWindow: false }
const APP_PC = { mac: false, appWindow: true }

/** A keystroke, as the browser would hand it over. */
function press(key: string, mods: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) {
  return { key, metaKey: !!mods.meta, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift, defaultPrevented: false, repeat: false }
}

test("a chord reads as macOS menus write it on a Mac, and spelled out with + elsewhere", () => {
  assert.equal(formatChord(["mod", "k"], true), "⌘K")
  assert.equal(formatChord(["mod", "k"], false), "Ctrl+K")
  assert.equal(formatChord(["shift", "mod", "Enter"], true), "⇧⌘⏎", "Apple's modifier order, ⇧ before ⌘")
  assert.equal(formatChord(["shift", "mod", "Enter"], false), "Ctrl+Shift+Enter")
  assert.equal(formatChord(["alt", "ArrowDown"], true), "⌥↓")
  assert.equal(formatChord(["alt", "ArrowDown"], false), "Alt+↓")
  assert.equal(formatChord(["mod", "\\"], true), "⌘\\")
  assert.equal(formatChord(["mod", ","], false), "Ctrl+,")
  assert.equal(formatChord(["mod", "1-9"], true), "⌘1–9")
  // A letter alone stays lower case, so `j` is not read as Shift-J.
  assert.equal(formatChord(["j"], true), "j")
  assert.equal(formatChord(["Escape"], false), "Esc")
  assert.deepEqual(chordKeys(["shift", "mod", "Enter"], true), ["⇧", "⌘", "⏎"])
})

test("the platform is a Mac by userAgentData first, by the older platform string second", () => {
  assert.equal(isMacPlatform({ userAgentData: { platform: "macOS" } }), true)
  assert.equal(isMacPlatform({ platform: "MacIntel" }), true)
  assert.equal(isMacPlatform({ platform: "Win32" }), false)
  assert.equal(isMacPlatform({ userAgentData: { platform: "Linux" }, platform: "MacIntel" }), false, "the newer answer wins")
  assert.equal(isMacPlatform({}), false, "no platform to read is not a Mac")
})

test("in a tab Frizz takes neither ⌘1–9 nor ⌘,: the browser's; in an app window both are Frizz's", () => {
  for (const mods of [{ meta: true }, { ctrl: true }]) {
    for (const context of [TAB_MAC, TAB_PC]) {
      assert.equal(globalChord(press("1", mods), { appWindow: context.appWindow, ownKeys: false }), null, "⌘1 switches the browser's tab")
      assert.equal(globalChord(press("9", mods), { appWindow: context.appWindow, ownKeys: false }), null)
      assert.equal(globalChord(press(",", mods), { appWindow: context.appWindow, ownKeys: false }), null, "⌘, opens the browser's settings")
    }
    assert.deepEqual(globalChord(press("1", mods), { appWindow: true, ownKeys: false }), { kind: "project", index: 0 })
    assert.deepEqual(globalChord(press("9", mods), { appWindow: true, ownKeys: false }), { kind: "project", index: 8 })
    assert.deepEqual(globalChord(press(",", mods), { appWindow: true, ownKeys: false }), { kind: "settings" })
  }
  // ⌘0 is the browser's zoom reset everywhere, and never a project.
  assert.equal(globalChord(press("0", { meta: true }), { appWindow: true, ownKeys: false }), null)
  // A modifier the chord does not name makes it another chord: ⇧⌘1, ⌥⌘, are not these.
  assert.equal(globalChord(press("1", { meta: true, shift: true }), { appWindow: true, ownKeys: false }), null)
  assert.equal(globalChord(press(",", { meta: true, alt: true }), { appWindow: true, ownKeys: false }), null)
})

test("the palette and ⌘I answer in a tab and an app window alike", () => {
  for (const appWindow of [false, true]) {
    assert.deepEqual(globalChord(press("k", { meta: true }), { appWindow, ownKeys: false }), { kind: "palette" })
    assert.deepEqual(globalChord(press("K", { ctrl: true }), { appWindow, ownKeys: false }), { kind: "palette" })
    assert.deepEqual(globalChord(press("i", { meta: true }), { appWindow, ownKeys: true }), { kind: "details" })
  }
  // ⌘K from a text field still opens the palette: it always has.
  assert.deepEqual(globalChord(press("k", { meta: true }), { appWindow: false, ownKeys: true }), { kind: "palette" })
})

test("? opens the sheet outside a text field, a menu or a dialog, and not on a held key", () => {
  assert.deepEqual(globalChord(press("?", { shift: true }), { appWindow: false, ownKeys: false }), { kind: "shortcuts" })
  assert.equal(globalChord(press("?", { shift: true }), { appWindow: false, ownKeys: true }), null, "a ? typed into a field is a character")
  assert.equal(globalChord({ ...press("?", { shift: true }), repeat: true }, { appWindow: false, ownKeys: false }), null)
  assert.equal(globalChord({ ...press("?", { shift: true }), defaultPrevented: true }, { appWindow: false, ownKeys: false }), null, "a key something else took is its")
  assert.equal(globalChord(press("/"), { appWindow: false, ownKeys: false }), null)
  assert.equal(globalChord(press("?", { meta: true, shift: true }), { appWindow: false, ownKeys: false }), null)
})

test("a tooltip names a chord only where it works", () => {
  assert.equal(shortcutHint("settings", TAB_MAC), null)
  assert.equal(shortcutHint("settings", APP_MAC), "⌘,")
  assert.equal(shortcutHint("settings", APP_PC), "Ctrl+,")
  assert.equal(shortcutHint("fullScreen", TAB_MAC), "⌘\\")
  assert.equal(shortcutHint("fullScreen", TAB_PC), "Ctrl+\\")
  assert.equal(shortcutHint("shortcuts", TAB_PC), "?")
  // The rail's squares: ⌘1 for the first, ⌘9 for the ninth, nothing for the tenth or in a tab.
  assert.equal(projectHint(0, APP_MAC), "⌘1")
  assert.equal(projectHint(1, APP_PC), "Ctrl+2")
  assert.equal(projectHint(8, APP_MAC), "⌘9")
  assert.equal(projectHint(9, APP_MAC), null)
  assert.equal(projectHint(0, TAB_MAC), null)
})

test("the sheet lists only what works in this window, in the groups' order", () => {
  const ids = (context: Parameters<typeof shortcutsByGroup>[0]) => shortcutsByGroup(context).flatMap((group) => group.shortcuts.map((entry) => entry.id))
  assert.deepEqual(shortcutsByGroup(TAB_MAC).map((group) => group.group), ["General", "Navigation", "Queue", "Thread", "Composer"])
  assert.ok(ids(TAB_MAC).includes("arrowMove"), "the arrows walk the board in a tab too")
  assert.ok(!ids(TAB_MAC).includes("settings") && !ids(TAB_MAC).includes("project"))
  assert.ok(ids(APP_MAC).includes("settings") && ids(APP_MAC).includes("project"))
  assert.ok(!ids(APP_MAC).includes("moveProject"), "moving a rail square needs the rail")
  assert.ok(ids({ ...TAB_MAC, rail: true }).includes("moveProject"))
  // Every entry is reachable in some window, and every id is unique.
  const everywhere = ids({ ...APP_MAC, rail: true })
  assert.equal(everywhere.length, SHORTCUTS.length)
  assert.equal(new Set(everywhere).size, everywhere.length)
})

test("a focused rail square or pinned row moves on ⌥↑/⌥↓, and nothing with another modifier does", () => {
  assert.ok(matchesShortcut(press("ArrowUp", { alt: true }), "moveProject"))
  assert.ok(matchesShortcut(press("ArrowDown", { alt: true }), "moveProject"))
  assert.ok(!matchesShortcut(press("ArrowUp", { alt: true, shift: true }), "moveProject"), "⌥⇧↑ selects to the paragraph's start in a field")
  assert.ok(!matchesShortcut(press("ArrowUp"), "moveProject"), "a bare arrow scrolls")
})

test("the comment chord is ⌘I or Ctrl+I alone, as the transcript and the file viewer answer it", () => {
  assert.ok(matchesShortcut(press("i", { meta: true }), "comment"))
  assert.ok(matchesShortcut(press("I", { ctrl: true }), "comment"))
  assert.ok(!matchesShortcut(press("I", { ctrl: true, shift: true }), "comment"), "Ctrl+Shift+I is the browser's developer tools")
  assert.ok(!matchesShortcut(press("i", { meta: true, alt: true }), "comment"))
})

test("every shortcut but Escape is pressed by its own chords, and the browser's chords only in an app window", () => {
  for (const entry of SHORTCUTS) {
    for (const chord of entry.chords as readonly (readonly string[])[]) {
      const key = chord.find((part) => !["mod", "shift", "alt"].includes(part))!
      const event = press(key === "1-9" ? "4" : key, { meta: chord.includes("mod"), alt: chord.includes("alt"), shift: chord.includes("shift") || key === "?" })
      const expected = !chord.includes("Escape")
      assert.equal(pressesShortcut(event, { appWindow: true }), expected, `${entry.id} in an app window`)
      assert.equal(pressesShortcut(event, { appWindow: false }), expected && entry.availability !== "app-window", `${entry.id} in a tab`)
    }
  }
  assert.equal(pressesShortcut(press("n", { meta: true }), { appWindow: true }), false, "⌘N is the browser's new window")
  assert.equal(pressesShortcut(press("0", { meta: true }), { appWindow: true }), false, "⌘0 is the browser's zoom reset")
})

test("a field, a menu, a listbox and a dialog keep their own keys", () => {
  assert.match(OWN_KEYS_SELECTOR, /input/)
  for (const role of ["menu", "menubar", "listbox", "dialog", "alertdialog"]) assert.match(OWN_KEYS_SELECTOR, new RegExp(`\\[role='${role}'\\]`))
  assert.equal(targetOwnsKeys(null), false)
})

test("the handlers' chords: ⌘\\, j/k and ⌥↑/↓, Enter — and nothing with an extra modifier", () => {
  assert.ok(matchesShortcut(press("\\", { meta: true }), "fullScreen"))
  assert.ok(matchesShortcut(press("\\", { ctrl: true }), "fullScreen"))
  assert.ok(matchesShortcut(press("j"), "queueNext"))
  assert.ok(matchesShortcut(press("ArrowDown", { alt: true }), "queueNext"))
  assert.ok(matchesShortcut(press("k"), "queuePrevious"))
  assert.ok(matchesShortcut(press("ArrowUp", { alt: true }), "queuePrevious"))
  assert.ok(!matchesShortcut(press("J", { shift: true }), "queueNext"))
  assert.ok(!matchesShortcut(press("k", { meta: true }), "queuePrevious"), "⌘K is the palette, not a step")
  assert.ok(matchesShortcut(press("Enter"), "openFirst"))
  assert.ok(!matchesShortcut(press("Enter", { meta: true }), "openFirst"))
  assert.equal(projectIndexOf(press("3", { meta: true })), 2)
  assert.equal(projectIndexOf(press("3")), null)
})

test("the prompt box's entries say what lib/composerKeyboard.ts does with them", () => {
  // The composer's handler is its own (IME, an empty box), so these entries only document it: hold them to it.
  // The sheet is a keyboard's, so it is read as one: on a touch screen Return is a newline (#94).
  const asEvent = (chord: Chord) => {
    const key = chord.find((part) => !["mod", "shift", "alt"].includes(part))!
    return { key, metaKey: chord.includes("mod"), ctrlKey: false, altKey: chord.includes("alt"), shiftKey: chord.includes("shift"), isComposing: false, multiline: true }
  }
  const send = asEvent(shortcut("send").chords[0]!)
  const newline = asEvent(shortcut("newline").chords[0]!)
  const sendNow = asEvent(shortcut("sendNow").chords[0]!)
  assert.equal(shouldSubmitComposerEnter(send, true, false), true, "Enter sends")
  assert.equal(shouldSubmitComposerEnter(newline, true, false), false, "Shift-Enter is a new line, not a send")
  assert.equal(shouldInterruptSubmitComposerEnter(newline, true), false)
  assert.equal(shouldInterruptSubmitComposerEnter(sendNow, true), true, "⌘⏎ is the forced send")
  assert.equal(shouldSubmitComposerEnter(sendNow, true, false), false, "and not also the ordinary one")
})

test("rail order is the built-in projects first, then the registry's order", () => {
  const list = [{ slug: "a" }, { slug: "home", builtin: "home" as const }, { slug: "b" }]
  assert.deepEqual(railOrder(list).map((p) => p.slug), ["home", "a", "b"])
})

test("⌘N on the square already on screen goes nowhere, the launching project's included", () => {
  const list = [{ slug: "alpha" }, { slug: "home", builtin: "home" as const }, { slug: "beta" }]
  assert.equal(projectChordTarget(list, 1, "beta"), "alpha", "⌘2 is the second square, after Home")
  assert.equal(projectChordTarget(list, 2, "alpha"), "beta")
  assert.equal(projectChordTarget(list, 3, "alpha"), null, "past the last square")
  // The launching project's board is served unprefixed: its URL names no slug, and the board does. Given
  // the board's slug, its own square is "here"; given only the URL's undefined, it would navigate to
  // /project/alpha and remount the board.
  assert.equal(projectChordTarget(list, 1, "alpha"), null)
  assert.equal(projectChordTarget(list, 1, undefined), "alpha", "the Console is no project: every square goes")
})

test("matchesChord takes ⌘ and Ctrl as one modifier, as the rest of the app does", () => {
  assert.ok(matchesChord(press("k", { meta: true }), ["mod", "k"]))
  assert.ok(matchesChord(press("k", { ctrl: true }), ["mod", "k"]))
  assert.ok(!matchesChord(press("k"), ["mod", "k"]))
})

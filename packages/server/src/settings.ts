import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { PermissionMode, Settings } from "@frizz/shared"
import { launchPrefixSettingsError } from "./backend/launch-prefix.ts"
import { frizzPaths } from "./frizz-paths.ts"
import { deleteMachineConfig, readMachineConfig, writeMachineConfig } from "./machine-config.ts"
import type { Storage } from "./storage.ts"

const SETTINGS_KEY = "settings"

/**
 * The settings that describe the MACHINE rather than a project.
 *
 * `notifications` tracks an OS permission, `localFileOpener` names which editor is installed and
 * `projectRail` is which chrome the person wants; none was ever a property of a repository. The
 * record was created for `font` (2026-08-25), which was inconsistent before one server served every
 * project — stored per project, mirrored per ORIGIN for a pre-paint guard — and that key is gone
 * since 2026-09-19: the interface is sans everywhere and offers no choice.
 *
 * They live as the `settings` record of the machine config store (machine-config.ts). Before that
 * store existed (2026-08-25) they were a file of their own, `<data>/settings.json`; it is read as a
 * fallback and never written again, so an existing install keeps its values until the next save
 * promotes them. Below that, resolution falls back through the project blob (see getSettings) — the
 * same shape, one level down, and the reason neither step needed a migration.
 *
 * `home` is REQUIRED and deliberately not defaulted to homedir(). These were pure storage functions
 * before this file learned about a machine-level record; defaulting it silently turned every existing
 * caller — the test suite included — into one that reads and WRITES the real ~/.frizz. That is not
 * hypothetical: the first run of this change wrote `notifications: false` into the maintainer's own
 * settings, which would have quietly turned their desktop notifications off.
 */
const MACHINE_KEYS = ["notifications", "localFileOpener", "projectRail", "projectRailStyle", "childThreads", "threadLabels", "transcriptSearch", "interactivePages", "signOffFile", "queuePinnedThreads"] as const
type MachineSettings = Pick<Settings, (typeof MACHINE_KEYS)[number]>
const MachineSettingsRecord = Settings.partial()

/** The pre-store file. Read-only since 2026-08-25; `resetSettings` is the only thing that removes it. */
export function legacyMachineSettingsPath(home: string): string {
  return join(frizzPaths({ home }).data, "settings.json")
}

function pickMachine(settings: Settings): MachineSettings {
  return Object.fromEntries(MACHINE_KEYS.map((key) => [key, settings[key]])) as MachineSettings
}

/** Whatever of the machine settings is readable: the store's record, else the legacy file. A miss is a fallback, never an error. */
export function readMachineSettings(home: string): Partial<MachineSettings> {
  const stored = readMachineConfig(home, SETTINGS_KEY, MachineSettingsRecord)
  if (stored) return pickPresent(stored)
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(legacyMachineSettingsPath(home), "utf8"))
  } catch {
    return {}
  }
  if (!raw || typeof raw !== "object") return {}
  const parsed = MachineSettingsRecord.safeParse(raw)
  return parsed.success ? pickPresent(parsed.data) : {}
}

function pickPresent(partial: Partial<Settings>): Partial<MachineSettings> {
  const out: Partial<MachineSettings> = {}
  for (const key of MACHINE_KEYS) if (partial[key] !== undefined) Object.assign(out, { [key]: partial[key] })
  return out
}

// A save from any project is the machine's: it changes the queue of every open board, and whether the
// transcript search index is kept (transcript-search.ts). A reset hands listeners an empty record.
const machineListeners = new Set<(home: string, next: Partial<MachineSettings>) => void>()
export function onMachineSettings(home: string, apply: (next: Partial<MachineSettings>) => void): () => void {
  const listener = (where: string, next: Partial<MachineSettings>) => {
    if (where === home) apply(next)
  }
  machineListeners.add(listener)
  return () => { machineListeners.delete(listener) }
}

export function onQueuePinnedThreads(home: string, apply: (enabled: boolean) => void): () => void {
  return onMachineSettings(home, (next) => apply(next.queuePinnedThreads === true))
}

export function writeMachineSettings(next: MachineSettings, home: string): void {
  writeMachineConfig(home, SETTINGS_KEY, next)
  for (const listener of machineListeners) listener(home, next)
}

export const defaultSettings = (): Settings => ({
  // `auto` is Claude Code's classifier mode: each action is reviewed, the ones it judges dangerous are
  // refused, and what it will not decide becomes an approval card. It is a classifier, not a boundary.
  // The default since 2026-11-06 (maintainer); it was
  // `bypassPermissions` (--dangerously-skip-permissions) from 0.7.2 until then, and the selector in the
  // prompt box and the "Permissions" control behind the Claude Code gear in the model picker still offer
  // that, because how someone runs Frizz is theirs to choose. Those are the only two values a headless
  // worker can run in: the dispatch
  // floor (WORKER_DISPATCH_PERMISSION) is this same `auto`, and workerDispatchPermission honors exactly
  // one deviation from it.
  //
  // A PROJECT'S STORED VALUE IS LEFT ALONE. setSettings writes the whole object, so any project that saved
  // any setting while bypass was the default stored `bypassPermissions` without anyone choosing it, and
  // the store cannot tell that from a choice. Rewriting them would override the people who did choose it,
  // so they keep it until the control changes it, and the release notes say so.
  permissionMode: "auto",
  model: undefined,
  effort: undefined,
  notifications: true,
  localFileOpener: "system",
  // Unset = Claude Code's own window, or the person's /autocompact size. See the schema.
  autoCompactWindow: undefined,
  // "auto" = the CLI's own tier (1h on a subscription), the cheaper one for a thread: see
  // claudePromptCacheEnv for the measurement.
  promptCacheTtl: "auto",
  // Unset = codex's own window for the model (272K on GPT-5.6). The schema and codexContextWindowConfig
  // explain the 872K ceiling a larger value is clamped to.
  codexContextWindow: undefined,
  // Shown since 2026-11-30; it was hidden until asked for before then — see the schema. A machine that
  // saved any setting while it was hidden stored `false` without anyone choosing it (setSettings writes
  // every machine key), and keeps it until the toggle changes it, as a stored `permissionMode` does above.
  projectRail: true,
  // Labeled since 2026-12-04; the squares stay a choice — see the schema.
  projectRailStyle: "labeled",
  // An experiment, off until the operator turns it on — see the schema.
  childThreads: false,
  // An experiment too, off until turned on — see the schema.
  threadLabels: false,
  // Opt-in to start with: indexing every transcript costs a few minutes of a core and a few hundred MB on
  // disk the first time — see the schema.
  transcriptSearch: false,
  // Opt-in to start with too — see the schema.
  interactivePages: false,
  // Opt-in — see the schema.
  signOffFile: false,
  queuePinnedThreads: false,
})

// Frizz's own `autoCompactWindow` default until 2026-12-22 (see the schema), taken back out of what a
// project stored. setSettings writes the whole object, so a project that saved any setting while 500K was
// the default holds it without anyone choosing it, and would keep overriding Claude Code's own window for
// good. Unlike a stored `permissionMode` (above), nobody can have meant it: the picker's 500K row was the
// default. Once per project, so a 500K picked after this is a choice and stays.
const RETIRED_COMPACTION_DEFAULT = 500_000
const COMPACTION_DEFAULT_RETIRED_KEY = "compactionDefaultRetired"

export function retireStoredCompactionDefault(storage: Storage): void {
  if (storage.getSetting(COMPACTION_DEFAULT_RETIRED_KEY) === true) return
  const stored = storage.getSetting(SETTINGS_KEY)
  if (stored && typeof stored === "object" && (stored as Partial<Settings>).autoCompactWindow === RETIRED_COMPACTION_DEFAULT) {
    const { autoCompactWindow: _, ...rest } = stored as Partial<Settings>
    storage.setSetting(SETTINGS_KEY, rest)
  }
  storage.setSetting(COMPACTION_DEFAULT_RETIRED_KEY, true)
}

// What a project with no stored `permissionMode` starts in on THIS machine, when that is not the shipped
// default. A record in the machine config store with no control behind it, so it survives a settings reset
// and covers a project added later, which a value written into each project would not. The maintainer's
// machine holds `bypassPermissions` (2026-11-06). A project's own stored value still wins.
const PERMISSION_DEFAULT_KEY = "permissionDefault"

function machineDefaultSettings(home: string): Settings {
  const permissionMode = readMachineConfig(home, PERMISSION_DEFAULT_KEY, PermissionMode)
  return permissionMode ? { ...defaultSettings(), permissionMode } : defaultSettings()
}

// Settings persist as one JSON blob under settings['settings']. Read merges over defaults
// (so a schema addition lands with a sane value on an old DB); a parse/validation miss also
// degrades to defaults rather than throwing.
export function getSettings(storage: Storage, home: string): Settings {
  const raw = storage.getSetting(SETTINGS_KEY)
  const defaults = machineDefaultSettings(home)
  const project = raw === undefined ? defaults : (Settings.safeParse({ ...defaults, ...(raw as object) }).data ?? defaults)
  // machine file → this project's stored blob → shipped default. The middle term is what makes this
  // need no migration: a project that has a value keeps it until the next save promotes it upward.
  return { ...project, ...readMachineSettings(home) }
}

export function setSettings(storage: Storage, next: Settings, home: string): Settings {
  const validated = Settings.parse(next)
  // A launch prefix that does not split into words would fail every worker it is applied to, so the
  // save refuses a NEW one here rather than the next dispatch discovering it (only a changed prefix is
  // judged; see launchPrefixSettingsError for why). The schema itself stays a plain
  // string on purpose (see Settings.launchPrefix): a refinement there would also fail the READ, and a
  // read miss resets every setting to its default.
  const previous = getSettings(storage, home)
  validated.queuePinnedThreads ??= previous.queuePinnedThreads
  // A page from before the key existed sends none, and must not turn any of them off by saving something else.
  validated.transcriptSearch ??= previous.transcriptSearch
  validated.interactivePages ??= previous.interactivePages
  validated.signOffFile ??= previous.signOffFile
  const prefixError = launchPrefixSettingsError(validated, previous)
  if (prefixError) throw new Error(prefixError)
  writeMachineSettings(pickMachine(validated), home)
  // No legacy project value for these keys: a machine reset must not revive another project's last save
  // (the search index reads only the machine record, so a project copy would show search on with no index).
  const { queuePinnedThreads: _, transcriptSearch: _search, interactivePages: _pages, signOffFile: _signOff, ...project } = validated
  storage.setSetting(SETTINGS_KEY, project)
  return validated
}

// Clear the stored blob so getSettings falls back to defaults (incl. the shipped default prompt).
// A reset means DEFAULTS, so the machine record goes too — and the legacy file with it, or the
// fallback would resurrect the old values. Other records in the store (the prompt box's profile) are
// not settings and stay.
export function resetSettings(storage: Storage, home: string): Settings {
  storage.deleteSetting(SETTINGS_KEY)
  deleteMachineConfig(home, SETTINGS_KEY)
  try {
    rmSync(legacyMachineSettingsPath(home), { force: true })
  } catch {
    // Nothing to reset, or unreadable — either way defaults are what the caller gets.
  }
  for (const listener of machineListeners) listener(home, {})
  return machineDefaultSettings(home)
}

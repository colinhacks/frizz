// WHICH AGENT A DISPOSABLE STACK'S PROMPT BOX OPENS ON: Claude, whatever this machine has installed.
//
// With no saved profile the server computes one from the machine (default-agent-profile.ts): signed out of
// Claude and Codex with OpenCode on the PATH, it is OpenCode. A sandbox HOME is signed out of both, so the
// same stack opened on Claude on one machine and on OpenCode on the next. stackingOrder's sign-in test types
// `/login`, which on OpenCode raises a toast and opens no modal, so it failed on a machine with OpenCode
// installed (found 2026-11-29; the computed default is 666ac1c2d, 2026-11-06).
//
// So the stack saves the profile a machine without OpenCode would show, and only where nobody has chosen:
// a HOME handed over with a profile of its own keeps it. `--unsaved-profile` skips this, for verifying the
// computed default itself.
import { defaultDispatchPreferences, MACHINE_KEY, readMachineDispatchPreferences } from "../../packages/server/src/dispatch-preferences.ts"
import { writeMachineConfig } from "../../packages/server/src/machine-config.ts"
import { defaultSettings } from "../../packages/server/src/settings.ts"

export function pinAdhocProfile(home) {
  if (readMachineDispatchPreferences(home)) return
  writeMachineConfig(home, MACHINE_KEY, defaultDispatchPreferences(defaultSettings()))
}

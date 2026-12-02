import { useSyncExternalStore } from "react"
import type { LocalFileOpener } from "@frizz/shared"
import type { LocalFileApps } from "../api/contract.ts"
import { basename } from "./paths.ts"

// WHERE THE READER'S OPEN BUTTON SENDS A FILE (components/OpenWithButton.tsx). Its menu lists the apps
// the OS says can open the file, the file manager and the path, and a pick is remembered PER KIND OF FILE
// — its extension — so Markdown can go to an editor and screenshots to Finder, each on one click from
// then on. Copying the path is a one-off and is not remembered. Kept in localStorage: the apps are this
// computer's, and the button is only drawn on the computer Frizz runs on.
//
// With nothing remembered the button does what a click on a file link does, the `localFileOpener`
// preference, and names where that goes.

// A reveal keeps the file manager's name ("Show in Finder"), so the button reads right before the list arrives.
export type OpenChoice = { kind: "app"; path: string; name: string } | { kind: "default" } | { kind: "reveal"; label: string }

/** What the button does now: a remembered pick, or `preference`, the setting's own open. */
export type OpenAction =
  | { kind: "app"; app: { path: string; name: string; icon?: string } }
  | { kind: "default" }
  | { kind: "reveal"; label: string; icon?: string }
  | { kind: "preference"; label: string; icon?: string; copy?: true }

const KEY = "frizz:open-with"

/** The kind a pick is remembered under: the extension, lowercased, or "" for a file with none. */
export function fileKind(path: string): string {
  const name = basename(path)
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
}

function read(): Record<string, OpenChoice> {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown
    return stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, OpenChoice>) : {}
  } catch {
    return {}
  }
}

let memory: Record<string, OpenChoice> | undefined
const listeners = new Set<() => void>()

function current(): Record<string, OpenChoice> {
  // Read lazily, so importing this module touches no storage (unit tests have none).
  if (memory === undefined) memory = read()
  return memory
}

export function rememberOpenChoice(path: string, choice: OpenChoice): void {
  memory = { ...current(), [fileKind(path)]: choice }
  try {
    localStorage.setItem(KEY, JSON.stringify(memory))
  } catch {
    // Not remembered, but it holds for this page.
  }
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useOpenChoice(path: string): OpenChoice | undefined {
  return useSyncExternalStore(subscribe, current, current)[fileKind(path)]
}

// The editors the preference can name, by the name LaunchServices gives their bundles.
const PREFERENCE_APP: Partial<Record<LocalFileOpener, string>> = { cursor: "Cursor", vscode: "Visual Studio Code" }

/**
 * What the button's primary half does. A remembered app the OS no longer offers for this file (it was
 * removed, or this file would run and the app is one that runs it) is dropped for the preference. Until
 * the list arrives a remembered app is trusted as it was saved; the server checks it either way.
 */
export function openAction(remembered: OpenChoice | undefined, offered: LocalFileApps | undefined, preference: LocalFileOpener): OpenAction {
  if (remembered?.kind === "app") {
    const app = offered ? offered.apps.find((candidate) => candidate.path === remembered.path) : remembered
    if (app) return { kind: "app", app }
  } else if (remembered?.kind === "reveal") {
    return { kind: "reveal", label: offered?.reveal.label ?? remembered.label, icon: offered?.reveal.icon }
  } else if (remembered?.kind === "default") {
    return { kind: "default" }
  }
  if (preference === "finder") return { kind: "reveal", label: offered?.reveal.label ?? "Show in folder", icon: offered?.reveal.icon }
  const named = PREFERENCE_APP[preference]
  const app = named ? offered?.apps.find((candidate) => candidate.name === named)
    : preference === "system" ? offered?.apps.find((candidate) => candidate.path === offered.defaultApp)
      : undefined
  if (preference === "copy") return { kind: "preference", label: "Copy path", copy: true }
  return app ? { kind: "preference", label: `Open in ${app.name}`, icon: app.icon } : { kind: "preference", label: "Open" }
}

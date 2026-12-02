import assert from "node:assert/strict"
import { test } from "node:test"
import type { LocalFileApps } from "../api/contract.ts"
import { fileKind, openAction } from "./openWith.ts"

const zed = { path: "/Applications/Zed.app", name: "Zed", icon: "data:zed" }
const code = { path: "/Applications/Visual Studio Code.app", name: "Visual Studio Code" }
const offered: LocalFileApps = { apps: [zed, code], defaultApp: zed.path, reveal: { label: "Show in Finder", icon: "data:finder" } }

test("a pick is remembered by extension, lowercased", () => {
  assert.equal(fileKind("/w/a/README.MD"), "md")
  assert.equal(fileKind("/w/a/archive.tar.gz"), "gz")
  assert.equal(fileKind("/w/a/Makefile"), "")
  assert.equal(fileKind("/w/a/.env"), "")
})

test("a remembered app opens there while the OS still offers it, and the preference takes over once it does not", () => {
  const remembered = { kind: "app" as const, path: code.path, name: code.name }
  assert.deepEqual(openAction(remembered, offered, "system"), { kind: "app", app: code })
  // Before the list arrives the saved name stands; the server checks the app either way.
  assert.deepEqual(openAction(remembered, undefined, "system"), { kind: "app", app: remembered })
  assert.deepEqual(openAction(remembered, { ...offered, apps: [zed] }, "system"), { kind: "preference", label: "Open in Zed", icon: "data:zed" })
})

test("with nothing remembered the button names where the preference sends the file", () => {
  assert.deepEqual(openAction(undefined, offered, "system"), { kind: "preference", label: "Open in Zed", icon: "data:zed" })
  assert.deepEqual(openAction(undefined, offered, "vscode"), { kind: "preference", label: "Open in Visual Studio Code", icon: undefined })
  assert.deepEqual(openAction(undefined, offered, "cursor"), { kind: "preference", label: "Open" })
  assert.deepEqual(openAction(undefined, offered, "finder"), { kind: "reveal", label: "Show in Finder", icon: "data:finder" })
  assert.deepEqual(openAction(undefined, offered, "copy"), { kind: "preference", label: "Copy path", copy: true })
  assert.deepEqual(openAction(undefined, undefined, "system"), { kind: "preference", label: "Open" })
  assert.deepEqual(openAction({ kind: "reveal", label: "Show in Finder" }, undefined, "system"), { kind: "reveal", label: "Show in Finder", icon: undefined })
})

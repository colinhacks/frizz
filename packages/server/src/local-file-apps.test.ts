import { EventEmitter } from "node:events"
import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"
import { test } from "node:test"
import { listLocalFileApps, offeredApps, type RawAppList, type RunAppScript } from "./local-file-apps.ts"
import { localFileApps, openLocalFile, type LocalFileSpawn } from "./local-file.ts"

const app = (path: string, id: string | null, name = path.split("/").at(-1)!.replace(/\.app$/, "")) => ({ path, id, name })

// LaunchServices' real answer for a Markdown file on the maintainer's Mac (2026-12-01), home shortened and
// its browser swapped for one the browser-launch policy lets a source file name.
const MARKDOWN: RawAppList = {
  defaultApp: "/Applications/Zed.app",
  apps: [
    app("/Applications/Zed.app", "dev.zed.Zed"),
    app("/Applications/Xcode.app", "com.apple.dt.Xcode"),
    app("/Applications/Visual Studio Code.app", "com.microsoft.VSCode"),
    app("/System/Applications/TextEdit.app", "com.apple.TextEdit"),
    app("/Applications/Xcode.app/Contents/Applications/Instruments.app", "com.apple.dt.Instruments"),
    app("/Applications/Firefox.app", "org.mozilla.firefox"),
    app("/Users/me/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app", "com.google.chrome.for.testing"),
    app("/Users/me/.cache/puppeteer/chrome/mac_arm-155/chrome-mac-arm64/Google Chrome for Testing.app", "com.google.chrome.for.testing"),
    app("/Volumes/Backup/Applications/Zed.app", "dev.zed.Zed"),
    app("/System/Applications/Notes.app", "com.apple.Notes"),
  ],
  textApps: [],
}

test("the offered apps drop cached, nested and duplicate bundles, and put the default first", () => {
  const { apps, defaultApp } = offeredApps(MARKDOWN, false)
  assert.equal(defaultApp, "/Applications/Zed.app")
  assert.deepEqual(apps.map((a) => a.name), ["Zed", "Firefox", "Notes", "TextEdit", "Visual Studio Code", "Xcode"])
})

test("a file that would run is offered only the apps that open plain text", () => {
  const command: RawAppList = {
    defaultApp: "/System/Applications/Utilities/Terminal.app",
    apps: [
      app("/System/Applications/Utilities/Terminal.app", "com.apple.Terminal"),
      app("/Applications/Ghostty.app", "com.mitchellh.ghostty"),
      app("/System/Applications/TextEdit.app", "com.apple.TextEdit"),
      app("/Applications/Zed.app", "dev.zed.Zed"),
    ],
    textApps: ["/System/Applications/TextEdit.app", "/Applications/Zed.app"],
  }
  const { apps, defaultApp } = offeredApps(command, true)
  assert.deepEqual(apps.map((a) => a.name), ["TextEdit", "Zed"])
  assert.equal(defaultApp, null, "the default app runs the file, so it is not offered")
  // The same list for a file that only shows keeps the terminals.
  assert.equal(offeredApps(command, false).apps.length, 4)
})

test("a name the Finder shows with its extension loses it", () => {
  assert.equal(offeredApps({ defaultApp: null, apps: [app("/Applications/Zed.app", "dev.zed.Zed", "Zed.app")], textApps: [] }, false).apps[0]!.name, "Zed")
})

test("off macOS there is no list to ask, only the file manager's own words", async () => {
  const never: RunAppScript = () => assert.fail("no script runs off macOS")
  assert.deepEqual(await listLocalFileApps("/x/a.md", { runs: false, platform: "linux", run: never }), { apps: [], defaultApp: null, reveal: { label: "Open containing folder" } })
  assert.deepEqual(await listLocalFileApps("C:\\a.md", { runs: false, platform: "win32", run: never }), { apps: [], defaultApp: null, reveal: { label: "Show in Explorer" } })
})

interface SpawnCall { command: string; args: readonly string[] }
function fakeSpawn(calls: SpawnCall[]): LocalFileSpawn {
  return (command, args) => {
    calls.push({ command, args })
    const child = Object.assign(new EventEmitter(), { unref() {} })
    queueMicrotask(() => child.emit("spawn"))
    return child
  }
}

test("an app opens the file only when the OS offers it for that file", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "frizz-open-with-")))
  const file = join(root, "notes.md")
  writeFileSync(file, "# notes\n")
  const listApps: RunAppScript = async () => MARKDOWN
  const calls: SpawnCall[] = []
  const options = { platform: "darwin" as const, spawn: fakeSpawn(calls), listApps }
  assert.deepEqual(await openLocalFile(file, "copy", [root], { ...options, app: "/System/Applications/TextEdit.app" }), { action: "opened", path: file })
  assert.deepEqual(calls.pop(), { command: "open", args: ["-a", "/System/Applications/TextEdit.app", file] })
  // An app the OS does not list, one the filter dropped, and any app off macOS are refused before a spawn.
  await assert.rejects(openLocalFile(file, "system", [root], { ...options, app: "/System/Applications/Calculator.app" }), /not an app this file opens with/)
  await assert.rejects(openLocalFile(file, "system", [root], { ...options, app: "/Applications/Xcode.app/Contents/Applications/Instruments.app" }), /not an app/)
  await assert.rejects(openLocalFile(file, "system", [root], { ...options, platform: "linux", app: "/Applications/Zed.app" }), /not an app/)
  assert.equal(calls.length, 0)
})

test("a file that would run is never opened in an app that runs it", { skip: process.platform === "win32" }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "frizz-open-with-runs-")))
  const script = join(root, "setup.command")
  writeFileSync(script, "echo hi\n")
  chmodSync(script, 0o755)
  const listApps: RunAppScript = async () => ({
    defaultApp: "/System/Applications/Utilities/Terminal.app",
    apps: [app("/System/Applications/Utilities/Terminal.app", "com.apple.Terminal"), app("/System/Applications/TextEdit.app", "com.apple.TextEdit")],
    textApps: ["/System/Applications/TextEdit.app"],
  })
  const calls: SpawnCall[] = []
  const options = { platform: "darwin" as const, spawn: fakeSpawn(calls), listApps }
  await assert.rejects(openLocalFile(script, "system", [root], { ...options, app: "/System/Applications/Utilities/Terminal.app" }), /not an app/)
  await openLocalFile(script, "system", [root], { ...options, app: "/System/Applications/TextEdit.app" })
  assert.deepEqual(calls, [{ command: "open", args: ["-a", "/System/Applications/TextEdit.app", script] }])
})

test("reveal shows the file whatever the preference, and never runs it", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "frizz-open-with-reveal-")))
  const file = join(root, "notes.md")
  writeFileSync(file, "# notes\n")
  const calls: SpawnCall[] = []
  for (const opener of ["copy", "cursor", "system"] as const) {
    assert.deepEqual(await openLocalFile(file, opener, [root], { platform: "darwin", spawn: fakeSpawn(calls), reveal: true }), { action: "opened", path: file })
  }
  assert.deepEqual(calls, Array(3).fill({ command: "open", args: ["-R", file] }))
})

// The real LaunchServices, through the real osascript, on a real file: what the menu draws on this Mac.
test("macOS: the real list for a Markdown file holds TextEdit, each app with an icon, and Finder's", { skip: process.platform !== "darwin" }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "frizz-open-with-real-")))
  const file = join(root, "notes.md")
  writeFileSync(file, "# notes\n")
  const answer = await localFileApps(file, [root])
  assert.ok(answer.apps.some((a) => a.path === "/System/Applications/TextEdit.app"), JSON.stringify(answer.apps.map((a) => a.path)))
  for (const offered of answer.apps) assert.match(offered.icon ?? "", /^data:image\/png;base64,iVBOR/, offered.path)
  assert.equal(answer.reveal.label, "Show in Finder")
  assert.match(answer.reveal.icon ?? "", /^data:image\/png;base64,/)
  if (answer.defaultApp) assert.equal(answer.apps[0]!.path, answer.defaultApp)
  // Outside the roots is refused like every other file call.
  await assert.rejects(localFileApps(file, [mkdtempSync(join(tmpdir(), "frizz-open-with-other-"))]), /trusted roots/)
})

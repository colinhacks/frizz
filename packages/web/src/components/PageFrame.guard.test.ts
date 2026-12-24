import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// What a tab does about the server it is talking to — the restart overlay, the page going inert under
// it, the reload onto a new build, the notifications setting mirrored onto the store — is PageFrame's,
// and the router's layout stands every page in it. Until 2026-12-23 each page mounted its own, and the ones
// that did not were found one at a time: the full-screen thread page (2026-10-13), then the Projects page,
// where the phone's Settings could offer no Update. If this fails on your change, the thing you are adding
// belongs in PageFrame.tsx, where every page gets it. Fixtures are exempt: a fixture page is its own shell.

const src = fileURLToPath(new URL("../", import.meta.url))
const sources = new Map(
  globSync("**/*.{ts,tsx}", { cwd: src })
    .map((file) => file.split("\\").join("/"))
    .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx$/.test(file))
    .map((file) => [file, readFileSync(`${src}/${file}`, "utf8")] as const),
)
// A use is the text on a line of code; a comment may name any of these anywhere.
const isComment = (line: string) => /^\s*(?:\/\/|\/?\*|\{\/\*)/.test(line)
const filesWith = (needle: string | RegExp) => [...sources]
  .filter(([, text]) => text.split("\n").some((line) => !isComment(line) && (typeof needle === "string" ? line.includes(needle) : needle.test(line))))
  .map(([file]) => file)
  .sort()

const FRAME = "components/PageFrame.tsx"
const LAYOUT = "routes.tsx"

test("the restart overlay, the reload onto a new build and the notifications mirror are PageFrame's alone", () => {
  assert.deepEqual(filesWith("<RestartOverlay"), [FRAME], "<RestartOverlay is PageFrame's to mount")
  // The mirror: one writer. (`==` and `===` are reads.)
  assert.deepEqual(filesWith(/store\.notificationsEnabled\s*=(?!=)/), [FRAME], "store.notificationsEnabled is PageFrame's to write")
  // The control-plane view is stepped per answer by the frame, and raised optimistically by the button
  // that asks for a restart. A third writer is a second follower.
  assert.deepEqual(filesWith(/store\.controlPlaneState\s*=(?!=)/), [FRAME, "components/RestartFrizzButton.tsx"])
  // The two reloads, each named by the function that decides it. The update control reads the new-build
  // one too, to say "Updating…" until that reload lands (updateInFlight), and reloads nothing itself.
  assert.deepEqual(filesWith("shouldReloadForNewBuild("), [FRAME, "api/restart.ts", "components/RestartFrizzButton.tsx"].sort())
  assert.deepEqual(filesWith("sessionStorage.getItem(RELOAD_AFTER_UPDATE_RESTART)"), [FRAME])
})

test("every page stands in the layout's one frame, and follows the supervisor through it", () => {
  assert.deepEqual(filesWith("<PageFrame"), [LAYOUT], "the layout mounts the frame, and no page does")
  const layout = sources.get(LAYOUT)!
  assert.equal((layout.match(/<PageFrame\b/g) ?? []).length, 1)
  assert.match(layout, /<PageFrame>\s*<Outlet \/>\s*<\/PageFrame>/, "around whichever page is showing")
  // And no page is outside the layout: a route beside it may only forward to one inside.
  const beside = [...layout.slice(layout.indexOf("createBrowserRouter(")).matchAll(/^  \{ path: .*element: <(\w+)/gm)].map((m) => m[1])
  assert.deepEqual([...new Set(beside)], ["DropFullSuffix"], "a new page goes under RootLayout")
  // A page that reads the control-plane state for itself has forked the frame.
  for (const file of ["App.tsx", "components/ProjectGrid.tsx", "components/PageFeedbackPage.tsx", "components/StandaloneThreadPage.tsx", LAYOUT]) {
    assert.doesNotMatch(sources.get(file)!, /useSupervisorStatus\(|controlPlaneState|nextControlPlane\(|nextRestartHold\(/, `${file} follows the supervisor through PageFrame`)
  }
  const frame = sources.get(FRAME)!
  // The overlay is a sibling of the inert root, never inside it: it has to stay interactive.
  assert.match(frame, /<RestartOverlay[\s\S]*?\/>[\s\S]*?<div inert=\{blocking\}>\s*\{children\}\s*<\/div>/)
  // One fact drives both halves of the block: the page is inert, and deaf to Escape, exactly while the
  // overlay blocks, and neither once the hold has stalled.
  assert.match(frame, /const blocking = restarting && !hold\.stalled\n\s*useEscapeSwallowed\(blocking\)/)
})

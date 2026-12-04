import { useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { useSnapshot } from "valtio"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "./styles.css"
import { store } from "./store.ts"

// The board ships in two fonts (html[data-font], applied before first paint in index.html), and a
// fixture that sets neither silently renders the MONO default — so make the choice explicit and
// switchable: ?font=mono for the mono stack, sans otherwise (the setting most real windows run).
const params = new URLSearchParams(window.location.search)
document.documentElement.dataset.font = params.get("font") === "mono" ? "mono" : "sans"
// ?preparing is an update downloading ahead of its restart (the button's ring and its checklist popover);
// ?overlay=slow|stalled|opening|quick|threads|stopping is the restart overlay with the launcher's checklist.
// ?overlay=run plays a whole update restart through it, frame by frame, and ?overlay=dev a frizz-dev update
// from its source build: the card has to hold one height and fill its track without a jump through all of it.
// ?versionless drops the registry launcher's version fields, i.e. the frizz-dev / legacy popover.
const versions = params.has("versionless")
  ? {}
  : { version: "0.4.2", updateVersion: params.has("patch") ? "0.4.3" : "0.5.0", launcherVersion: "0.13.0" }

const PREPARE_VIEW = {
  kind: "prepare",
  title: "Getting 0.5.0 ready",
  elapsedMs: 90_000,
  openNow: false,
  steps: [
    { key: "release", label: "Frizz", version: "0.5.0", state: "done", note: "installed" },
    { key: "claude", label: "Claude Code", version: "2.1.325", state: "done", note: "on this Mac" },
    { key: "codex", label: "Downloading Codex", version: "0.169.0", state: "live", note: "41%", fraction: 0.41, meta: "143 of 348 MB · 520 KB/s · about 7m left" },
  ],
}

// ?building is frizz-dev's source build in the same place (server/src/boot-view.ts, a `build` input):
// each finished step with the time it took, and the running one counted up on this page's clock from
// its `elapsedMs` (BootProgress.tsx useTickingSteps). Pair it with ?versionless, as frizz-dev names none.
const BUILD_VIEW = {
  kind: "prepare",
  title: "Building the update",
  elapsedMs: 6_200,
  openNow: false,
  steps: [
    { key: "capture", label: "Copying the source", state: "done", note: "700ms" },
    { key: "typecheck", label: "Type-checking", state: "live", note: "5s", elapsedMs: 5_500 },
    { key: "web", label: "Building the web UI", state: "done", note: "2s" },
    { key: "runtime", label: "Building the server", state: "done", note: "800ms" },
    { key: "finalize", label: "Finishing the build", state: "todo" },
  ],
}

// The restart overlay's checklist in each state the launcher reports (server/src/boot-view.ts).
const stop = { key: "stop", label: "Stopped", version: "0.4.2", state: "done", note: "900ms" } as const
const claudeReady = { key: "claude", label: "Claude Code", version: "2.1.325", state: "done", note: "on this Mac" } as const
const threadsTodo = { key: "threads", label: "Load threads", state: "todo" } as const
const OVERLAYS: Record<string, unknown> = {
  stopping: { kind: "restart", title: "Restarting Frizz", elapsedMs: 1_000, openNow: false, steps: [{ key: "stop", label: "Stopping the server", state: "live" }, { key: "start", label: "Starting the server", state: "todo" }] },
  quick: { kind: "restart", title: "Restarting Frizz", elapsedMs: 2_000, openNow: false, steps: [{ ...stop, label: "Stopped the server", version: undefined }, claudeReady, { key: "threads", label: "Loading threads", state: "live", note: "1,240 of 4,880", fraction: 0.254 }] },
  threads: { kind: "update", title: "Updating Frizz to 0.5.0", elapsedMs: 41_000, openNow: false, steps: [stop, claudeReady, { key: "codex", label: "Codex", version: "0.169.0", state: "done", note: "downloaded" }, { key: "threads", label: "Loading threads", state: "live", note: "3,902 of 4,880", fraction: 0.8 }] },
  slow: {
    kind: "update", title: "Updating Frizz to 0.5.0", elapsedMs: 192_000, openNow: true, hint: "slow", downloading: ["Codex"],
    steps: [stop, claudeReady, { key: "codex", label: "Downloading Codex", version: "0.169.0", state: "live", note: "60%", fraction: 0.61, meta: "212 of 348 MB · 480 KB/s · about 5m left" }, threadsTodo],
    callout: { lead: "This connection is slow.", text: "Frizz can open now and finish Codex in the background. A new Codex thread waits for it; everything else works right away.", short: "This connection is slow. Codex can finish later." },
  },
  stalled: {
    kind: "update", title: "Updating Frizz to 0.5.0", elapsedMs: 268_000, openNow: true, hint: "stalled", downloading: ["Codex"],
    steps: [stop, claudeReady, { key: "codex", label: "Downloading Codex", version: "0.169.0", state: "stalled", note: "60%", fraction: 0.61, meta: "No data for 42s · 212 MB kept" }, threadsTodo],
    callout: { lead: "The download stopped receiving data.", text: "It picks up where it stopped when the connection comes back. Frizz can open without it in the meantime.", short: "The download stopped receiving data." },
  },
  opening: {
    kind: "update", title: "Updating Frizz to 0.5.0", elapsedMs: 201_000, openNow: false, opening: true, downloading: ["Codex"],
    steps: [stop, claudeReady, { key: "codex", label: "Downloading Codex", version: "0.169.0", state: "live", note: "62%", fraction: 0.62, meta: "216 of 348 MB · 480 KB/s · about 5m left" }, threadsTodo],
    callout: { text: "Opening Frizz. Codex keeps downloading in the background.", short: "Codex keeps downloading in the background." },
  },
}
const overlay = params.get("overlay")

const downloaded = { key: "prepared", label: "Downloaded", version: "0.5.0", state: "done", note: "1m 30s" } as const
const built = { key: "prepared", label: "Built", version: "e4f5a6b", state: "done", note: "38s" } as const
const codexReady = { key: "codex", label: "Codex", version: "0.169.0", state: "done", note: "on this Mac" } as const
const build = (live: number) => BUILD_VIEW.steps.map((step, i) => ({ key: step.key, label: step.label, state: i < live ? "done" : i === live ? "live" : "todo" }))
const restartFrames = (lead: object, title: string, from: string) => [
  { kind: "update", title, elapsedMs: 0, openNow: false, steps: [lead, { key: "stop", label: "Stopping the server", state: "live" }, { key: "start", label: "Starting the server", state: "todo" }] },
  { kind: "update", title, elapsedMs: 1_400, openNow: false, steps: [lead, { ...stop, version: from }, { key: "start", label: "Starting the server", state: "live" }] },
  { kind: "update", title, elapsedMs: 2_800, openNow: false, steps: [lead, { ...stop, version: from }, claudeReady, codexReady, threadsTodo] },
  { kind: "update", title, elapsedMs: 3_800, openNow: false, steps: [lead, { ...stop, version: from }, claudeReady, codexReady, { key: "threads", label: "Loading threads", state: "live", note: "1,240 of 4,880", fraction: 0.254 }] },
  { kind: "update", title, elapsedMs: 5_000, openNow: false, steps: [lead, { ...stop, version: from }, claudeReady, codexReady, { key: "threads", label: "Loading threads", state: "live", note: "3,902 of 4,880", fraction: 0.8 }] },
]
const RUNS: Record<string, { frames: unknown[]; versions: { from: string; to: string } }> = {
  run: { frames: restartFrames(downloaded, "Updating Frizz to 0.5.0", "0.4.2"), versions: { from: "0.4.2", to: "0.5.0" } },
  dev: {
    frames: [
      { ...BUILD_VIEW, title: "Building e4f5a6b", elapsedMs: 0, steps: build(0) },
      { ...BUILD_VIEW, title: "Building e4f5a6b", elapsedMs: 1_200, steps: build(1) },
      { ...BUILD_VIEW, title: "Building e4f5a6b", elapsedMs: 2_400, steps: build(3) },
      ...restartFrames(built, "Updating Frizz to e4f5a6b", "a1b2c3d"),
    ],
    versions: { from: "a1b2c3d", to: "e4f5a6b" },
  },
}

/** One frame every 1.2s, then the ready frame, then the run again. */
function RunOverlay({ run }: { run: (typeof RUNS)[string] }) {
  const [{ at, pass }, setStep] = useState({ at: 0, pass: 0 })
  useEffect(() => {
    const last = at === run.frames.length
    const timer = window.setTimeout(() => setStep(last ? { at: 0, pass: pass + 1 } : { at: at + 1, pass }), last ? 2_000 : 1_200)
    return () => window.clearTimeout(timer)
  }, [at, pass, run])
  const frame = run.frames[Math.min(at, run.frames.length - 1)] as never
  // Each pass is a new restart, as a real one is a new card: a fill never goes back within one.
  return <RestartOverlay key={pass} open ready={at === run.frames.length} progress={frame} versions={run.versions} />
}

const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const url = new URL(requestUrl, window.location.href)
  if (url.pathname === "/_frizz/control/status") {
    // ?rejected is a launcher that installed 0.5.0 and went back from it: nothing offered, and why.
    const offer = params.has("rejected")
      ? { updateAvailable: false, ...versions, updateVersion: undefined, rejectedUpdate: "0.5.0" }
      : { updateAvailable: !params.has("current"), ...versions }
    // ?launcher adds a newer launcher than the one running, in whichever state the rest of the query asks for;
    // ?global makes it a global install (npm i -g), which is told to reinstall rather than rerun npx.
    const launcher = params.has("launcher") ? { launcherUpdate: "0.13.1", ...(params.has("global") ? { launcherGlobalInstall: true } : {}) } : {}
    const progress = params.has("building") ? BUILD_VIEW : params.has("preparing") ? PREPARE_VIEW : undefined
    const preparing = progress ? { prepareProgress: true, preparing: true, progress } : {}
    return new Response(JSON.stringify({ protocol: 1, state: "ready", updateRestart: true, ...offer, ...launcher, ...preparing }), {
      headers: { "content-type": "application/json" },
    })
  }
  // The release notes the popover quotes under the offered version (lib/changelog.ts pendingSummaries):
  // 0.5.0 and 0.4.3 are newer than the running 0.4.2, and 0.4.2 is installed. ?nonews answers none.
  if (/^\/_frizz\/(?:[\w-]+\/)?rpc\/changelog$/.test(url.pathname)) {
    const entry = (version: string, summary: string) => ({ package: "server", version, publishedAt: "2026-12-01T00:00:00Z", url: "", body: summary, summary })
    const entries = params.has("nonews") ? [] : [
      entry("0.5.0", "Threads open in a pane beside the queue, and the update button names the version it installs."),
      entry("0.4.3", "Fixes a toast that stayed on screen after its thread was archived."),
      entry("0.4.2", "Installed already."),
    ]
    return new Response(JSON.stringify({ result: { entries, fetchedAt: Date.now() } }), { headers: { "content-type": "application/json" } })
  }
  if (url.pathname === "/_frizz/control/update-restart") {
    const requests = Number(window.sessionStorage.getItem("restartFixtureRequests") ?? "0") + 1
    window.sessionStorage.setItem("restartFixtureRequests", String(requests))
    await new Promise((resolve) => window.setTimeout(resolve, 1_000))
    return new Response(JSON.stringify({ protocol: 1, state: "restarting" }), {
      headers: { "content-type": "application/json" },
    })
  }
  return nativeFetch(input, init)
}

const { AnchoredPanel, RestartActionButton, RestartFailureNotice, RestartFrizzButton } = await import("./components/RestartFrizzButton.tsx")
const { RestartOverlay } = await import("./components/RestartOverlay.tsx")
// ?mobile renders the phone Settings page's row for the same control, alone on the page's ground.
const { MobileUpdateRow } = await import("./components/SettingsDrawer.tsx")

// ?failure renders the supervisor's failure card on the same anchor the popover uses. It cannot be
// reached by clicking here — the card is raised by a status POLL reporting "failed", which this
// fixture's stubbed control plane never does — and it is the panel whose arrow has to clear the same
// corner arc, so it needs to be measurable beside the popover rather than only in a broken instance.
const failureMessage = params.get("failure") || "Frizz worker plugin closure is missing cc-worker/bin/browser-mcp.mjs"

// The real control's own shape: the card hangs off the SAME wrapper as the button, through the same
// AnchoredPanel, whose offset backs out of the button's `-mx-1.5` ink trim.
function FailureOnAnchor() {
  return (
    <div>
      <RestartActionButton update busy={false} version="0.4.2" updateVersion="0.5.0" onClick={() => undefined} />
      <AnchoredPanel>
        <RestartFailureNotice update message={failureMessage} onDismiss={() => undefined} />
      </AnchoredPanel>
    </div>
  )
}

function Fixture() {
  const snap = useSnapshot(store)
  const restarting = snap.controlPlaneState === "restarting"
  return (
    <main className="min-h-screen bg-bg p-3 sm:p-8">
      {overlay && RUNS[overlay] ? <RunOverlay run={RUNS[overlay]} /> : <RestartOverlay open={restarting || overlay !== null} message={snap.controlPlaneMessage} progress={overlay ? OVERLAYS[overlay] as never : undefined} versions={overlay ? { from: "0.4.2", to: "0.5.0" } : undefined} />}
      <div inert={restarting}>
        {/* A focusable background control so QA can prove Tab cannot reach behind the scrim. */}
        <button type="button" data-testid="decoy" className="mb-4 rounded border border-border px-2 py-1">decoy</button>
        {/* Left-aligned, so the panel opens rightward off a `w-fit` wrapper exactly as it does off the
            status row above the prompt box, which is where this button really lives. */}
        <div className="w-fit">
          {params.has("failure") ? <FailureOnAnchor /> : params.has("mobile") ? null : <RestartFrizzButton />}
        </div>
        {params.has("mobile") ? <div className="-mx-3 font-sans sm:-mx-8"><MobileUpdateRow /></div> : null}
      </div>
    </main>
  )
}

// RestartFrizzButton reads the supervisor through the shared status query (api/supervisorStatus.ts),
// so the fixture has to provide a client the way the real app's main.tsx does.
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <Fixture />
  </QueryClientProvider>,
)

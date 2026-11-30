import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { ThreadView } from "@frizz/shared"
import { MobileThreadMark, phoneMarkOf } from "./MobileBoard.tsx"
import { RAIL_REST_MARK, RAIL_SPINNER_MARK, RAIL_STOPPED_MARK, sessionIndicatorFor } from "./Sidebar.tsx"

const base = {
  id: "demo", kind: "session", backend: "claude", status: "active", state: "open",
  runtime: "turn-idle", needsYou: true, subAgents: [],
} as unknown as ThreadView
const pr = (running: number, gated = 0) => [{
  id: "demo-pr", kind: "github", target: "example/demo#1", state: "armed",
  github: { checks: running || gated ? "running" : "passing", running, gated, state: "open" },
}] as unknown as ThreadView["watches"]
type Mark = "working" | "ask" | "stopped" | "done" | "quiet"
const desktopMark = (over: Partial<ThreadView>) => renderToStaticMarkup(sessionIndicatorFor({ ...base, ...over }).node)
const DESKTOP: Record<"working" | "stopped" | "quiet", string> = {
  working: desktopMark({ runtime: "running", needsYou: false }),
  stopped: desktopMark({ runtime: "exited" }),
  quiet: desktopMark({}),
}
const SPINNER = 'viewBox="0 0 15 15"'
const cases: { name: string; over: Partial<ThreadView>; mark: Mark; glyph: string; not?: string }[] = [
  { name: "own running turn", over: { runtime: "running", needsYou: false }, mark: "working", glyph: SPINNER },
  { name: "spawning", over: { runtime: "spawning", needsYou: false }, mark: "working", glyph: SPINNER },
  // The desktop puts the wait inside the frame (an ellipsis, a dot, the Octocat); the phone's second line
  // names it, so the frame spins empty.
  { name: "live child", over: { needsYou: false, subAgents: [{ id: "child", kind: "AGENT", state: "running", label: "Sample child" }] as never }, mark: "working", glyph: SPINNER, not: "lucide-ellipsis" },
  { name: "background shell", over: { waitStatus: "working", needsYou: false, awaitingBackground: true, bgShells: [{ state: "running" }] as never }, mark: "working", glyph: SPINNER, not: "frizz-rail-dot" },
  { name: "running PR checks", over: { waitStatus: "working", needsYou: false, awaitingBackground: true, watches: pr(1) }, mark: "working", glyph: SPINNER, not: "lucide-github" },
  // Every wait on something other than you is the one quiet mark.
  { name: "queued background shell", over: { awaitingBackground: true, bgShells: [{ state: "running" }] as never }, mark: "quiet", glyph: "lucide-ellipsis", not: "frizz-rail-dot" },
  { name: "settled PR checks", over: { watches: pr(0) }, mark: "quiet", glyph: "lucide-ellipsis", not: "lucide-github" },
  { name: "watching PR checks", over: { needsYou: false, waitStatus: "watching", awaitingBackground: true, watches: pr(1) }, mark: "quiet", glyph: "lucide-ellipsis", not: "lucide-github" },
  { name: "approval-gated checks", over: { watches: pr(0, 1) }, mark: "quiet", glyph: "lucide-ellipsis", not: "lucide-github" },
  { name: "operator snooze", over: { needsYou: false, snoozedUntil: "2099-01-01T00:00:00Z" }, mark: "quiet", glyph: "lucide-ellipsis", not: "lucide-alarm-clock" },
  { name: "worker timer", over: { awaitingBackground: true, watches: [{ kind: "timer", state: "armed", timer: { fireAt: "2099-01-01T00:00:00Z" } }] as never }, mark: "quiet", glyph: "lucide-ellipsis", not: "lucide-hourglass" },
  { name: "plain rest", over: {}, mark: "quiet", glyph: "lucide-ellipsis" },
  { name: "question", over: { pendingQuestion: true }, mark: "ask", glyph: ">?</span>" },
  { name: "permission prompt", over: { runtime: "perm-prompt" }, mark: "ask", glyph: ">?</span>" },
  // Both ways a thread stops wear the stall's [!]; the second line says which (mobileBoardRow.test).
  { name: "stalled", over: { runtime: "exited" }, mark: "stopped", glyph: ">!</span>" },
  { name: "usage limit", over: { runtime: "exited", limitPause: { backend: "claude", autoResume: true } as never }, mark: "stopped", glyph: ">!</span>", not: "lucide-hourglass" },
  { name: "done", over: { lastFence: { kind: "done", body: "Done", hints: [] } }, mark: "done", glyph: "lucide-check" },
  { name: "archived", over: { state: "archived" }, mark: "done", glyph: "lucide-check" },
]
for (const { name, over, mark, glyph, not } of cases) {
  test(`phone mark: ${name} → ${mark}`, () => {
    const t = { ...base, ...over }
    assert.equal(phoneMarkOf(t), mark)
    const mobile = renderToStaticMarkup(createElement(MobileThreadMark, { t }))
    assert.ok(mobile.includes(`data-mobile-mark="${mark}"`))
    assert.ok(mobile.includes(glyph), "the expected state symbol")
    if (not) assert.ok(!mobile.includes(not), `no ${not}: the second line names that wait`)
    assert.equal(mobile.includes("data-box-spinner"), mark === "working", "only moving work spins")
    // A mark both surfaces draw is the desktop's own node, not a second copy of its glyph rules: an ask or
    // a check is this thread's desktop mark, and every other phone mark is the desktop's for one state.
    const desktop = mark === "ask" || mark === "done" ? renderToStaticMarkup(sessionIndicatorFor(t).node) : DESKTOP[mark]
    assert.ok(mobile.includes(desktop), "the exact desktop glyph, geometry and tone")
    // The spoken state is still the desktop's precise sentence, whichever mark is drawn: a timer's row
    // is drawn […] and still says what it waits on.
    const label = renderToStaticMarkup(createElement("span", { "aria-label": sessionIndicatorFor(t).tip?.split("\n\n")[0] ?? "At rest" }))
    assert.ok(mobile.includes(label.slice("<span ".length, -"></span>".length)), "the desktop's state sentence is the spoken label")
  })
}

test("phone mark: a working thread with an open question keeps the desktop's [?] in its spinner", () => {
  const t = { ...base, runtime: "running", needsYou: false, questions: [{ id: "q", standing: true, spec: { question: "Which?" } }] } as unknown as ThreadView
  const desktop = renderToStaticMarkup(sessionIndicatorFor(t).node)
  assert.ok(desktop.includes(">?</span>") && desktop.includes("data-box-spinner"), "negative control: the fixture reaches the desktop's working-with-a-question arm")
  const mobile = renderToStaticMarkup(createElement(MobileThreadMark, { t }))
  assert.ok(mobile.includes(desktop))
})

for (const name of ["background shell", "running PR checks", "worker timer"]) {
  test(`mobile label omits worker prose: ${name}`, () => {
    const over = cases.find((c) => c.name === name)!.over
    const t = { ...base, ...over, lastFence: { kind: "awaiting", body: "Read the **sample report**.\n\nThen choose a colour.", hints: [] } } as ThreadView
    const tip = sessionIndicatorFor(t).tip!
    assert.ok(tip.includes("Read the **sample report**."), "negative control: desktop popover includes prose")
    const mobile = renderToStaticMarkup(createElement(MobileThreadMark, { t }))
    assert.ok(!mobile.includes("sample report"), "the row's accessible name must not start with the whole handoff")
    assert.ok(!mobile.includes("choose a colour"))
    assert.match(mobile, /aria-label="At rest/)
  })
}

test("mobile label keeps the state and park line", () => {
  const t = { ...base, runtime: "running", needsYou: false, snoozedUntil: "2099-01-01T00:00:00Z" } as ThreadView
  const tip = sessionIndicatorFor(t).tip!
  assert.match(tip, /^Working\nSnoozed until/)
  const mobile = renderToStaticMarkup(createElement(MobileThreadMark, { t }))
  assert.ok(mobile.includes(`aria-label="${tip}"`))
})

test("the desktop's working, stalled and bare-rest arms return the shared marks the phone draws", () => {
  // The same element, not an equal copy, so one edit changes both surfaces.
  assert.equal(sessionIndicatorFor({ ...base, runtime: "running", needsYou: false }).node, RAIL_SPINNER_MARK)
  assert.equal(sessionIndicatorFor({ ...base, runtime: "exited" }).node, RAIL_STOPPED_MARK)
  assert.equal(sessionIndicatorFor(base).node, RAIL_REST_MARK)
})

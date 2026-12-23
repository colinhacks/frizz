import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ThreadView } from "@frizz/shared"
import { ThreadRow, awaitingReason, sessionIndicatorFor } from "./Sidebar.tsx"
import { TooltipProvider } from "./Tooltip.tsx"

// A RAIL ROW IS ITS TITLE, AND EVERYTHING ELSE IS ONE HOVER AWAY. The row has no
// subtitle line in any state — no PR ref, no snooze, no activity gloss — and the indicator's popover is
// where what frizz knows about the wait now lives.
//
// That popover is ONE SENTENCE, not a stack of facts. Its first cut printed a fragment per hint kind,
// which read as a machine dumping its record, so
// the state and the fence's clause are joined the way every other tooltip on this rail already joins
// them, and only the worker's own handoff prose gets a line of its own.
//
// The two halves are one decision, and this file pins both. The popover half is asserted on the TIP
// rather than on rendered markup, deliberately: a Radix tooltip renders nothing until it opens, so
// `renderToStaticMarkup` cannot see it, and asserting on the icon alone would happily pass a popover
// that said the wrong thing. The row half is asserted on the MARKUP, because that is the surface the
// rule is about.

const base = {
  kind: "session",
  backend: "claude",
  title: "Ship the resolver fix",
  status: "active",
  runtime: "turn-idle",
  needsYou: false,
  subAgents: [],
} as unknown as ThreadView

// What the worker WROTE, and what the popover SETS — a fence's reason arrives as a lowercase fragment
// (frizz's own contract modelled one until 2026-08-19), and every surface that draws it standing alone
// presents it as the sentence it is. reasonSentence owns that, and only the first letter moves.
const REASON = "waiting on the three-platform run before porting the v2 drivers"
const SET = "Waiting on the three-platform run before porting the v2 drivers"

const thread = (hints: { kind: string; value: string }[], extra: Partial<ThreadView> = {}, body = "") =>
  ({ ...base, id: "resting-thread", lastFence: { kind: "awaiting", body, hints }, ...extra }) as unknown as ThreadView

function markup(t: ThreadView) {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
      createElement(TooltipProvider, null, createElement(ThreadRow, { t })),
    ),
  )
}

const WAIT = [{ kind: "shell", value: "bzvtnt3ig" }, { kind: "for", value: "2h" }]

test("a parked awaiting thread reads as one sentence, with the worker's own line under it", () => {
  const t = thread([...WAIT], {}, REASON)
  // The band the row is IN leads — that is what the glyph you pointed at is claiming — and what the
  // fence names finishes the sentence. The reason is the only line frizz did not write, so it is the
  // only one set off on its own: a PARAGRAPH, because the sentence above it wraps and a reason tucked
  // straight under a wrapped line reads as its third line.
  assert.deepEqual((sessionIndicatorFor(t).tip ?? "").split("\n\n"), ["Snoozed — waiting on a background shell", SET])
})

// The same fence frizz could NOT honour (nothing running behind it) leaves the row in the queue wearing
// the at-rest ellipsis. The popover keeps its shape: only the state word changes, so the two rows never
// mean different things by the same lines.
test("a fence frizz did not park on swaps the state word and nothing else", () => {
  // needsYou keeps the row in the queue (isSnoozed refuses it), which is the shape of a park the server
  // could not honour: the fence still says what it thinks it is waiting on, and the popover still says it.
  const t = thread([...WAIT], { needsYou: true } as Partial<ThreadView>, REASON)
  assert.deepEqual((sessionIndicatorFor(t).tip ?? "").split("\n\n"), ["At rest — waiting on a background shell", SET])
})

test("…and NONE of it reaches the row, which is a title and nothing else", () => {
  const html = markup(thread([{ kind: "pr", value: "acme/app#391" }, ...WAIT], {}, REASON))
  assert.match(html, /Ship the resolver/, "the title is what a row is")
  assert.doesNotMatch(html, new RegExp(REASON.slice(0, 30)), "no reason under it")
  assert.doesNotMatch(html, /acme\/app#391/, "no PR ref under it either — the popover has that now")
})

test("a legacy activity gloss is not a subtitle either", () => {
  const t = { ...base, id: "legacy-thread", activity: "Awaiting CI on PR #391" } as unknown as ThreadView
  assert.doesNotMatch(markup(t), /Awaiting CI on PR #391/)
})

test("a fence with no reason leaves the popover saying only what it knows", () => {
  const tip = sessionIndicatorFor(thread(WAIT)).tip ?? ""
  assert.deepEqual(tip.split("\n"), ["Snoozed — waiting on a background shell"], "and no blank paragraph where a reason would have gone")
  assert.doesNotMatch(tip, new RegExp(REASON.slice(0, 20)), "nothing invented")
})

test("a watched PR leads the list, because it names a thing rather than a shape", () => {
  const t = thread([{ kind: "pr", value: "acme/app#391" }, ...WAIT], {}, REASON)
  assert.deepEqual((sessionIndicatorFor(t).tip ?? "").split("\n\n"), [
    "Snoozed — waiting on acme/app#391 and a background shell",
    SET,
  ])
})

// A snooze on a row the park does not quiet (running, or still waiting on a sub-agent) is stacked onto
// the STATE: the row keeps its own live glyph, and the popover says when the park takes effect.
test("a snooze stacks under the state of a row still waiting on a sub-agent", () => {
  const t = thread([{ kind: "agent", value: "a01b2d20b32feab11" }], {
    awaitingBackground: true,
    subAgents: [{ id: "a01b2d20b32feab11", state: "running", direct: true }],
    snooze: { kind: "until", until: new Date(Date.now() + 26 * 60 * 60 * 1000).toISOString() },
  } as unknown as Partial<ThreadView>, REASON)
  assert.match(sessionIndicatorFor(t).tip ?? "", /^At rest — [^\n]+\nSnoozed until /, "the park is the state's second line")
})

// Over a shell the snooze wins, as "Until activity" does (isSnoozed), so it IS the state, and the worker's
// sentence still owns the paragraph below. Until 2026-12-23 a dated one left the row in Active.
test("a snooze over a running shell leads, and the worker's paragraph stays below it", () => {
  for (const snooze of [
    { kind: "until", until: new Date(Date.now() + 26 * 60 * 60 * 1000).toISOString() },
    { kind: "indefinite", since: new Date().toISOString() },
  ] as const) {
    const [state, reason] = (sessionIndicatorFor(thread([...WAIT], { awaitingBackground: true, snooze }, REASON)).tip ?? "").split("\n\n")
    assert.match(state ?? "", /^Snoozed /, snooze.kind)
    assert.equal(reason, SET, snooze.kind)
  }
})

// A fence written the CURRENT way — YAML frontmatter, a `---`, then Markdown — carries its handoff in the
// BODY, and since 2026-08-24 there is no other source: `reason:` was retired with the YAML cutover, and
// `lastFence` is re-derived from the transcript on every fold rather than persisted, so no fence — however
// old — can still arrive carrying that hint. The popover reads the body, or it shows the state and drops
// the worker's own words entirely.
test("the popover shows the fence's Markdown body", () => {
  const t = thread([...WAIT], {}, "The tap submission is queued behind their CI backlog.")
  assert.deepEqual((sessionIndicatorFor(t).tip ?? "").split("\n\n"), [
    "Snoozed — waiting on a background shell",
    "The tap submission is queued behind their CI backlog.",
  ])
})

test("awaitingReason reads only an awaiting fence, and only a non-empty one", () => {
  assert.equal(awaitingReason(thread([...WAIT], {}, REASON)), SET)
  assert.equal(awaitingReason(thread([...WAIT], {}, "   ")), null, "whitespace is not a reason")
  assert.equal(awaitingReason(thread(WAIT)), null)
  assert.equal(awaitingReason({ lastFence: { kind: "done", body: "", hints: [] } } as unknown as ThreadView), null)
})

import { test } from "node:test"
import assert from "node:assert/strict"
import { AWAITING_TITLE_MAX, isAwaitingItemKind } from "@frizz/shared"
import { splitFenceBlocks, parseFenceBody, hasFence, heldHandoffIndex, liveRestIndex } from "./fenceBlocks.ts"

// ---- splitFenceBlocks ----

test("no fences → a single prose segment", () => {
  assert.deepEqual(splitFenceBlocks("just some prose\n\nmore prose"), [
    { kind: "prose", text: "just some prose\n\nmore prose" },
  ])
})

test("empty / whitespace-only text → no segments", () => {
  assert.deepEqual(splitFenceBlocks(""), [])
  assert.deepEqual(splitFenceBlocks("   \n  "), [])
})

test("a done fence with prose above it", () => {
  const text = "Shipped the fix.\n\n```done\nMerged PR and cleaned up the branch.\n```\n"
  assert.deepEqual(splitFenceBlocks(text), [
    { kind: "prose", text: "Shipped the fix.\n\n" },
    { kind: "fence", fenceKind: "done", body: "Merged PR and cleaned up the branch.", hints: [] },
  ])
})

// A CARD ONLY WHERE THE SERVER ACTS (@frizz/shared signalFenceOf). Prose after the last fence means the
// server read the rest as bare and told the worker so; a card there was a live Done or tickable steps for
// a rest nothing had registered (2026-11-11).
test("a fence with prose after it is the code block it is, not a card", () => {
  const text = "Shipped the fix.\n\n```done\nMerged PR and cleaned up the branch.\n```\n\nAnything else?"
  assert.deepEqual(splitFenceBlocks(text), [{ kind: "prose", text }])
  assert.equal(hasFence(text), false)
})

test("```question fences after the signal fence leave it the signal", () => {
  const text = "Over to you.\n\n```awaiting\nsteps:\n  - Approve the sign-in\n```\n\n```question\nid: settings-store\n```\n"
  const segs = splitFenceBlocks(text)
  assert.deepEqual(segs.map((s) => (s.kind === "fence" ? s.fenceKind : "prose")), ["prose", "awaiting", "prose"])
  assert.match(segs[2].kind === "prose" ? segs[2].text : "", /```question\nid: settings-store/, "the reference stays where the question machinery reads it")
})

// The 2026-11-11 pullfrog handoff: an email to paste in a three-backtick block inside a three-backtick
// fence. Its own closing line closed the fence early, so the server read no fence and nudged the worker.
test("a fence a code block inside it closed early draws no card", () => {
  const text = "Send it.\n\n```awaiting\nsteps:\n  - Paste the email below\n---\nThe email:\n\n```\nHi Ana,\n```\n\nThanks.\n```"
  assert.equal(hasFence(text), false)
})

// THE YAML KEYS, and this parser IS the server's — one `splitAwaitingFrontmatter` in @frizz/shared, called
// by both. It was two implementations with a comment on each asking the reader to keep them in step, and
// on 2026-08-24 the cutover moved one and not the other: a correct fence parked correctly and rendered its
// own raw frontmatter at the human. These cases pin the shared behaviour from the CLIENT's side.
test("an awaiting fence: the YAML frontmatter parses, and prose stays prose", () => {
  const text = "```awaiting\nWaiting on a named maintainer at a scheduled checkpoint.\nshells: [bzvtnt3ig]\nprs: [owner/repo#12]\ntimers: [tmr_a1b2c3]\n```"
  assert.deepEqual(splitFenceBlocks(text), [
    {
      kind: "fence",
      fenceKind: "awaiting",
      body: "Waiting on a named maintainer at a scheduled checkpoint.",
      hints: [
        { kind: "shell", value: "bzvtnt3ig" },
        { kind: "pr", value: "owner/repo#12" },
        { kind: "timer", value: "tmr_a1b2c3" },
      ],
    },
  ])
})

// CASE-INSENSITIVE on the keys, and a RETIRED key is prose — not a hint under another name. `human:`,
// `ci:` and `session:` went with the 2026-08-15 grammar; the SINGULAR item keys and `reason:` went with
// the 2026-08-24 YAML cutover. A worker still writing any of them must have it fall to the body, where a
// human reads it, rather than silently minting a wait.
test("awaiting keys are case-insensitive, and a retired key is just prose", () => {
  const { hints, body } = parseFenceBody("Shells: [bzvtnt3ig]\nTimers: [tmr_a1b2c3]\nFor: 2h\nprose tail", "awaiting")
  assert.deepEqual(hints, [
    { kind: "shell", value: "bzvtnt3ig" },
    { kind: "timer", value: "tmr_a1b2c3" },
    { kind: "for", value: "2h" },
  ])
  assert.equal(body, "prose tail")

  const legacy = parseFenceBody("human: Alice approves\nci: build 9\nsession: sub-123\nstill here", "awaiting")
  assert.deepEqual(legacy.hints, [], "a deleted kind mints no hint")
  assert.match(legacy.body, /Alice approves/, "…and stays readable in the body")

  // The keys retired by the cutover behave identically — including `reason:`, whose prose is the whole
  // reason the frontmatter could not be YAML until it left.
  const singular = parseFenceBody("shell: bzvtnt3ig\npr: owner/repo#1\nreason: waiting on your merge: the revert", "awaiting")
  assert.deepEqual(singular.hints, [], "a singular item key mints no hint after the cutover")
  assert.match(singular.body, /waiting on your merge: the revert/, "…and its colon cannot break the parse")
})

test("a done fence parks nothing — hint-looking lines stay in the body", () => {
  const { hints, body } = parseFenceBody("all set\npr: owner/repo#7", "done")
  assert.deepEqual(hints, [])
  assert.equal(body, "all set\npr: owner/repo#7")
})

// The one hint a done fence carries (2026-10-13): a leading `title:`, the card's heading. Through the
// same shared splitter the tailer uses, so the card never prints the raw `title:` line the server lifted.
test("a done fence's leading title: is its heading hint, and the ledger is the body", () => {
  const text = "Landed.\n\n```done\ntitle: Resolver cache keyed on the normalized id\n---\n- **Fixed** the lookup.\n```"
  assert.deepEqual(splitFenceBlocks(text), [
    { kind: "prose", text: "Landed.\n\n" },
    { kind: "fence", fenceKind: "done", body: "- **Fixed** the lookup.", hints: [{ kind: "title", value: "Resolver cache keyed on the normalized id" }] },
  ])
  // …and a done fence with a rule and no title is left exactly as written.
  assert.deepEqual(parseFenceBody("Shipped.\n\n---\n\n- Fixed.", "done"), { body: "Shipped.\n\n---\n\n- Fixed.", hints: [] })
})

test("an awaiting fence with no hints → empty hints, whole body prose", () => {
  const segs = splitFenceBlocks("```awaiting\nJust waiting a bit.\n```")
  assert.deepEqual(segs, [{ kind: "fence", fenceKind: "awaiting", body: "Just waiting a bit.", hints: [] }])
})

// ONE SIGNAL PER MESSAGE: the last fence is the card, as it is the server's signal (parseSignalFence, last
// fence wins), and an earlier one's words stay as prose — never its machinery.
test("several fences: only the last is a card, and an earlier one's words stay as prose", () => {
  const text = "```awaiting\nhold\ntimers: [10m]\n```\nlater\n```done\nfinished\n```"
  assert.deepEqual(splitFenceBlocks(text), [
    { kind: "prose", text: "\n\nhold\n\n\nlater\n" },
    { kind: "fence", fenceKind: "done", body: "finished", hints: [] },
  ])
})

// The 2026-11-11 rest that drew a Done card back to back with an Awaiting human card: a ```done ledger and
// then an ```awaiting with steps. The server parked the thread on the steps, so only they are a card.
test("a done ledger followed by an awaiting fence draws one card, the awaiting one", () => {
  const text = [
    "**Fixed**: the drift check passes.",
    "",
    "```done",
    "title: Drift check recognises a deploy's own tokens",
    "---",
    "- **Drift lets through** a deploy's own tokens.",
    "```",
    "",
    "```awaiting",
    "title: Claim colinhacks.frizz.sh from the R menu",
    "steps:",
    "  - Restart Frizz with custom names on",
    "```",
  ].join("\n")
  const segs = splitFenceBlocks(text)
  assert.deepEqual(segs.map((s) => (s.kind === "fence" ? s.fenceKind : "prose")), ["prose", "awaiting"])
  const prose = segs[0].kind === "prose" ? segs[0].text : ""
  assert.match(prose, /\*\*Fixed\*\*: the drift check passes\.\s+- \*\*Drift lets through\*\* a deploy's own tokens\./, "the ledger stays, as the message's own prose")
  assert.doesNotMatch(prose, /```|title:/, "and none of the fence's syntax does")
  assert.equal(hasFence(text), true)
})

test("a ```question fence is NOT a signal fence — left in prose", () => {
  const text = "```question\nWhich default?\nA. one\nB. two\n```"
  assert.deepEqual(splitFenceBlocks(text), [{ kind: "prose", text }])
  assert.equal(hasFence(text), false)
})

test("a plain code fence is left in prose", () => {
  const text = "run this:\n\n```bash\nnpm test\n```"
  assert.deepEqual(splitFenceBlocks(text), [{ kind: "prose", text }])
})

test("unterminated fence degrades to plain prose (no fence segment)", () => {
  const text = "prose\n\n```done\nnever closed…\nstill going"
  const segs = splitFenceBlocks(text)
  assert.equal(segs.length, 1)
  assert.equal(segs[0].kind, "prose")
  assert.equal(segs[0].text, text)
})

test("CRLF line endings are handled", () => {
  const segs = splitFenceBlocks("```awaiting\r\nhold on\r\nshells: [bzvtnt3ig]\r\n```")
  assert.deepEqual(segs, [{ kind: "fence", fenceKind: "awaiting", body: "hold on", hints: [{ kind: "shell", value: "bzvtnt3ig" }] }])
})

test("hasFence detects done and awaiting, ignores question/plain", () => {
  assert.equal(hasFence("```done\nx\n```"), true)
  assert.equal(hasFence("```awaiting\nx\n```"), true)
  assert.equal(hasFence("```question\nx\n```"), false)
  assert.equal(hasFence("no fences here"), false)
})

test("a signal fence QUOTED inside a code fence is prose, not a card", () => {
  // A worker explaining the protocol wraps its sample in a ```` fence; hoisting the sample into a card
  // also orphans the enclosing delimiters, whose unterminated fence swallows the rest of the message.
  const t4 = "`".repeat(4)
  const text = `Write it like this:\n\n${t4}\n\`\`\`done\n- Landed the fix.\n\`\`\`\n${t4}\n\nThat's the whole grammar.`
  assert.deepEqual(splitFenceBlocks(text).map((s) => s.kind), ["prose"])
  assert.equal(hasFence(text), false)
  // …but a real fence after the quoted sample still lands.
  assert.equal(hasFence(`${text}\n\n\`\`\`done\n- Actually landed it.\n\`\`\``), true)
})

test("an empty done body is allowed (body may be '')", () => {
  const segs = splitFenceBlocks("```done\n\n```")
  assert.deepEqual(segs, [{ kind: "fence", fenceKind: "done", body: "", hints: [] }])
})

// THE CLIENT'S SPLIT IS THE TAILER'S — literally the same function since 2026-08-24. The server decides
// whether a fence parks and the client decides how it reads, and a disagreement about where the structure
// ends is a fence that renders one way and behaves another: the class of bug that had `pr-watch:` printing
// at the human while frizz treated the fence as naming nothing, and that the cutover reproduced within the
// hour by moving one parser and not the other.
test("a `---` line ends the frontmatter here too, and the prose survives intact", () => {
  const { hints, body } = parseFenceBody("shells: [bb4sns0ye]\nfor: 20m\n---\nKnown-answer control.\n\n- angular clean\n- puppeteer flagged", "awaiting")
  assert.deepEqual(hints, [{ kind: "shell", value: "bb4sns0ye" }, { kind: "for", value: "20m" }])
  assert.equal(body, "Known-answer control.\n\n- angular clean\n- puppeteer flagged")
})

test("no `---` means the whole fence is frontmatter, and a retired `reason:` falls to the body", () => {
  const { hints, body } = parseFenceBody("shells: [bb4sns0ye]\nfor: 20m\nreason: one line", "awaiting")
  assert.deepEqual(hints, [
    { kind: "shell", value: "bb4sns0ye" },
    { kind: "for", value: "20m" },
  ])
  assert.equal(body, "reason: one line")
})

test("a structural line AFTER the delimiter is prose, so quoting the grammar cannot arm a wait", () => {
  const { hints, body } = parseFenceBody("for: 2h\n---\nI considered `shell: bnope` but it had finished.", "awaiting")
  assert.deepEqual(hints, [{ kind: "for", value: "2h" }])
  assert.match(body, /shell: bnope/)
})

// ---- `title:` — the card's heading, in the worker's own words (2026-08-26) ----
// A SCALAR beside `for:`, not an item: it names nothing frizz can look up, so it never counts toward the
// park (readAwaitingPark ignores it) and a fence carrying only a title still queues. It is capped at
// PARSE time so the hint on the wire is already the string the card draws, and no consumer can render a
// longer one (maintainer 2026-08-26: "let's let the agent specify its own title for these awaiting
// cards … make sure to limit the character count appropriately").
test("an awaiting fence carries a title: hint beside its items", () => {
  const { hints, body } = parseFenceBody("agents: [toolu_01A]\nfor: 2h\ntitle: Three-platform CI run\n---\nThe macOS leg is the flaky one.", "awaiting")
  assert.deepEqual(hints, [
    { kind: "agent", value: "toolu_01A" },
    { kind: "for", value: "2h" },
    { kind: "title", value: "Three-platform CI run" },
  ])
  assert.equal(body, "The macOS leg is the flaky one.", "the title never lands in the prose")
})

// THE CAP IS DEFENSIVE, NOT A FIT. It was 40 until 2026-09-19 — sized to one line on the narrowest
// card — and cut "Spread ask and soundness issue on two TypeScript issues" to "Spread ask and soundness
// issue on…" (maintainer: "We are truncating this title way too aggressively. It should wrap if need
// be."). A heading-length title now survives whole and wraps at the card; only a paragraph is trimmed.
test("a heading-length title survives the parse whole; only a paragraph is trimmed", () => {
  const whole = "Waiting on the three-platform CI run before porting the v2 drivers"
  assert.equal(parseFenceBody(`for: 2h\ntitle: ${whole}`, "awaiting").hints.find((h) => h.kind === "title")?.value, whole)
  const paragraph = "Waiting on the three-platform CI run before porting the v2 drivers, then on the macOS leg which has been flaky for a week, then on the review of the second driver"
  assert.ok(paragraph.length > AWAITING_TITLE_MAX)
  const { hints } = parseFenceBody(`for: 2h\ntitle: ${paragraph}`, "awaiting")
  const title = hints.find((h) => h.kind === "title")!.value
  assert.equal(title, "Waiting on the three-platform CI run before porting the v2 drivers, then on the macOS leg which has been flaky for a…")
  assert.ok(title.length <= AWAITING_TITLE_MAX + 1, "…and never exceeds the cap plus its ellipsis")
  // A worker that hard-wraps its title in the YAML gets ONE line: a heading with a newline in it draws
  // as a broken card rather than as two lines.
  assert.equal(parseFenceBody("title: one\n  two\n  three", "awaiting").hints[0]?.value, "one two three")
})

// THE TITLE IS PROSE, AND PROSE IS NOT YAML. On 2026-09-10 a worker wrote `title: De-slop rewrite of the
// #64172 comment` — naming its PR, as every resting message must — and the card drew "De-slop rewrite of
// the": YAML had read ` #64172 comment` as a comment. A `: ` would have failed the whole document instead,
// and a fence naming a live sub-agent and a PR would have parked nothing. The title is lifted out before
// the YAML parse, so what the worker wrote is what the card draws — items and `for:` still go through YAML.
test("a `#` in the title is the worker's PR number, not a YAML comment", () => {
  const { hints, body } = parseFenceBody("agents: [a314e585bf9f8987a]\nprs: [microsoft/TypeScript#64172]\nfor: 180d\ntitle: De-slop rewrite of the #64172 comment\n---\nWaiting on the rewrite.", "awaiting")
  assert.deepEqual(hints, [
    { kind: "agent", value: "a314e585bf9f8987a" },
    { kind: "pr", value: "microsoft/TypeScript#64172" },
    { kind: "for", value: "180d" },
    { kind: "title", value: "De-slop rewrite of the #64172 comment" },
  ])
  assert.equal(body, "Waiting on the rewrite.")
})

test("a colon or a quote in the title neither fails the frontmatter nor loses the park", () => {
  const colon = parseFenceBody("shells: [bzvtnt3ig]\nfor: 20m\ntitle: Held at CI gate: body fix drafted", "awaiting")
  assert.deepEqual(colon.hints, [
    { kind: "shell", value: "bzvtnt3ig" },
    { kind: "for", value: "20m" },
    { kind: "title", value: "Held at CI gate: body fix drafted" },
  ])
  assert.equal(colon.body, "", "nothing fell to the body")
  const quote = parseFenceBody('title: "Quoted" then more\nfor: 5m', "awaiting")
  assert.deepEqual(quote.hints, [
    { kind: "for", value: "5m" },
    { kind: "title", value: '"Quoted" then more' },
  ])
})

test("a title alone names no wait — it is a heading, not an item", () => {
  const { hints } = parseFenceBody("title: Nightly bench", "awaiting")
  assert.deepEqual(hints, [{ kind: "title", value: "Nightly bench" }])
  assert.equal(isAwaitingItemKind("title"), false, "nothing to look up, so nothing parks (see readAwaitingPark)")
})

// ---- heldHandoffIndex ----

test("the held handoff is the newest steps or questions fence before the cut, wherever the quiet parks fall", () => {
  const say = (text: string) => ({ role: "assistant" as const, text })
  const handoff = say("Ready.\n\n```awaiting\nprs: [acme/app#391]\nfor: 180d\ntitle: Ready, unmerged\nsteps:\n  - Merge it.\n---\nThe merge is yours.\n```")
  const report = say("Where it stands.\n\n```awaiting\nprs: [acme/app#391]\nstatus: needs_input\nfor: 180d\n---\nNothing needed from you.\n```")
  const quiet = say("```awaiting\nprs: [acme/app#391]\nstatus: watching\nfor: 180d\n```")
  const steps = say("```awaiting\ntitle: Approve the sign-in\nsteps:\n  - Approve it.\n```")
  const wake = { role: "user" as const, text: "✅ CI PASSED on acme/app#391" }
  const rested = { role: "assistant" as const, kind: "event" as const, text: "```awaiting\ntitle: quoted\nsteps:\n  - Quoted.\n```" }
  const messages = [handoff, wake, quiet, rested, wake, quiet]
  assert.equal(heldHandoffIndex(messages, 5), 0, "the quiet parks and the event row are passed over")
  assert.equal(heldHandoffIndex([steps, wake, quiet], 2), 0, "a steps: fence alone hands the rest to the human")
  assert.equal(heldHandoffIndex([handoff, wake, steps, wake, quiet], 4), 2, "the newest handoff, as the fold's handoffAt is")
  assert.equal(heldHandoffIndex([handoff, wake, report, wake, quiet], 4), 0, "a plain needs_input report holds nothing, as the fold does not stamp it")
  assert.equal(heldHandoffIndex([report, wake, quiet], 2), -1)
  assert.equal(heldHandoffIndex(messages, 0), -1, "nothing before the cut")
  assert.equal(heldHandoffIndex([say("```md\n" + handoff.text + "\n```"), quiet], 1), -1, "a fence quoted inside a code block is no handoff")
})

// ---- liveRestIndex ----

test("a running turn keeps the last rest live exactly while the work its fence named still runs", () => {
  const say = (text: string, extra: { fenceRefused?: true } = {}) => ({ role: "assistant" as const, text, ...extra })
  const rested = { role: "assistant" as const, kind: "event" as const, boundary: "rest" as const, text: "Agent rested" }
  const human = { role: "user" as const, text: "Can this session end?" }
  const rest = say("Two sweeps are running.\n\n```awaiting\nagents: [a01b2d20b32feab11]\nshells: [bz1]\nstatus: needs_input\nfor: 1h\n```")
  const steps = say("```awaiting\ntitle: Approve the sign-in\nsteps:\n  - Approve it.\n```")
  const pr = say("```awaiting\nprs: [https://github.com/Acme/App/pull/391]\nstatus: watching\nfor: 180d\n```")
  const child = say("```awaiting\nthreads: [/project/acme/thread/fix-the-upload]\nstatus: working\nfor: 2h\n```")
  const agent = (state: string, taskId = "a01b2d20b32feab11") => ({ id: "toolu_1", taskId, label: "Sweep", state })
  const shell = (state: string, taskId = "bz1") => ({ id: "toolu_2", taskId, label: "Landing", state })
  const view = (t: object) => ({ state: "active", subAgents: [], bgShells: [], watches: [], ...t }) as unknown as Parameters<typeof liveRestIndex>[1]
  const prWatch = (target: string, subject?: string) => ({ id: "w1", kind: "github", target, state: "armed", createdAt: "", ...(subject ? { subject } : {}) })

  assert.equal(liveRestIndex([rest, rested, human], view({ subAgents: [agent("running")] })), 0, "a reply does not settle a rest whose named sub-agent still runs")
  assert.equal(liveRestIndex([rest, rested, human, say("Checking.")], view({ subAgents: [agent("running")] })), 0, "nor does the turn's own prose")
  assert.equal(liveRestIndex([rest, rested, human], view({ bgShells: [shell("running")] })), 0, "a named shell still running keeps it")
  assert.equal(liveRestIndex([rest, rested, human], view({ subAgents: [agent("done")], bgShells: [shell("exited")] })), -1, "once the named work is over, the rest settles")
  // Pullfrog on colinhacks/frizz#252: only the work the fence NAMED, by its handle.
  assert.equal(liveRestIndex([rest, rested, human], view({ subAgents: [agent("running", "a99")], bgShells: [shell("running", "other")] })), -1, "another sub-agent or shell running says nothing about this wait")
  assert.equal(liveRestIndex([pr, rested, human], view({ watches: [prWatch("acme/app#391")] })), 0, "a PR named by URL matches its registered watch")
  assert.equal(liveRestIndex([pr, rested, human], view({ watches: [prWatch("acme/app#391", "issue")] })), -1, "an issue watch on the same number is not the PR")
  assert.equal(liveRestIndex([pr, rested, human], view({ watches: [prWatch("acme/app#392")] })), -1, "nor is another PR")
  assert.equal(liveRestIndex([pr, rested, human], view({ state: "archived", watches: [prWatch("acme/app#391")] })), -1, "an archived thread watches nothing")
  // …and a child thread it rests on, by slug, while that child works.
  const kid = (runtime: string) => ({ id: "fix-the-upload", state: "active", runtime }) as never
  assert.equal(liveRestIndex([child, rested, human], view({}), [kid("running")]), 0, "a named child thread still working keeps it")
  assert.equal(liveRestIndex([child, rested, human], view({}), [kid("turn-idle")]), -1, "once the child hands back, it settles")
  // Pullfrog on colinhacks/frizz#252: the rest is the transcript's last finished one.
  const later = [rest, rested, human, say("Done with that, the shell is still landing."), rested, human]
  assert.equal(liveRestIndex(later, view({ bgShells: [shell("running")] })), -1, "a later rest on prose alone settles the older card")
  assert.equal(liveRestIndex([steps, rested, human, rest], view({ subAgents: [agent("running")] })), -1, "a fence the running turn writes waits for that turn's rest")
  assert.equal(liveRestIndex([steps, rested, human], view({ subAgents: [agent("running")] })), -1, "a fence naming no running work settles on the reply")
  assert.equal(liveRestIndex([say(rest.text, { fenceRefused: true }), rested, human], view({ subAgents: [agent("running")] })), -1, "a refused fence holds no wait")
  assert.equal(liveRestIndex([rest, rested, human], undefined), -1)
  // An ACP transcript marks no rest, and a reply cannot be told from a steer into a running turn there
  // (Pullfrog on colinhacks/frizz#252), so with no marker nothing is kept.
  assert.equal(liveRestIndex([rest, human], view({ subAgents: [agent("running")] })), -1, "no rest marker, nothing kept")
  // A commit-form `runs:` wait, across the watcher finding its run (the board's target turns into the run's).
  const run = say("```awaiting\nruns: [acme/app@3f9e2c1d]\nstatus: watching\nfor: 1h\n```")
  const runWatch = (target: string, commit?: string) => ({ id: "w2", kind: "github", subject: "run", target, state: "armed", createdAt: "", ...(commit ? { commit } : {}) })
  const sha = "3f9e2c1d55aa00112233445566778899aabbccdd"
  assert.equal(liveRestIndex([run, rested, human], view({ watches: [runWatch("acme/app@3f9e2c1", `acme/app@${sha}`)] })), 0, "before binding, the registered commit matches the fence's abbreviation")
  assert.equal(liveRestIndex([run, rested, human], view({ watches: [runWatch("acme/app/actions/runs/42", `acme/app@${sha}`)] })), 0, "after binding, the registration still answers to its commit")
  assert.equal(liveRestIndex([run, rested, human], view({ watches: [runWatch("acme/app/actions/runs/43")] })), -1, "a watch registered by run id answers to its run alone, whatever commit it ran on")
  assert.equal(liveRestIndex([run, rested, human], view({ watches: [runWatch("acme/app/actions/runs/42", "acme/app@aaaaaaa11112222")] })), -1, "a registration on another commit does not")
  const collide = say("```awaiting\nruns: [acme/app@3f9e2c1ffff0000]\nstatus: watching\nfor: 1h\n```")
  assert.equal(liveRestIndex([collide, rested, human], view({ watches: [runWatch("acme/app@3f9e2c1", `acme/app@${sha}`)] })), -1, "before binding, another commit sharing the seven displayed characters does not match the full registered one")
})

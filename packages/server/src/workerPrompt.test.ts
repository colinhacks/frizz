import assert from "node:assert/strict"
import test from "node:test"
import { questionFenceBlocks, questionFencesIn, SIGNOFF_NUDGE_MESSAGE_NEEDS_INPUT } from "@frizz/shared"
import { buildWorkerPrompt } from "./workerPrompt.ts"

test("both worker backends receive the gerund activity-caption contract", () => {
  for (const backend of ["claude", "codex"] as const) {
    const prompt = buildWorkerPrompt(backend)
    assert.match(prompt, /starts with an `-ing` verb\*\*, in sentence case/)
    assert.match(prompt, /Reading src\/config\.ts/)
    // The imperative is the form that keeps slipping through, so the contract must name it and show
    // the conversion — and must forbid papering over it with a `Running` prefix.
    assert.match(prompt, /`Find relative links in the README` → `Finding relative links in the README`/)
    assert.match(prompt, /Never prefix a description with `Running`/)
  }
})

// "SEND NOW" ENDS A CLAUDE TURN TO DELIVER A MESSAGE, and the runtime answers the tool call it cut off
// with its stock rejection: "The user doesn't want to proceed with this tool use … STOP what you are
// doing and wait". Frizz cannot change that text, so the contract says what it is. Measured on real
// broker sessions (see CLAUDE_INTERRUPTED_CALL): without the section 4 of 24 workers stopped to ask the
// human how to re-run the call a remark had interrupted, and with it none of 19 did.
test("only Claude's contract explains the tool result an interrupting message leaves behind", () => {
  const claude = buildWorkerPrompt("claude")
  assert.match(claude, /^## When a message cuts a tool call short$/m)
  // The rule is recalled by the text it is about, so it has to quote the runtime's own opening words.
  assert.match(claude, /"The user doesn't want to proceed with this tool use … STOP what you are doing"/)
  assert.match(claude, /Nothing rejected the call — it was cut off part-way — and it is no\s+correction/)
  assert.match(claude, /The message that follows is the whole signal/)
  assert.match(claude, /re-run the call if it is still needed/)
  // No other transport ends a turn for a message: a Codex steer is read at the next step, an ACP one queues.
  for (const backend of ["codex", "acp"] as const) assert.doesNotMatch(buildWorkerPrompt(backend), /cuts a tool call short/)
})

// ONE PLACE FOR WORKTREES. The contract named none until 2026-10-11, and four projects on one machine
// had four conventions, two of them outside the project. The path is also known to the server: the
// board's `.frizz` watcher prunes `worktrees` (board.test.ts pins that list) and repo-files.ts reads a
// worktree's own ignore rules, so a contract that moves the location has to move those with it.
test("every backend sends worktrees to one directory inside the project", () => {
  for (const backend of ["claude", "codex", "acp"] as const) {
    const prompt = buildWorkerPrompt(backend)
    assert.match(prompt, /^## Git worktrees$/m)
    assert.match(prompt, /`git worktree add \.frizz\/worktrees\/<slug> -b <slug>`/)
    assert.match(prompt, /A project that names its own worktree location or command keeps it/)
    assert.match(prompt, /never move or remove one you did not create/)
  }
  // Only Claude Code has tools that create a worktree somewhere else.
  assert.match(buildWorkerPrompt("claude"), /`EnterWorktree` and the Agent tool's\s+`isolation: "worktree"`/)
  assert.doesNotMatch(buildWorkerPrompt("codex"), /EnterWorktree/)
})

// THE CEILING, which is the counterweight to a stop criterion that otherwise only ever says "do not
// stop". Traced 2026-08-17 on `investigate-nubjs-nub-642`: dispatched to TRIAGE an issue and recommend
// what to do, it produced the analysis, asked one design question, got no answer for 36 hours, and then
// — under a Goal telling it that a written-up plan is not an ending and that unanswered calls are its own
// to make — decided the question itself and shipped seven commits, a moved global bin dir, shell-profile
// writing and a docs change. Nothing woke it but its own background completions.
//
// "Keep going" is unbounded by construction: there is always more to do in any repo, so a worker
// forbidden to stop can only stop by widening its remit. Both halves have to be in the contract.
test("the contract bounds the work to the task, not only the stopping", () => {
  for (const backend of ["claude", "codex"] as const) {
    const prompt = buildWorkerPrompt(backend)
    assert.match(prompt, /THE INSTRUCTION IS ALSO THE CEILING/)
    assert.match(prompt, /Work you notice on the way is a FINDING, not a task/)
    // An ANALYSIS job ends with its analysis. Denying that is what turned a triage into a feature branch.
    assert.match(prompt, /the document is the ending/i)
    assert.match(prompt, /Implementing what it proposes is the NEXT job/)
    // …and silence from the human is not a mandate.
    assert.match(prompt, /unanswered question is not permission to build the answer/i)
  }
})

// THE OFFER (2026-11-24; the reasons are beside STOP_CRITERION). The ceiling caps what a worker DOES
// unasked, not what it offers: work it noticed, and the implementation its report proposes, go to the
// human as a question whose yes has this thread do it. The line it replaced sent each one back to the
// human to dispatch as a new thread, a second round-trip per follow-up.
test("a worker offers the natural next step instead of leaving it for the human to dispatch", () => {
  for (const backend of ["claude", "codex", "acp"] as const) {
    const c = buildWorkerPrompt(backend).replace(/\s+/g, " ")
    assert.match(c, /\*\*A THREAD IS MEASURED BY HOW MUCH IT FINISHES PER HUMAN INTERACTION\.\*\*/, backend)
    assert.match(c, /CEILING — ON WHAT YOU DO UNASKED, NEVER ON WHAT YOU OFFER/, backend)
    assert.match(c, /OFFER each, in a ` ```question ` whose recommended option has THIS thread do it, its road hung on that yes\. Offer only what you would recommend; drop the rest\./, backend)
    assert.match(c, /Implementing what it proposes is the NEXT job, not yours unless you were asked, and the first thing you offer/, backend)
    assert.match(c, /2\. \*\*OFFER IT\*\*/, backend)
    assert.doesNotMatch(c, /let the human dispatch it/, backend)
    assert.doesNotMatch(c, /not permission to seek/, backend)
  }
})

// THE WHOLE ROAD (2026-11-10; the reasons are beside STOP_CRITERION). A worker that stops to ask asks for
// every later stop on the way to the finish as well, as `when:` follow-ups, so one reply can carry the
// thread to merge. The guard clause is half the rule: without it, this reads as licence to ask more often.
test("a worker that stops to ask also asks what every later step will need", () => {
  for (const backend of ["claude", "codex", "acp"] as const) {
    const c = buildWorkerPrompt(backend).replace(/\s+/g, " ")
    assert.match(c, /\*\*WHEN YOU STOP TO ASK, ASK FOR THE WHOLE ROAD, NOT THE NEXT STEP\.\*\*/, backend)
    assert.match(c, /how far they want it taken/, backend)
    assert.match(c, /each a `when:` follow-up on the option that leads to it, where one does — so one reply can carry the thread to the finish/, backend)
    // Measured 2026-11-10: without "a call you would make yourself stays yours", a worker turned a fix it
    // had already chosen into a question, to have something to hang the merge follow-up on.
    assert.match(c, /a call you would make yourself stays yours \(say which way you went, and hang nothing on it\), and so does every gate the project's norms or the human's prompt already settle/, backend)
  }
})

// THE QUESTION FENCE (2026-10-13). The contract has taught five things here, and a stale assertion would
// resurrect the wrong one. (1) Until 2026-08-27 a free-form ```question fence was the only way to ask.
// (2) `ask` registered a ROW beside it, and both were taught. (3) 2026-09-11 the free-form fence was
// retired — nothing tracked its answer — and an empty ```question qst_… PLACEMENT marker moved a
// registered card into the prose. (4) 2026-10-05 a later rest had to name every open question under
// `questions:` or withdraw it. (5) 2026-10-13 the maintainer moved registration INTO the message: a
// structured fence with a worker-chosen `id:` registers a row, an `id:`-only fence references one, and
// no rest owes an old question anything. So: every question fence the contract writes must be one the
// shared parser registers, and none of the retired spellings may come back.
test("the contract teaches the structured question fence, and none of the grammars it replaced", () => {
  for (const backend of ["claude", "codex", "acp"] as const) {
    const prompt = buildWorkerPrompt(backend)
    const c = prompt.replace(/\s+/g, " ")
    // Every fence in the contract is one a worker could copy, so every one must READ: seven asks of every
    // kind the examples need, one follow-up, and the reference form.
    const reads = questionFenceBlocks(prompt).map((b) => b.read)
    assert.deepEqual(reads.filter((r) => r.form === "invalid"), [], backend)
    assert.deepEqual(reads.map((r) => r.form), ["ask", "ask", "ask", "ask", "ask", "ask", "ask", "ref"], backend)
    const asked = questionFencesIn(prompt)
    // …and they assemble as one message would: the `when:` follow-up hangs on its parent's option.
    assert.deepEqual(asked.faults, [], backend)
    assert.ok(reads.some((r) => r.form === "ask" && r.spec.secret), `${backend}: the examples show a secret`)
    // A free-text ask is shown too: with a table row and no example, a model asked for a name in prose.
    assert.ok(reads.some((r) => r.form === "ask" && !r.spec.secret && !r.spec.options), `${backend}: the examples show a text question`)
    // And a `multi`: while every option example was a `choice`, a set the human could take any part of
    // came back as a `choice` with a "Both" option (2026-12-11; the measurements are beside QUESTIONS).
    assert.ok(reads.some((r) => r.form === "ask" && r.spec.kind === "multi"), `${backend}: the examples show a multi`)
    // The grammar's moving parts, each taught where a worker reads it.
    assert.match(c, /every value is read VERBATIM to the end of its line/)
    assert.match(c, /Below the `---` is the question's CONTEXT/)
    assert.match(c, /a table, a code block or a diff, a callout, a list, a `<details>` section, a `mermaid` diagram/)
    assert.match(c, /\*\*A CODE BLOCK INSIDE THE QUESTION NEEDS A LONGER OUTER FENCE\*\*, in an option's `detail` and in the context alike/)
    assert.match(prompt, /^````question\n/m)
    assert.match(c, /`when:` naming the option it hangs on/)
    // What real models got wrong against the first wording (2026-10-13; the reasons are beside QUESTIONS):
    // a go-ahead asked in prose, the deciding diff left above the card, a four-backtick opener closed
    // with three (or the reverse), an `awaiting` fence after a question, and a follow-up's label retyped.
    assert.match(c, /ANYTHING YOU NEED BACK BEFORE YOU CAN GO ON IS A QUESTION/)
    assert.match(c, /\*\*WHAT THE HUMAN MUST READ TO CHOOSE GOES INSIDE THE FENCE\*\*/)
    assert.match(c, /open AND close the question with FOUR backticks, the same four on both lines/)
    // The four-backtick example carries a code block in its CONTEXT too — the place three backticks break.
    assert.match(prompt, /^````question\n[\s\S]*?\n---\n[\s\S]*?\n```\n[\s\S]*?\n```\n````$/m)
    assert.match(c, /A QUESTION IS THE HANDBACK, AND THE ONLY FENCE ITS SIGN-OFF NEEDS/)
    assert.match(c, /the text after `=` is that option's `label:` EXACTLY as written/)
    assert.match(c, /in the same message as its parent `choice` or in a later one while the parent is still unanswered/)
    assert.match(c, /\*\*A VALUE ONLY THE HUMAN HOLDS IS `kind: secret`\*\*/)
    assert.match(c, /\*\*ASKING DOES NOT END YOUR TURN\.\*\* A fence in a message you send mid-turn registers the moment that message lands/)
    assert.match(c, /ON A THREAD CARRYING A GOAL, FRIZZ REFUSES THE QUESTION/)
    assert.match(c, /a correction opening `⚠️ Your ```question fence` names the fault/)
    assert.match(c, /`frizzctl unask <id>`/)
    // One gate for both sign-offs: the command is refused, the fence is corrected (scheduler SOURCE 15).
    assert.match(c, /\*\*NO SIGN-OFF AS DONE WHILE ANY QUESTION OF YOURS IS OPEN\*\* — at every rest, whether the question still stands or the human has typed past it/)
    assert.match(c, /`frizzctl done` refuses, naming each open question by its id\. A ` ```done ` fence cannot be refused, so Frizz corrects it instead: one message for that rest, opening `⚠️ Your ```done fence`/)
    assert.doesNotMatch(c, /write no `done` fence beside it/, "the done rule is its own paragraph now, and reaches past the rest that asked")
    // Question QUALITY survives the move intact.
    assert.match(c, /NO "I" AND NO "you" ANYWHERE IN A QUESTION/)
    assert.match(c, /Write the question in the human's OWN vocabulary/)
    assert.match(c, /A GO\/NO-GO gate is not a special kind — it is an ordinary `choice` with two options/)
    assert.match(c, /put the one you would take FIRST and mark it `recommended: true`/)
    // The card is drawn where the fence is written, so prose that restates it draws nothing.
    assert.match(c, /EVERY QUESTION DRAWS ITS OWN CARD WHERE YOU WROTE IT/)
    assert.match(c, /prose that repeats it draws NOTHING, one question is one card/)
    // A question fades when the HUMAN types past it, never because Frizz woke the worker (2026-10-13:
    // a shell finishing took a question out of the queue before the human had seen it).
    assert.match(c, /A QUESTION YOU ASKED STAYS YOUR ASK UNTIL THE HUMAN TYPES TO THIS THREAD/)
    assert.match(c, /A QUESTION STAYS ASKED ACROSS WAKES\. IT FADES ONLY WHEN THE HUMAN TYPES PAST IT/)
    assert.match(c, /the first sign-off after their message settles each question they typed past: one you still need, it names again with its REFERENCE, a ` ```question ` fence carrying its `id:` alone/)
    // A sign-off adds to the one before it (2026-11-16): the board keeps every one since the human's last
    // message in view, so it says only what is new and never names a standing question again; a wake with
    // nothing new gets the fence alone. A question stops mattering, and is withdrawn, the moment it does.
    assert.match(c, /\*\*A SIGN-OFF ADDS TO THE ONE BEFORE IT, AND NEVER REPEATS IT\.\*\*/)
    assert.match(c, /\*\*WRITE THE SIGN-OFF LAST\.\*\*/)
    assert.match(c, /\*\*WOKEN WITH NOTHING NEW, REST ON THE FENCE ALONE\.\*\*/)
    assert.match(c, /\*\*WITHDRAW A QUESTION THE MOMENT IT STOPS MATTERING\.\*\*/)
    assert.match(c, /\*\*THE FIRST SIGN-OFF AFTER THE HUMAN TYPES SETTLES EVERY QUESTION THEY TYPED PAST:\*\*/)
    assert.doesNotMatch(c, /WHOLE HANDOFF|EVERY NEW SIGN-OFF NAMES EVERY OPEN QUESTION|written whole/, backend)
    assert.match(c, /A message that only re-lists question ids, with nothing written around them, is refused/)
    assert.match(c, /A QUESTION YOU ASK IS THAT REST'S SIGN-OFF — REST NORMALLY/)
    // And every retired spelling stays gone: the command, the key, the marker and the per-rest rule.
    assert.doesNotMatch(prompt, /frizzctl (ask|secret)\b/, backend)
    assert.doesNotMatch(prompt, /questions: \[|`questions:`|qst_/, backend)
    assert.doesNotMatch(prompt, /^\s*```question[ \t]+\S/m, backend)
    assert.doesNotMatch(c, /placement marker|PLACE A QUESTION INSIDE YOUR PROSE/i, backend)
    assert.doesNotMatch(c, /SAY WHERE EACH OLD QUESTION STANDS/, backend)
    assert.doesNotMatch(c, /THERE IS NO `question` FENCE ANY MORE|A QUESTION HAS NO FENCE ANY MORE/, backend)
  }
})

// QUESTIONS SIT BESIDE WHAT THEY DECIDE (2026-10-30). Workers piled their fences at the bottom of the
// message (measured beside QUESTIONS in workerPrompt.ts), so the contract shows a whole message that
// interleaves, and that example has to stay one: prose before the first card, prose between every pair,
// and only what holds either way after the last.
test("the contract shows a whole message whose questions sit under the paragraphs they decide", () => {
  for (const backend of ["claude", "codex", "acp"] as const) {
    const prompt = buildWorkerPrompt(backend)
    const c = prompt.replace(/\s+/g, " ")
    assert.match(c, /\*\*EACH FENCE GOES IN YOUR PROSE, DIRECTLY UNDER THE PARAGRAPH IT DECIDES — NEVER STACKED AT THE BOTTOM\.\*\*/, backend)
    assert.match(c, /not three paragraphs and then three fences, and never a "the questions below"/, backend)
    // The signal section, which a worker reads first, says the same in its own place.
    assert.match(c, /A question is not a signal block, and it does not go at the end/, backend)
    assert.match(c, /so a sign-off is not a last line: each fence sits in the prose, under the paragraph it decides/, backend)
    const example = prompt.match(/^````markdown\n([\s\S]*?)\n````$/m)?.[1]
    assert.ok(example, `${backend}: the contract carries the whole-message example`)
    const asks = questionFenceBlocks(example).filter((b) => b.read.form === "ask")
    assert.equal(asks.length, 2, backend)
    assert.notEqual(example.slice(0, asks[0].start).trim(), "", `${backend}: a finding comes before the first card`)
    assert.notEqual(example.slice(asks[0].end, asks[1].start).trim(), "", `${backend}: the second card has its own paragraph`)
    assert.notEqual(example.slice(asks[1].end).trim(), "", `${backend}: what holds either way closes the message`)
    // Its questions are ones a worker could copy, so they read and assemble without a fault.
    assert.deepEqual(questionFencesIn(example).faults, [], backend)
  }
})

// STEPS FOR THE HUMAN (2026-10-03) ride the awaiting fence, and the contract has to route to them at the
// places a worker decides how to hand over — or "what the human must do" stays a sentence in a handoff
// that nothing tracks and nothing wakes on.
test("the contract teaches steps: as the wait on a human's act, and routes to it where a worker hands over", () => {
  for (const backend of ["claude", "codex"] as const) {
    const prompt = buildWorkerPrompt(backend)
    const c = prompt.replace(/\s+/g, " ")
    // Taught by example, in the grammar the parser reads: one `- ` item per step under the key.
    assert.match(prompt, /```awaiting\n {2}title: Approve the npm sign-in so the release can publish\n {2}steps:\n {4}- Open \[the npm sign-in this thread started\]/)
    // Its properties: verbatim, names the human (so no other name and no `for:`), always queues, and its
    // one verb comes back as the human's own reply — anything else is a message of their own.
    assert.match(c, /The `title:` and `steps:` values are the exceptions: frizz reads them verbatim/)
    assert.match(c, /Steps NAME THE HUMAN as the wait, so the fence needs no other name and no `for:`/)
    assert.match(c, /it always puts the thread in their queue/)
    assert.match(c, /anything else they need to tell you — a step that failed, the account they used — comes as that note or a message of their own/)
    assert.doesNotMatch(c, /Couldn't do it/)
    assert.match(c, /\(Two shapes name the human instead: `steps:`, and `status: needs_input` with a `title:` under a finished answer/)
    // Every step is clickable and complete (maintainer 2026-10-08): links to the pages it names, taught
    // by a bad/good pair, and the example fence itself carries a link.
    assert.match(c, /EVERY STEP IS CLICKABLE AND COMPLETE — A STEP THAT MAKES THE HUMAN GO LOOKING IS A BROKEN STEP/)
    assert.match(c, /every page it names is a real Markdown link to that exact page/)
    assert.match(c, /Good: `Open the \[Frizz account audit log\]\(https:\/\/dash\.cloudflare\.com\/<account-id>\/audit-log\)/)
    assert.match(prompt, /steps:\n {4}- Open \[the npm sign-in this thread started\]\(https:\/\/www\.npmjs\.com\/login\?next=\/login\/cli\/9f3c2a71\)[^\n]*\n {4}- /)
    // THE FIRST TEST (maintainer 2026-10-10): a step is only what the worker cannot do itself. It sits
    // AHEAD of clickable-and-complete, and the example fence obeys it — the command is the worker's, run
    // already, and no step tells the human to run one.
    assert.match(c, /THE FIRST TEST OF EVERY STEP: COULD YOU DO IT YOURSELF\? THEN IT IS NOT A STEP — DO IT\./)
    assert.ok(c.indexOf("THE FIRST TEST OF EVERY STEP") < c.indexOf("EVERY STEP IS CLICKABLE AND COMPLETE"), "the residue test comes first")
    assert.match(c, /A step is only what needs the human's BODY or the human's IDENTITY/)
    assert.match(c, /do everything up to the first one, hand over only that, and do what follows yourself when their reply wakes you/)
    assert.match(c, /`npm login --auth-type=web` is running in this thread and waiting on that approval/)
    assert.doesNotMatch(prompt, /steps:\n(?: {4}- [^\n]*\n)*? {4}- Run `npm login/)
    assert.match(c, /FRIZZ KEEPS ONE TO-DO LIST FOR THE HUMAN PER THREAD, AND EVERY `steps:` LANDS ON IT/)
    assert.match(c, /an unticked step your newest `steps:` leaves out drops off the list, so each `steps:` names everything still owed/)
    assert.match(c, /What they tick and send comes back to you as their reply, `Done 2 of 3:` over a `- \[x\]` \/ `- \[ \]` checklist \(`Done 3 of 3:` when every box is ticked\), and an unticked step has NOT happened\. A bare `Done` they type means every step is done\./)
    // A decision is still a question; an act is steps — at every place the two used to blur.
    assert.match(c, /A DECISION you need from them is a question, never an `awaiting` fence/)
    assert.match(c, /WAITING ON ONE TO ACT IS `steps:`/)
    assert.match(c, /Once nothing is left to DECIDE and only the human's act remains, the steps go to them under `steps:`/)
    assert.match(c, /Something the human must DO \("re-pull before you restart"\) is not a dangling idea either: hand it to them under `steps:`/)
    assert.doesNotMatch(c, /that is the handoff, and it belongs in the prose/)
    // And the registered first cut is gone from the contract entirely.
    assert.doesNotMatch(c, /mcp__frizz__instruct|\buninstruct\b/)
  }
})

// COMMAND WATCHES ARE FOR CLAUDE AND ANTIGRAVITY (2026-10-11; Antigravity 2026-12-10). The server refuses
// every Codex, OpenCode and ACP thread one (command-watch.ts `commandWatchRefusal`), so only those two
// contracts may teach the key, the week-long ceiling and the route to it; anywhere else each mention is a
// refused call per wait. Claude's must also say why a polling shell is the wrong wait, and where the loop
// goes when Frizz refuses.
test("a Claude thread that starts in auto is told to use a background shell, in words a later switch cannot make false", () => {
  const claude = buildWorkerPrompt("claude")
  assert.doesNotMatch(claude, /monitor add|--persistent|monitors:|cmw_/)
  assert.match(claude, /a polling loop in a background shell that exits once it holds/)
  assert.match(claude, /refused unless this thread is in\s+`bypassPermissions` mode, and it did not start in that mode/)
  assert.doesNotMatch(claude, /\{\{FRIZZ_/)
})

test("only a bypass Claude contract teaches monitors, and it routes outside-condition waits to them", () => {
  const claude = buildWorkerPrompt("claude", { commandWatches: true })
  assert.match(claude, /`monitors:` — monitors you REGISTERED with `frizzctl monitor add`/)
  assert.match(claude, /`monitors:` with nothing but those, where it runs to a week/)
  assert.match(claude, /`frizzctl monitor add "<check that exits 0 once it holds>" --description "<what>" --every 5m --for 6h`/)
  assert.match(claude, /Not a polling loop in a background shell/)
  assert.match(claude, /can never be hibernated/)
  assert.match(claude, /Only when Frizz REFUSES it[\s\S]{0,140}does the loop go in a background shell/)
  for (const backend of ["codex", "acp", "opencode"] as const) {
    const prompt = buildWorkerPrompt(backend, { commandWatches: true })
    assert.doesNotMatch(prompt, /frizzctl monitor|monitors:|cmw_/, backend)
    assert.doesNotMatch(prompt, /\{\{FRIZZ_/, backend)
    assert.match(prompt, /where it runs to a year\.\n/, backend)
    // The automated waits end at the run watcher (2026-11-27), with no monitor clause after it.
    assert.match(prompt, /`frizzctl watch-run`\.\n    For anything else stay ACTIVE/, backend)
  }
})

// Antigravity's variant is the ACP prose with its own harness section. Each line pinned here states
// something measured on the real CLI that a worker would otherwise get wrong (plans/antigravity-backend.md).
test("an Antigravity contract names its own tools, the Auto sandbox, and the turns it starts itself", () => {
  const prompt = buildWorkerPrompt("antigravity")
  assert.doesNotMatch(prompt, /\{\{FRIZZ_/)
  assert.match(prompt, /You are an Antigravity session \(`agy`\) that Frizz drives over the Agent Client Protocol/)
  assert.match(prompt, /run it\nwith `run_command`, exactly as written/)
  assert.match(prompt, /a plain `frizzctl` call is\napproved for you/)
  assert.match(prompt, /\*\*IN AUTO MODE YOUR SHELL IS SANDBOXED AND CANNOT REACH FRIZZ\.\*\*/)
  assert.match(prompt, /Do not retry it and\ndo not work around the sandbox/)
  assert.match(prompt, /`ask_question` reaches them\ntoo, as a card, but it holds your turn open/)
  assert.match(prompt, /A sub-agent runs in the BACKGROUND: the call returns at once/)
  assert.match(prompt, /never write one on an `agents:` or `shells:` line/)
  assert.match(prompt, /A message the human sends while you are working joins the turn you are in/)
  assert.match(prompt, /## Turns you start yourself/)
  // It is not told what only another harness does: a Claude interrupt, an MCP tool list. Nor, outside
  // Bypass, a monitor (the next test).
  assert.doesNotMatch(prompt, /cuts a tool call short/)
  assert.doesNotMatch(prompt, /frizzctl monitor|monitors:/)
  for (const other of ["claude", "codex", "acp", "opencode"] as const) {
    assert.doesNotMatch(buildWorkerPrompt(other), /You are an Antigravity session|run_command/, other)
    assert.match(buildWorkerPrompt(other), /--backend claude\|codex\|antigravity\|opencode\|acp/, other)
    assert.match(buildWorkerPrompt(other), /`frizzctl models`/, other)
  }
})

// An Antigravity thread in Bypass may register one too (`agy acp --dangerously-skip-permissions` has no
// sandbox and no permission check). Its gate is the mode alone, so its key names no Claude Code sandbox,
// and its harness section routes an outside-condition wait to a monitor rather than a polling command,
// which would keep the thread from hibernating. Any other mode is told nothing of monitors.
test("only a bypass Antigravity contract teaches monitors, gated on the mode alone", () => {
  const prompt = buildWorkerPrompt("antigravity", { commandWatches: true })
  assert.doesNotMatch(prompt, /\{\{FRIZZ_/)
  assert.match(prompt, /`monitors:` — monitors you REGISTERED with `frizzctl monitor add`/)
  assert.match(prompt, /prints\. Only in `bypassPermissions` mode; Frizz refuses it otherwise\./)
  assert.match(prompt, /`monitors:` with nothing but those, where it runs to a week/)
  assert.match(prompt, /`frizzctl watch-run`;\n    for anything else a shell command can check/)
  assert.match(prompt, /`frizzctl monitor add "<check that exits 0 once it holds>" --description "<what>" --every 5m --for 6h`/)
  assert.match(prompt, /`frizzctl monitor add "<script printing one line per occurrence>" --persistent/)
  assert.match(prompt, /can never be hibernated, while the server-run check holds nothing/)
  // It sits in the harness section, after the timer rule for a rest on a sub-agent or command.
  assert.match(prompt, /cancel the timer then\.\n\nTo wait on an OUTSIDE condition/)
  assert.doesNotMatch(prompt, /Claude Code's sandbox/)

  const plain = buildWorkerPrompt("antigravity")
  assert.doesNotMatch(plain, /\{\{FRIZZ_/)
  assert.doesNotMatch(plain, /frizzctl monitor|monitors:|cmw_/)
  assert.match(plain, /cancel the timer then\.\n\n## Follow-ups arrive inside your turn/)
  // Teaching Antigravity changed nothing in Claude's: the bypass Claude key still names its sandbox.
  assert.match(buildWorkerPrompt("claude", { commandWatches: true }), /Only in `bypassPermissions` mode with Claude Code's sandbox off/)
})

// THE SIGN-OFF REMINDER RESTATES WHERE A REST GOES, AND IT MUST SAY WHAT THE CONTRACT SAYS (2026-11-29,
// colinhacks/frizz#92). Both are written by hand, in two packages: the contract's `needs_input` bullet and
// the reminder's (@frizz/shared signoffNudgeAwaitingLines). One rewrite of the PR changed the rule in the
// reminder alone and every test stayed green, since each copy was pinned only to itself. Each rule here is
// checked in both, so a change to one copy fails until the other agrees.
const WHERE_A_REST_GOES = [
  "status: needs_input title: ",
  "even in a discussion, a decision belongs in a ` ```question ` fence",
  "routine progress while your own sub-agents or shells keep working",
  "in the transcript without queuing the thread",
]
test("the sign-off reminder states the contract's rules for where a rest goes", () => {
  const flat = (s: string) => s.replace(/\s+/g, " ").toLowerCase()
  const reminder = flat(SIGNOFF_NUDGE_MESSAGE_NEEDS_INPUT)
  for (const rule of WHERE_A_REST_GOES) {
    assert.ok(reminder.includes(rule), `the reminder says "${rule}"`)
    for (const kind of ["claude", "codex", "acp", "opencode", "antigravity"] as const) assert.ok(flat(buildWorkerPrompt(kind)).includes(rule), `the ${kind} contract says "${rule}"`)
  }
})

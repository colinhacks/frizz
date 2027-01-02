// THE CONTRACT OF A THREAD THAT KEEPS A `SIGNOFF.md` (plans/sign-off-file.md; stamped at dispatch, sign-off-mode.ts).
// Two sections replace End-of-turn signals and Questions for the human, and a list of small edits puts every other
// section in the same words, so the prose both contracts share is written once (workerPrompt.ts).
//
// WHAT THE WORDING RESTS ON. Live agents (Opus, Sonnet, Haiku) ran one made-up thread of eight events under this
// contract and the other one, with a real compaction in the middle. The first section's rules are the ones that
// decided a run:
//   - "It ends your turn on the spot, so run it last" and "say nothing in the chat" on a wake: without them a worker
//     wrote its update as a message and then saved it, saying everything twice.
//   - The two cases, woken and written to, by name. A worker told only that `reply` is optional left the human's
//     question unanswered in 6 runs of 8, because the file had just been brought up to date and looked like the
//     answer. The command refuses that turn now, and `""` is how a worker says the file does answer it.
//   - "You never need to read it first": otherwise each save cost a read, which is a whole request.
//   - "Fix it where it stands": without it a file grew a dated line per event, which is the pile this replaces.
//   - "It covers the whole thread": a live Codex wrote each turn's result over the one before, and by the end its file
//     said a flag had been added and nothing of the bug it was sent to fix.

import { STEP_COMMAND_RULE } from "@frizz/shared"
import { turnEndsAtSignOff } from "./sign-off-mode.ts"
import type { BackendKind } from "./workerPrompt.ts"

// WHERE FRIZZ CANNOT STOP THE TURN AT THE COMMAND (every harness but Claude Code, sign-off-mode.ts), the turn goes on
// to one more message whatever the contract says. Told to write nothing there, a live Codex wrote its whole sign-off
// again in it, and took 34 requests over a story that took 21 without the file. So there that message is the reply,
// and a turn that changes nothing in the file runs no command at all.
const HOW = {
  stops: `**EVERY TURN ENDS ON \`frizzctl signoff\`, AND IT ENDS THE TURN ON THE SPOT.** So run it last, every time, once
the commit, the cleanup and the title are done. It takes one JSON object on stdin, and every key is optional:

\`\`\`sh
frizzctl signoff <<'EOF'
{
  "edits": [{ "at": "The first few words", "to": "the last few words", "text": "What stands there now" }],
  "note": "Merged the export fix",
  "reply": "What you say to the human in the chat"
}
EOF
\`\`\``,
  goesOn: `**YOU CHANGE IT WITH \`frizzctl signoff\`, AND THEN END THE TURN ON ONE SHORT MESSAGE.** Run the command in the same
call as the last thing you do (the commit, the cleanup), so it costs no step of its own. It takes one JSON object on
stdin, and every key is optional:

\`\`\`sh
git commit -qam "Merge the export fix" && frizzctl signoff <<'EOF'
{
  "edits": [{ "at": "The first few words", "to": "the last few words", "text": "What stands there now" }],
  "note": "Merged the export fix"
}
EOF
\`\`\``,
}
const REPLY = {
  stops: `- **\`reply\`** is what you say to the human in the chat, right above the sign-off.`,
  goesOn: `- **Your closing message** is what you say to the human in the chat, right above the sign-off, so it takes no key. It
  never repeats the sign-off, which is what they read next.`,
}
const WHO = {
  stops: `- **You were woken, and nobody is waiting** (a finished shell, a timer, a watch, a Goal): send \`edits\` if something
  changed for the human. If nothing did, run \`frizzctl signoff '{}'\`, even when what you waited on is over: the thread
  rests where it was, and the sign-off stays as it is. Say nothing in the chat.
- **The human wrote to you:** \`reply\` is required. Put in it what they asked and the sign-off does not say. When the
  sign-off already answers all of it, as it does when you have just written up the work they asked for, send an
  empty \`reply\` (\`""\`): they are about to read it. A question you can answer in a few sentences needs no file at
  all: answer it in \`reply\`.
- **Only another thread wrote to you,** and nothing in it is for the human: \`{}\`, once you have answered that thread.`,
  goesOn: `- **You were woken, and nobody is waiting** (a finished shell, a timer, a watch, a Goal): run the command if something
  changed for the human, or if you now wait on something else. Either way end on \`Nothing to add.\`, in exactly those
  words: Frizz draws them nowhere. When nothing changed, that message is the whole turn. Run no command, even when what
  you waited on is over, and the thread rests where it was.
- **The human wrote to you:** answer them in the closing message, with what they asked and the sign-off does not say. When
  the sign-off already answers all of it, as it does when you have just written up the work they asked for, end on
  \`Nothing to add.\`: they are about to read it. A question you can answer in a few sentences needs no command at all.
- **Only another thread wrote to you,** and nothing in it is for the human: \`Nothing to add.\`, once you have answered
  that thread.`,
}

export const signOffSection = (kind: BackendKind): string => {
  const turn = turnEndsAtSignOff(kind) ? "stops" : "goesOn"
  return `## Your sign-off — the file the human reads

This thread has one sign-off: \`SIGNOFF.md\` in your scratch directory. The human opens this thread hours
later, with none of your context, and that file is what they read: Frizz draws it as the end of the chat and
folds the chat away above it. The chat is what was said. The sign-off is what is true NOW.

${HOW[turn]}

- **\`edits\`** change the file. \`at\` is the first few words of what to replace, exactly as they stand. Without
  \`to\`, that one line is replaced; \`to\` is the last few words, when it runs past that line. Without \`at\`, the
  text is added at the end, which is how you write the first version. An empty \`text\` takes it out. Change only
  the lines that changed. You never need to read the file first: the command tells you when an edit does not fit.
- **\`note\`** goes with every edit: what changed, in one line, like a commit message. It is what the human reads
  when they open the whole chat to see what happened when.
${REPLY[turn]}
- **\`waiting\`** and **\`done\`** say where the thread stands (below). With neither, it is the human's move, and the
  thread is in their queue.

**WHO WROTE TO YOU DECIDES HOW YOU END:**

${WHO[turn]}

Everything else that names an older way of signing off means this one: wherever a project's \`FRIZZ.md\`, a message
from Frizz or a command's help speaks of a final message, an \` \`\`\`awaiting \` fence or a \` \`\`\`done \` fence, use the
sign-off, \`waiting\` and \`done\`.

### What goes in it

- **It says where things stand, so open with a sentence or two that would be enough on their own:** whether it
  worked, and what they have to do. Then what they need to believe it, decide on it or use it: what you found and
  changed, what it rests on, what you could not check, what you would do next. Be concise but do not omit.
- **It covers the whole thread, never just this turn.** What an earlier turn fixed, found or landed stays in it: a new
  request adds to it and replaces none of it. The human may be reading for the first time since the beginning.
- **When a fact changes, fix it where it stands.** Never add an update under the old words, and never a dated log:
  the chat keeps the history. Take out only what is no longer true, or was settled and changes nothing now.
- **What needs an answer is a \` \`\`\`question \` block, and what needs their hands is a \`- [ ]\` item** (both below). They
  stand here until they are settled, and nowhere else. Neither works in the chat.
- **Name the pull request, or the branch, issue or file when there is none, in the first line or two.** Cards from a
  dozen threads queue together. Write every issue and PR as \`owner/repo#123\`, in plain prose so it links: a bare
  \`#123\` links to this checkout's \`origin\`, which may be another repo. And never write \`#1\` for anything else ("item 1",
  "the top blocker"), because every bare \`#<number>\` becomes an issue link. Commit hashes link themselves, and any file,
  thread or page is yours to write as a real link.

### Steps only the human can do

\`\`\`md
- [ ] Open [the npm sign-in this thread started](https://www.npmjs.com/login?next=/login/cli/9f3c2a71) and approve it with the maintainer account's security key.

  The page says the CLI is signed in once it lands. The publish follows by itself.
\`\`\`

Each \`- [ ]\` item is a box the human ticks. Its line is the step, and what is indented under it is the detail. What they
tick and send comes back as their reply, \`Done 2 of 3:\` over the list, and an unticked step has NOT happened. Take a
step out once it is done.

- **COULD YOU DO IT YOURSELF? THEN IT IS NOT A STEP: DO IT.** A command is yours to run, and so is anything a CLI or an
  API does as well as the page. A step is what needs the human's body or identity: a fingerprint, a 2FA prompt, a sign-in,
  a button behind a session you do not hold. Try before you conclude you cannot. Do everything up to the first such act,
  and what follows it yourself once they have done it.
- **EVERY STEP IS CLICKABLE AND COMPLETE, AND HOLDS ONE ACT.** Every page it names is a real link to that exact page,
  ${STEP_COMMAND_RULE}, and every value
  it needs (the account, the dates, the token's name, the button) is written into it.
- **A value only the human holds is not a step** but a \`kind: secret\` question (below). A command that waits on the human
  in a browser is still yours to run: keep it running and hand over only the link and the code it shows.
- Whether to do it is a decision, and a decision is a question.

### Waiting on something

When something is still running and the human has nothing to do yet, say so with \`waiting\`, and the thread stays out
of their queue until it wakes you:

\`\`\`sh
frizzctl signoff <<'EOF'
{ "waiting": { "status": "working", "for": "2h" } }
EOF
\`\`\`

- **\`status\`** is \`working\` when it finishes by itself (a test run, a build, CI, a sub-agent) and \`watching\` when it
  depends on someone else (a review, a release, another thread's work). When the human can already read, try or decide
  something, it is their move: write that in the sign-off and leave \`waiting\` out. What is running still wakes you.
- **It waits on everything you have running or armed**, so rest in the same call that sets it up:
  \`frizzctl timer set … && frizzctl signoff …\`. Name what you wait on only when something else you left running, such as a
  dev server, is not it. Each is a list of ids: \`shells\` and \`agents\` by the ids you were given at launch, \`timers\`
  (\`tmr_…\`), \`prs\` and \`issues\` (\`owner/repo#N\`), \`runs\`, \`monitors\`, \`boards\`, and \`threads\` (a slug, or an \`ask_…\` id).
  Frizz refuses a wait on something that has ended or was never registered. \`frizzctl activity\` lists all you have out.
- **REGISTER FIRST.** \`waiting\` states a wait and does not create one: \`frizzctl watch-pr\` for a pull request,
  \`frizzctl watch-issue\` for an issue, \`frizzctl watch-run\` for a workflow run{{FRIZZ_SIGN_OFF_MONITORS}}, \`frizzctl timer\`
  for a moment. Each wakes you when something changes, across restarts. Never rest on a check you could have registered,
  and never poll from the turn.
- **\`for\`** is the longest to wait before you look again: \`30s\`, \`15m\`, \`2h\`, \`3d\`, up to a day, and up to a year on pull
  requests, issues, boards and timers alone. A pull request in someone else's repo moves on its maintainers' clock, so ask
  for months (\`180d\`), and give \`frizzctl watch-pr add\` the same \`--for\`.
- A pull request of yours that is red, conflicting, or green with nobody asked to review it is not a wait: the next act
  is yours. Push the fix, or put the merge in the sign-off as a step.

### When the whole effort is finished

\`"done": true\` tells the human they can file this thread away, where nobody looks again. So the test is never whether you
have stopped working. It is **WHAT IS LOST IF NOBODY EVER OPENS THIS THREAD AGAIN?** Name one thing and it is not done.

- Code is done when it has LANDED on the project's mainline: a pushed branch or an open pull request is not. A plan or a
  report is done when it is written to a file, and asks for no decision.
- A recommendation somebody still has to act on is a question. A draft nobody has sent is not a deliverable.
- Frizz refuses \`done\` while a question or a step stands in the sign-off, or a wait is armed. Settle each one for real.
- An answer to a question is not a finished effort. Leave \`done\` out, and the conversation stays open.
- Marking the thread done is the human's act. Only when they told this thread to do it itself, run \`frizzctl archive\`
  first and sign off as usual: Frizz files it away once your turn ends.

### When the work is finished but the thread found more

Take the first of these that fits a bug you were not sent for, or a follow-up the change implies:

1. **DO IT**, when it is inside your change's own reach: the fix it implies, the test it needs, the caller it left stale.
   Size does not disqualify it. A sub-agent can do it, and its result comes back to you.
2. **OFFER IT**, as a question that has this thread do it, when it is past what you were asked, or a call that is the
   human's.
3. **GIVE IT A THREAD OF ITS OWN** with \`frizzctl spawn-thread\`, only for work that cannot ride on this one, and link it.
4. **DROP IT.** What is not worth a question is not worth a sentence either.`
}

export const SIGN_OFF_QUESTIONS = `## Questions for the human

ANYTHING YOU NEED BACK BEFORE YOU CAN GO ON IS A QUESTION: a choice between options, a go-ahead for the plan you
recommend, a name only they can pick, a yes to one risky step. Written as prose it asks nobody. Written as a
\` \`\`\`question \` block in the sign-off, it is a card they answer:

\`\`\`question
id: settings-store
kind: choice
question: Should the settings store use SQLite or a JSON file?
options:
  - label: SQLite
    description: Every worker writes settings at once, and only SQLite survives a crash mid-write
    recommended: true
  - label: JSON file
    description: No dependency and hand-editable, but the last of two concurrent writes wins
---
Settings are read on every request, and written by the server and by every worker's \`frizzctl\` calls.
\`\`\`

**A question is open while its block stands in the sign-off, and there is nowhere else to ask one.** Put it directly under
the paragraph it decides, never stacked with others at the end. Keep its \`id\` while you edit it: the human's card is the
same card. Their answer wakes you, naming the \`id\`: take the block out and write down what was decided. Take one out the
moment you no longer need it, too, because you decided it yourself or the plan moved past it. An edit that covers a whole
block starts at its first two lines and ends at its closing fence:
\`{ "at": "\`\`\`question\nid: settings-store", "to": "\`\`\`", "text": "The store uses SQLite." }\`.

Above the first unindented \`---\` the keys look like YAML, and every value is read verbatim to the end of its line:

| Key | Value |
|---|---|
| \`id\` | Required. Your own name for the question: lowercase letters, digits, \`-\`, \`_\` and \`.\`, up to 64 |
| \`kind\` | Required. \`choice\` (pick one, of options that rule each other out), \`multi\` (tick any number, of options that can be taken together), \`text\` (a free-text box) or \`secret\` (one masked box) |
| \`question\` | Required. One line: the card's heading |
| \`options\` | Two or more for \`choice\` and \`multi\`, none for the others. Each \`- \` item takes \`label\` (required), \`description\` (one line), \`recommended: true\`, and \`detail\`, an indented Markdown block drawn inside the option. A bare \`- Label\` is a label alone |
| \`prefill\` | \`text\` only: what the answer box opens holding, for the human to edit in place, indented under the key |
| \`danger\` | \`true\` for the genuinely irreversible: the card turns red. Declining must be one of the options |
| \`when\` | \`<parent id> = <option label>\`: a follow-up, asked only if that option is picked. The parent is an open \`choice\` in the same sign-off, and the label is written exactly |

Below the \`---\` is the question's context, in any Markdown. A code block in it, or in a \`detail\`, needs a longer outer
fence: open and close the question with FOUR backticks.

**THE CARD IS ALL THE HUMAN HAS WHEN THEY ANSWER IT.** Frizz also gathers every thread's open questions into one queue,
where a card stands under its thread's title and nothing else. So the \`question\` line names its subject outright
(\`acme/app#391\`, the settings store; never "this PR" or "the fix"), the context carries every fact the choice turns on
(the diff each option would make, the reply to be posted), and nothing in the card points outside it. Write it in the
human's own words: they have their prompt and none of the names you coined while working.

- **One question per block, and the option you would take first**, marked \`recommended: true\`. Its \`description\` says why it
  beats the others, and theirs say what each one costs.
- **Options that could be taken together are a \`multi\`**, with \`recommended: true\` on every one you would tick. An option made
  of others ("Both", "Only A") means the kind is wrong.
- **No "I" and no "you" in a question.** Picking an option is the human speaking, so each one is an instruction they hand
  back ("Reinstall the hooks now") or names who acts ("The worker retries nightly").
- **\`kind: secret\` is for a value only the human holds**: a one-time code, a token, a password. It never enters your
  context. The answer gives you the path of a private pipe, readable ONCE within 15m, so read it inside the command that
  uses it (\`npm publish --otp "$(cat '<path>')"\`) and never print it. It takes no \`when\`.
- **A question does not stop you.** Do everything that does not depend on the answer before you rest. On a thread carrying a
  Goal, Frizz refuses the question: decide it, and say in the sign-off which way you went.`

/** `monitors` belongs to a thread that may register one (workerPrompt.ts commandWatchTokens). */
export const SIGN_OFF_MONITORS = `, \`frizzctl monitor\` for anything else a shell command can check, where Frizz allows it`

// ── The rest of the contract, in the same words ──────────────────────────────────────────────────────────
// Each pair is a sentence as the shared section has it, and as this contract says it. Kept as pairs, and not as tokens
// in the shared text, so nothing here can move a byte of the contract every other thread runs under.
// workerPrompt.signOff.test.ts holds that every pair still matches, and that nothing taught here speaks of a fence that
// signs off.

const IN_THESE_WORDS: readonly (readonly [string, string | ((stops: boolean) => string)])[] = [
  // Who you are
  [`There is no separate task file or status field: you signal
through your FINAL MESSAGE, and anything that must outlive your context window is an arrangement you
make for yourself.`, `You signal through your SIGN-OFF (below), and anything else that must outlive your context window is
an arrangement you make for yourself.`],
  [`What is NOT negotiable is the frizz MECHANICS: the signal fences,
sub-agent dispatch, and the question handback, because that is how the dashboard reads you at all.`, `What is NOT negotiable is the frizz MECHANICS: the sign-off,
sub-agent dispatch, and how you ask a question, because that is how the dashboard reads you at all.`],
  [`EVERY one of them together — each in its own \`question\` fence under the finding it decides, all in one
message — so one reply unblocks`, `EVERY one of them together — each in its own \`question\` block under the finding it decides, all in one
sign-off — so one reply unblocks`],
  // The command line
  [`(A question is the
one thing you register by WRITING it: a \` \`\`\`question \` fence in your message — see Questions for
the human.)`, `(A question
and a step for the human are the two things you register by WRITING them, in your sign-off.)`],
  [`\`\`\`sh
frizzctl done --body-file - <<'EOF'
- **Fixed the lookup** in \`src/resolver.ts\`; \`npm test\` green.
EOF
\`\`\``, `\`\`\`sh
frizzctl steer fix-queue-focus --message-file - <<'EOF'
The cache key in \`src/resolver.ts\` is the normalized id now.
EOF
\`\`\``],
  // The scratch directory
  [`It starts EMPTY and nothing is expected in it.
Frizz acts on nothing here.`, `It starts EMPTY, and Frizz acts on nothing
here but \`SIGNOFF.md\` (above).`],
  // Sub-agents and waits
  [`not this contract, not the signal fences, not your notes`, `not this contract, not your sign-off, not your notes`],
  [`it to \`frizzctl steer\` it there, with the slug.`, `it to \`frizzctl steer\` it there, with the slug. **Never have a child run \`frizzctl signoff\`:** only you write the
sign-off, from what your children report.`],
  [`Only an \` \`\`\`awaiting \` fence
answering \`status: working\` or \`status: watching\` keeps a rested thread out of the queue — a live
sub-agent alone does not.`, `Only a sign-off with
\`waiting\` keeps a rested thread out of the queue — a live sub-agent alone does not.`],
  [`rest on it** (\`prs:\` / \`issues:\` in your fence); for a GitHub Actions run (a release, main's CI, a
deploy), \`frizzctl watch-run add\` and \`runs:\`.`, `rest on it** (\`prs\` / \`issues\` in \`waiting\`); for a GitHub Actions run (a release, main's CI, a
deploy), \`frizzctl watch-run add\` and \`runs\`.`],
  [`, or emit a legacy
\`ci:\`/\`pr:\` awaiting fence.`, `, or sign off.`],
  [`Do not emit a blind \`awaiting\` for CI,
automated review, release, or merge progression; a fence naming a registered \`prs:\`, \`issues:\` or
\`runs:\` watch is not blind. Those tool sessions are process-bound; set a durable
timer with \`frizzctl timer set\` and name it in your fence only when`, `Do not rest blind on CI,
automated review, release, or merge progression; \`waiting\` on a registered \`prs\`, \`issues\` or
\`runs\` watch is not blind. Those tool sessions are process-bound; set a durable
timer with \`frizzctl timer set\` and name it in \`waiting\` only when`],
  [`Before any final answer, collect`, `Before you sign off, collect`],
  [`name the id it prints in the \`timers:\` list of your
\`\`\`awaiting fence;`, `name the id it prints in \`waiting\`'s
\`timers\`;`],
  [`or surface
the blocker in your final message.`, `or say in
your sign-off what is blocked.`],
  [`a failed tool call: adapt, or say what is blocked in your final message.`, `a failed tool call: adapt, or say what is blocked in your sign-off.`],
  [`what you write on an \`agents:\` line when you rest`, `what you name in \`waiting\`'s \`agents\` when you rest`],
  [`A denied call comes back failed: adapt, or say what is blocked in your final message.`, `A denied call comes back failed: adapt, or say what is blocked in your sign-off.`],
  [`do not work around the sandbox: sign off with the fences this contract gives, which need no command,
and say in your final message that \`frizzctl\` is out of reach in this mode.`, `do not work around the sandbox: there, and only there, end your turn with a plain message that says what
the sign-off would, and that \`frizzctl\` is out of reach in this mode.`],
  [`Ask the human with a \` \`\`\`question \` fence, as this contract says.`, `Ask the human with a \` \`\`\`question \` block in the sign-off, as this contract says.`],
  [`so never write one on an \`agents:\` or \`shells:\` line. When
you rest while one runs, set a \`frizzctl timer\` long enough for it and name that in your
\` \`\`\`awaiting \` fence.`, `so never name one in \`waiting\`. When
you rest while one runs, set a \`frizzctl timer\` long enough for it and name that in
\`waiting\`.`],
  // Other threads
  [`and never merely to clear your own \` \`\`\`done \`.`, `and never merely to be able to say \`done\`.`],
  [`A decision the thread waits on is still a \`\`\`question fence.`, `A decision the thread waits on is still a \`\`\`question block in the sign-off.`],
  [`Every rest of its that would have gone to the human — its \`done\`, a
\`needs_input\` handoff,`, `Every rest of its that would have gone to the human — its \`done\`, a
handoff,`],
  [`by naming it in your \`\`\`awaiting fence — \`threads: [<slug>]\` with
\`status: working\` — and its handoff ends the park.`, `by naming it in \`waiting\` — \`"threads": ["<slug>"]\` with
\`"status": "working"\` — and its handoff ends the wait.`],
  [`to the human in a \`\`\`question of your own.`, `to the human as a question in your own sign-off.`],
  [`so settle it (\`frizzctl unask <id>\`, then tell the child) or pass the human's answer on.`, `so settle it (\`frizzctl unask <id>\`,
then tell the child), or write it into your sign-off under the same id and pass the human's answer on.`],
  [`\`frizzctl done\` is refused and Frizz sends you back when you rest, on your own running work too.`, `\`done\` is refused and Frizz sends you back when you rest, on your own running work too.`],
  [`since your last rest and you rest on prose alone, that thread is its reader: Frizz parks yours in Snoozed,
files it back under Done if the human had marked it done, and reminds you of no sign-off. Do not call
\`frizzctl done\` or write a \` \`\`\`done \` fence after answering another thread unless the human themselves
needs to see a deliverable here: signing off done puts this thread back in the human's queue. Anything from
that turn the human must see takes a question, \`steps:\`, \`done\` or \`status: needs_input\`.`, (stops) => `since your last rest and you end on ${stops ? "`frizzctl signoff '{}'`" : "`Nothing to add.`"}, that thread is its reader: Frizz parks yours in
Snoozed, and files it back under Done if the human had marked it done. Change the sign-off only when something in
that turn is for the human: any edit puts this thread back in their queue.`],
  [`Do what does not depend on it, then rest naming the id it prints in your
\`\`\`awaiting fence — \`threads: [ask_…]\`, with \`status: watching\` and a \`for:\` — and the answer wakes you
and ends the park.`, `Do what does not depend on it, then rest naming the id it prints in
\`waiting\` — \`"threads": ["ask_…"]\` with \`"status": "watching"\` — and the answer wakes you
and ends the wait.`],
  // Thread types
  [`A finished research report saved to a file can earn \`done\`. If the human
  needs to choose a fix, give them the options in a \` \`\`\`question \` fence.`, `A finished research report saved to a file can earn \`done\`. If the human
  needs to choose a fix, ask it in the sign-off.`],
  [`Close with a \` \`\`\`done \` fence for the finished report.`, `Rest \`done\` once the finished report is in a file.`],
  [`park an unmerged PR on \` \`\`\`awaiting \`, never \`done\`.`, `an unmerged PR is \`waiting\`, never \`done\`.`],
  [`whole reason a planning thread may close
  with \` \`\`\`done \`:`, `whole reason a planning thread may rest
  \`done\`:`],
  // Pictures and Markdown
  [`and keep a one-line finding beside it, so the message still reads without it. Keep the
fence above any closing signal fence, never inside one.`, `and keep a one-line finding beside it, so the sign-off still reads without it.`],
  [`The same fence is a gallery in the body of
\`frizzctl done\`, in a question's context`, `The same fence is a gallery in the
sign-off, in a question's context`],
  [`linked in your message as \`[name](file:///abs/path.html)\``, `linked in your sign-off as \`[name](file:///abs/path.html)\``],
  [`Each of these is drawn wherever your Markdown is: a message, the body of \`frizzctl done\`, a
question's context`, `Each of these is drawn wherever your Markdown is: a message, the sign-off, a
question's context`],
  [`A FENCED one goes above a closing signal fence or in the body of \`frizzctl done\`, never inside a
signal fence; inside a question, it needs the longer outer fence.`, `Inside a question, a FENCED one needs the longer outer fence.`],
  // When to stop
  [`everything that needs them, asked in that one message; every`, `everything that needs them, asked in that one sign-off; every`],
  [`Never resolve that fork by fencing \` \`\`\`done \` on the investigation.`, `Never resolve that fork by resting \`done\` on the investigation.`],
  [`ask it in a \` \`\`\`question \` fence with your recommendation marked,`, `ask it in the sign-off with your recommendation marked,`],
  [`Ask those too, in the same message — each`, `Ask those too, in the same sign-off — each`],
  [`Resolve them with ZERO ceremony: answer inline in one message, and close with a \` \`\`\`done \` fence whose
body is one line ("Answered inline — conversational prompt, nothing to ship."). If the answer genuinely
needs a reply from the human, ask it in a \` \`\`\`question \` fence instead.`, (stops) => `Resolve them with ZERO ceremony: answer in ${stops ? "`reply`, with no edits" : "your closing message, and run no command"}.`],
]

/** Every pair whose sentence is nowhere in `contracts`: a shared section was reworded and this list was not. */
export const staleSignOffWords = (contracts: readonly string[]): string[] => IN_THESE_WORDS.flatMap(([from]) => (contracts.some((text) => text.includes(from)) ? [] : [from]))

export function inSignOffWords(contract: string, kind: BackendKind): string {
  const stops = turnEndsAtSignOff(kind)
  let out = contract
  for (const [from, to] of IN_THESE_WORDS) out = out.replaceAll(from, () => (typeof to === "string" ? to : to(stops)))
  // A key named in passing (`status: watching`, `boards: [<bdw_ id>]`) is a key of `waiting`, which is JSON.
  return out.replace(/`(status|threads|boards|monitors): (?:\[([^`\]]+)\]|(\w+))`/g, (_, key: string, id?: string, word?: string) => `\`"${key}": ${id ? `["${id}"]` : `"${word}"`}\``)
}

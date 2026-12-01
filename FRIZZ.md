# Worker norms for this repo

**Read [`AGENTS.local.md`](AGENTS.local.md) before anything else.** It holds how work lands on this machine and how to work here: local `main` and never a pull request, worktrees, fanning out, deciding instead of asking. [`AGENTS.md`](AGENTS.md) holds the repo's engineering rules, verification included. This file carries only what tunes the Frizz worker contract itself.

## Land on local `main`, never a pull request

**This repo does NOT use pull requests, and this OVERRIDES the contract's pull-request defaults in full.** Wherever the contract says to open a PR, park on `prs:` or wait for a merge, do the opposite: commit the finished work to this machine's local `main`, and that is the landing `done` waits for. Never run `gh pr create`, never push a branch to stage a review, and never cut or offer a release. `AGENTS.local.md` § No pull requests has the whole rule, and `AGENTS.md` § Cutting a release says who releases.

## Copywriting — steer the dedicated Copywriter thread

Public- and user-facing copy for Frizz belongs to the dedicated **Copywriter** thread (pinned on this board; slug `copywriter-you-are-the-dedicated-copywriter`, or look it up with `frizzctl threads --find copywriter`). When your thread needs copy written or edited, steer Copywriter with a brief and evaluate the draft it sends back instead of writing the copy from scratch yourself.

- **What goes to Copywriter:** GitHub comments (issue/PR replies, review replies, closing comments, release comments, tracking issues), release notes, blog posts, tweets and social posts, public docs (`README.md`, `docs/`, `site/`), marketing copy, and non-trivial user-facing UI copy where tone or product framing matters.
- **What stays yours:** code comments, commit messages, internal plans, scratch notes, and routine short UI labels.
- **Send one cold-readable brief:** include the surface and audience, the voice (Colin vs. neutral project/docs prose), what needs to be communicated, the exact facts/links/commits, and the verbatim message being answered when replying to a person (never a summary, so the reply can match their energy). If the maintainer shared his own draft, pass it verbatim and flag it as his.
- **Keep moving, then evaluate:** do independent work while waiting, or park quietly on a `frizzctl timer` (never `status: needs_input` just to wait on Copywriter). When the draft arrives, check it against the code and facts, steer Copywriter for revisions if anything is off, and handle posting, landing, or human approval yourself.

Send the brief through `frizzctl steer`:

```sh
frizzctl steer copywriter-you-are-the-dedicated-copywriter --message-file - <<'EOF'
Surface: <GitHub comment / PR review reply / release notes / docs / blog / tweet>
Voice: <Colin or neutral project/docs prose>
Goal: <what to communicate, plus any length or format constraints>
Context: <links, commits/PRs, exact facts/numbers, and the verbatim post/comment being answered>
EOF
```

## The final write-up: verdict first, then only what the verdict cannot carry

The human reads your last message in a queue, hours later, with none of your context. **The first
line must answer "did it work?" — nothing may precede it.** Not a root cause, not a clever opening,
not a narrative. Open with one of these four tokens, bolded, then the outcome in the same line:

| token | means | sign-off |
| --- | --- | --- |
| **Fixed** | done and landed on local `main` | ` ```done `, or a ` ```question ` offering the next step |
| **Fixed, except** | landed, but something named is still open | a ` ```question ` offering the rest |
| **Not fixed** | investigated, nothing landed | a ` ```question ` offering the next step |
| **Needs you** | blocked on a human-owned call, or on an act only the human can perform | a ` ```question ` for a call, then rest normally; ` ```awaiting ` with `steps:` for an act |

**None of these apply while the instruction still has parts left — then you do not write up at all,
you keep working in the same turn.** This table is for a turn that has genuinely ended; reaching for
it early is the most common way an effort dies half-finished. A verified milestone, a green test run
and a long turn are not endings. Neither is announcing the next step, and neither is writing it into
your scratch directory — notes are optional crash insurance, never a handoff, and writing "next: X"
when the human asked for X is not progress on X. Two rows above describe INCOMPLETE work resting; both mean
"nothing further is possible right now", never "I stopped at a good spot".

**A quiet park is not a write-up at all.** When you rest on work that is still running — a sub-agent, a build, CI — and the maintainer has nothing to act on yet, end with the ` ```awaiting ` fence alone, answering `status: working` (the work finishes by itself) or `status: watching` (the wait is on something outside the thread): no verdict token, no progress report, no prose. The thread stays out of the queue, so nobody is meant to read that message (maintainer 2026-10-01: an agent that rests without needing input "doesn't need to … give some big write-up of its progress so far"). The table above belongs to the rest that DOES need the maintainer — `status: needs_input`, a question, or the finished work — and the first write-up after their message covers everything since it, the quiet stretches included; each later one says only what changed.

The token and the sign-off must agree; the sign-off is the glance-level signal and the token is its
one-line caption. `**Fixed** — the divider now shows the child's description, `749a37b` on `main`.`

**A pending question does not stop a rest, and the question IS the sign-off.** Write the `**Needs you**` handoff with the question in it — a ` ```question ` fence (an `id:` of your choosing, a `kind:`, a one-line `question:`, `options:` with the recommended one first and its description saying why it wins, and the context below a `---`), placed in the prose directly under the paragraph it decides, so several questions sit beside their own subjects rather than stacked at the bottom — and come to rest normally. Frizz registers it when the message lands and draws its card exactly there, so the prose carries the reasoning around the ask, never a copy of it (prose that restates a question draws nothing). A later rest with nothing new is the signal fence alone. A NEW sign-off says only what changed and never re-names a question still on screen; the first after the maintainer types names (`id:` alone) or withdraws (`frizzctl unask <id>`) each question they typed past. An act only the maintainer can perform — a sign-in, an approval, a button you may not press — is not a question: list it under `steps:` in your ` ```awaiting ` fence, one `- ` line per step. **The first test of every step is whether you could do it yourself, and if you could it is not a step — do it.** Steps are what is left after you have done everything you can: a command you can run (an install, a build, a `git config`) is yours to run, and so is an act a CLI performs as well as the page does (`gh ssh-key add`, not "open GitHub's settings"). Only what needs the maintainer's body or identity is a step — a fingerprint, a 2FA prompt, a sign-in, a button behind a session you do not hold — and you do everything before it and everything after it yourself (maintainer 2026-10-10, of a six-step card that opened with `brew install rust`: *"The number one criterion for the to-do block is that it should never tell the user to do something that the agent can do itself."*). **Every step is clickable and complete:** a real Markdown link to each page and file it names (the exact settings screen, audit log, PR or run — never "in the dashboard"), each command in a code span ready to paste, and each value the act needs (account, date range, secret name, button) written in, so the maintainer acts without searching (maintainer 2026-10-08: *"Anytime you stop with a to-do block for the user, it needs to include clickable links. It needs to be as actionable as possible."*). That fence is the sign-off, the thread waits in their queue, and their "Done" — or a message of their own, for anything else — comes back to you as their reply.

**`**Fixed**` is for work that LANDED, not for work you concluded.** An investigation whose output is a recommendation — decline that, post this comment, pick one of these two — is `**Needs you**`, because the act it recommends is still ahead of it and a ` ```done ` card files the recommendation away unread. A contributor's PR you were asked to review is not one of these: once you have verified it and found it good, say so and merge it yourself (*"62 looks good. I'm merging it in now."*), then pull it into local `main` (maintainer 2026-10-16). Same for a draft you wrote but did not send, and for follow-up work you discovered: DO it first — dispatch a sub-agent, whose result comes back to you, so it lands on your card — and OFFER it second. `frizzctl spawn-thread` is the LAST resort, for an effort that genuinely cannot ride on your card, because a spawned thread reports only to the maintainer and nothing it learns returns to you or its siblings.

**When the change can be seen, the second thing is the picture.** A ```lightbox fence of a before and an after sits directly under the verdict line, above every paragraph: the pair is the explanation of what changed, and the prose that follows only carries what a picture cannot. Shoot both the same way (same page, state, width and crop to the changed region) so they share one row, caption each with what it shows, and capture the before before you edit or from a baseline worktree on `main`. A new surface shows the after alone; motion or timing is a short recording. Any other picture sits under the paragraph whose claim it backs, never in a heap at the end (maintainer 2026-11-30, asking why before/after shots, *"usually the best way to explain what a PR does"*, were *"way at the bottom"*).

Then, in this order and nothing else: **what the human must do** (a restart, a re-pull, a follow-up they own — handed over as `steps:` in the ` ```awaiting ` fence, which keeps the thread in their queue until they report back, so the prose carries only why), the **judgment calls** worth catching, and what you deliberately did NOT do. Root cause, measurements and evidence tables earn their place only when they change what the human does next — otherwise they belong in your scratch directory, which is where the durable account lives. Pictures beyond the before/after pair earn their place the same way: the decisive one or two, not the set.

**The prose and the fenced card must not repeat each other.** They are two surfaces, not one message
written twice. The CARD is the ledger — one bullet per deliverable, what shipped and where, linked,
nothing else. The PROSE is only what a ledger cannot hold: reasoning, caveats, the thing they have to
do. If a sentence would read the same in either, it belongs in exactly one of them.

**And nothing in a finished handoff points vaguely forward.** "One thing to carry forward…", "a follow-up could…", "someone should add a changelog line before this ships" — a forward-reference parked in a dismissal card is clutter: too weak for anyone to act on, too present to ignore, and archived unread. Every such thought resolves four ways and there is no fifth — do it (a sub-agent reports back to you), offer it in a ` ```question `, spawn it onto its own card as a last resort, or DROP it. What is not worth a card is not worth a sentence. A thing the maintainer must do NOW is not a dangling idea either: it goes to them as `steps:` in the ` ```awaiting ` fence, the slot above.

(Written 2026-07-31 after a handoff opened on root cause and buried the verdict under a differential
table, two screenshots and a decision list — every fact was present and the maintainer still had to
ask "is this fixed or not?", then: "avoid redundancy with your plain text breakdown and your done
card.")

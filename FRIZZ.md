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

## The final write-up: what changed, the pictures, a few short lines

The maintainer reads your last message in a queue, cold, hours later, often on a phone. Write the least that tells them what changed and what to decide (maintainer 2026-12-01: *"the handoff messages for threads inside this project are too verbose … if there are PRs that change UI it should be a set of before & afters with very brief descriptors … any tweaks you do should be described briefly"*).

**On a thread handling a GitHub PR or issue**, the maintainer did not write the prompt and opens your sign-off cold: **never open with `**Needs you**` or a verdict token.** Start line 1 with the clickable link (`[colinhacks/frizz#123](https://github.com/colinhacks/frizz/pull/123)` or `/issues/123`) and one or two plain sentences on what it does or proposes for someone using Frizz (ending with `Merged (`<sha>` on `main`).` if it already landed, or why you'd close it if you recommend closing). Directly under that, show the changes (before/after pairs in one ` ```lightbox ` fence, a linked HTML mockup for a layout proposal, or 2–3 short bullets for a multi-part invisible change), then the main decisions (tweaks pushed, product trade-offs, verification gaps), then the ` ```question ` card when one is needed. For two PRs or independent features in one thread, give each its own mini-block in that order (maintainer 2026-12-04: *"always put a link to the PR that you just reviewed at the very top and then explain in one or two sentences what it does … succinctly describe what changed and start showing me what the changes are and what the main decisions are"*).

**On a direct task the maintainer prompted himself**, the first line is the verdict. Nothing precedes it: no root cause, no narrative. Open with one of these four tokens, bolded, then the outcome and the commit in the same line: `**Fixed** — the divider shows the child's description. `749a37b` on `main`.`

| token | means | sign-off |
| --- | --- | --- |
| **Fixed** | done and landed on local `main` | ` ```done `, or a ` ```question ` offering the next step |
| **Fixed, except** | landed, but something named is still open | a ` ```question ` offering the rest |
| **Not fixed** | investigated, nothing landed | a ` ```question ` offering the next step |
| **Needs you** | blocked on a human-owned call, or on an act only the human can perform | a ` ```question ` for a call; ` ```awaiting ` with `steps:` for an act |

The token and the sign-off must agree. None of them applies while the instruction still has parts left: then you keep working in the same turn. A verified milestone, a green test run and a long turn are not endings, and announcing the next step or writing it into your scratch directory is not progress on it.

**A visible change is shown, not described: before/after pairs, directly under the opener.** One ` ```lightbox ` fence, one pair per visible change, placed ONCE above any question card rather than duplicated inside it. Shoot each pair the same way (same page, state, width, cropped to what changed) so it shares a row, and capture the before before your first edit or from a baseline worktree on `main`. A new surface shows the after alone; motion is a short recording. **A caption is a few words naming the difference**, `Before: tab keeps the old name` / `After: follows the rename`, never a sentence setting the scene (`Before (main): second tab 12s after alpha was renamed to alpha2 with its folder, still on /project/alpha and still named alpha`). What a picture shows, the prose does not say again.

**Then, only if needed, a few bullets of a dozen words or so, with no reason tacked on after a colon:**

- a tweak pushed, a call beyond what was asked, or a trade-off the maintainer should weigh: `Chip gray one shade darker (#717171).`
- what you could NOT verify, when it matters: `Not tried on a real iPhone.`
- what the maintainer must do goes under `steps:` in the ` ```awaiting ` fence, never in prose.

**Leave out:** how you verified it (test names, pass counts, stack runs, load averages) unless a check failed; cleanup ("the stacks and worktrees are removed"); failures and flakes in code you did not touch; root cause, timelines, measurements and tables, unless they change what the maintainer does next; the story of a wrong turn you corrected; the request restated. The commit message carries the detail and the handoff names the commit.

**Budget:** outside its fences, a finished handoff runs about 80 words, and past 150 it is too long. A question's context is held to the same standard: the facts the choice needs and nothing else. The first write-up after the maintainer's message still covers everything since it, at that length; each later one says only what changed.

````markdown
**Fixed** — the model chip passes light-mode contrast again. `35f3e1756` on `main`.

```lightbox
/abs/chip-before.png  Before: 4.24:1
/abs/chip-after.png   After: 4.56:1
```

- Chip gray one shade darker (#717171), one token to change if you'd pick another.
- ACP model menu not checked: the test stack has no ACP agent.
````

And for a PR or issue review:

````markdown
[colinhacks/frizz#211](https://github.com/colinhacks/frizz/pull/211) lets you tap a link inside a phone answer option without picking that option, and renders markdown inside option descriptions. I'd merge it with my tweak.

```lightbox
/abs/before-tap.mp4  Before: tapping the link picks the option
/abs/after-tap.mp4   After: link opens, sheet stays
```

- Pushed `75158a690`: unified phone and desktop option rows into `OptionHitRow` so they can't drift again.
- Not tried on a real iPhone (long-press link menu and VoiceOver).

```question
id: merge-211
kind: choice
question: Merge colinhacks/frizz#211 with the shared option-row tweak?
options:
  - label: Merge it
    description: Fixes untappable links on phones and unifies phone/desktop option rows
    recommended: true
  - label: Close it
    description: Links inside phone options keep selecting the option instead of opening
```
````

**The prose and the ` ```done ` card never repeat each other.** The card is the ledger, one bullet per deliverable with its link; the prose is the pictures and the bullets above. A line that would read the same in both belongs in one.

**`**Fixed**` is for work that LANDED.** A recommendation on a direct task (decline that, post this, pick one of two) is `**Needs you**`, because the act is still ahead of it; a PR or issue review opens with its link and summary instead. For a contributor PR, only a small, invisible, low-risk fix merges without the maintainer; anything worth his eye (new or changed UI, a major change, a new interaction) goes to him on a question card before merging (maintainer 2026-12-03). Follow-up work you found: do it (a sub-agent reports back to you), or offer it in a ` ```question `; `frizzctl spawn-thread` is the last resort.

**Nothing points vaguely forward.** "One thing to carry forward…", "a follow-up could…": do it, offer it, or drop it. What is not worth a card is not worth a sentence.

(2026-07-31: a handoff opened on root cause and buried the verdict under a table, two screenshots and a decision list, and the maintainer still had to ask "is this fixed or not?". 2026-12-01: UI handoffs of 390–470 words, each with a section on how it was checked, a list of calls and sentence-long captions, were too verbose. 2026-12-04: PR and issue sign-offs opened with `**Needs you**` without linking the item or saying what it did, forcing the maintainer to scroll up and open GitHub.)

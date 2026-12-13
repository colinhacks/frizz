<p align="center">
  <h1 align="center"><img src="assets/logo-concepts/final/fff-tile.png" alt="" width="104" height="104"><br/>Frizz</h1>
  <p align="center">An opinionated agent console for extreme productivity.
    <br/>
    by <a href="https://x.com/colinhacks">@colinhacks</a>
  </p>
</p>
<br/>

<p align="center">
<a href="https://opensource.org/licenses/MIT" rel="nofollow"><img src="https://img.shields.io/github/license/colinhacks/frizz" alt="License"></a>
<a href="https://www.npmjs.com/package/frizz" rel="nofollow"><img src="https://img.shields.io/npm/dw/frizz.svg" alt="npm"></a>
<a href="https://github.com/colinhacks/frizz" rel="nofollow"><img src="https://img.shields.io/github/stars/colinhacks/frizz" alt="stars"></a>
</p>

<br/>

Frizz is for you if you have any of these opinions:

- Terminal UIs are dated and have fundamental limitations that are incompatible with good user experience.
- Orchestrator-style apps like Conductor feel overly complex.
- It's annoying to constantly switch between sessions to check in on my agents' progress.

<br/>

<h2 align="center">Getting started</h2>

**Requirements.** Node 22.13+, and one of these:

- A [Claude Code](https://claude.com/claude-code) or [Codex](https://developers.openai.com/codex) subscription you are signed in to. Frizz drives the subscription you already pay for.
- [OpenCode](https://opencode.ai) on your PATH. It needs no subscription, because OpenCode's free models work with no account.

Frizz brings its own copy of Claude Code and Codex, so the version on your PATH is yours to manage and never changes what a thread runs. Each is downloaded once, at first start or at the first thread that uses it.

Then run it, from anywhere.

```sh
$ npx frizz

  FRIZZ v0.13.17  ready in 4.0s

  ➜  Local:    http://127.0.0.1:9393/
  ➜  Logs:     ~/Library/Application Support/Frizz/projects/979dae3c-fe15-4038-817e-11d0e7491959/logs/frizz-2026-08-01T13-44-43-16931.log

  press R to reach this board from a phone or another machine · ctrl-c to stop
```

A browser tab opens on the dashboard at `http://127.0.0.1:9393/`. Add a **project** there — any folder: a repo, a jj checkout, or a folder of scripts. Frizz has no opinion about version control and does not require Git. Each project gets its own board at `/project/<name>`, and from then on running `npx frizz` inside that folder opens its board. Frizz always listens on port 9393 (19393 if something else holds it), and one server serves every project on the machine, so a second run joins the server already running rather than starting another. Runs on macOS, Linux, and Windows.

<p align="center">
  <img src="assets/board.png" alt="The Frizz board: the project rail down the left; beside it the prompt box and a sidebar of threads under Queue, Running and Snoozed; the first queued thread open in the middle, with an agent asking an answerable question with lettered options; and a rail on the right listing that thread's sub-agents, shell, pull request, files and edited files." width="100%">
</p>

<br/>

<h2 align="center">Features</h2>

Frizz is a browser tab and the agent CLIs you already pay for. It brings no model of its own, automates none of your workflow, and keeps every opinion it does have in a text file you can edit.

- 🙋 **Answers in a click.** An agent that stops says why: a question with lettered options, a to-do list for you, or the work it's still waiting on. Threads that need you sit at the top of the sidebar, so you never poll ten terminals.
- 📁 **Projects.** Every folder you add gets its own board, all on one server. The home page lists them with a count of what needs you on each, and the Console puts every project's threads on one board.
- 🔌 **Headless.** Every agent runs in a detached background process. Close the tab, quit the browser, ctrl-c the server, reboot — your threads are all still there when you come back, and Frizz reconnects to the ones still running rather than replaying them from disk.
- 🤖 **Claude Code, Codex, OpenCode and Antigravity.** Pick the agent per thread and run them against the same repo at once. Frizz supports Claude Code and Codex subscriptions — your sign-in, your settings, your skills, driven by a copy of each CLI that Frizz provisions itself. OpenCode, Antigravity, and ACP agents such as Gemini CLI, Cursor and Copilot CLI run from your own install.
- 💬 **Comments.** Select part of an agent's reply and press ⌘I to comment on it. Every comment goes with your next message, quoting its passage.
- 😴 **Snooze.** Not everything needs an answer now. Park a thread for an hour, until tomorrow morning, or until a date you pick — optionally with a follow-up prompt attached, so the thread wakes up already working on what you told it to do next.
- 🎯 **Goals.** Give a thread a standing goal that Frizz re-sends as a prompt — every time it comes to rest, on a clock you set in minutes, or both. Good for "keep going until CI is green" without you re-asking. A scheduled one reaches the agent even mid-turn, so it can nudge a thread that never stops. Switch it off whenever, or let the agent say it's finished.
- 🐙 **GitHub integration.** Browse your repo's issues and pull requests without leaving the composer, and turn a selection of them into threads. Workers can read issues, diffs, and CI on their own.
- 👀 **Built-in CI and PR watchers.** A worker waiting on a build or a review doesn't hand the thread back to you to be told "keep going." It watches, and picks the work back up when the run goes green or a review lands.
- 📝 **No magic.** A thread behaves like a Claude Code session you started yourself. Frizz adds no worktrees, no branches, no dev server, no build integration, no workflow engine to fight with.
- 🔒 **Local only.** No cloud, no account, no telemetry. The server runs on localhost by default and its state lives in your user directory, never in your checkout. To reach a board from a phone, press R in its terminal — see [Remote access](docs/remote-access.md).

### Projects

Every folder you add becomes a project with its own board, all served by the one Frizz on your machine. The dashboard at `http://127.0.0.1:9393/` lists them, and it is where `npx frizz` lands when it is run outside one.

<p align="center">
  <img src="assets/projects.png" alt="The Frizz home page: a switch between Projects and the Console above an Add a project button and five project icons with counts on them, and the pointer on acme-api, naming 3 running and 4 in the queue." width="100%">
</p>

The Console, beside Projects on the home page, puts every open project's threads on one board, grouped by status or by project.

The project rail keeps every project one click away, with a count of what needs you on each icon, and Settings and reload at its foot. **Settings → Project sidebar** turns it off.

### Threads

A project's board is a sidebar of threads, with the one you open beside it. The sidebar sorts them into bands:

| Band | Threads |
| --- | --- |
| **Pinned** | Ones you pinned, in the order you arrange them |
| **Queue** | Waiting on you: a question, a to-do list, a result, a failure |
| **Running** | Working, or resting while their own sub-agents or CI run |
| **Snoozed** | Parked until a time, or until something they watch changes |
| **Done** | Ones you marked done |

Mark a thread done or snooze it, and the next one in the Queue opens in its place. ⇧⌘⏎ sends a reply and moves on the same way.

Send while an agent works and it reads your message at its next step. To hold the message for the agent's next turn instead, switch the send button to **Queue**.

### Questions

A worker keeps going until it reaches something only you can settle — a product call, a fork where guessing wrong is expensive to undo, an irreversible action — and then it hands back an answerable *question* rather than a wall of text for you to re-read and interpret.

<p align="center">
  <img src="assets/question.png" alt="A question card titled Question: 'Should the settings store use SQLite or a JSON file?' with two options lettered A and B, the first tagged RECOMMENDED, and a third row lettered C for typing something else, above the prompt box and its Send button." width="100%">
</p>

Options are lettered: click one to pick it, then Enter to send it, along with anything typed in the prompt box below. A worker marks its own recommendation when it has one. There is always a row for writing something else instead.

When the answer isn't one thing, the same card takes several: check any combination and add a note.

<p align="center">
  <img src="assets/question-multi.png" alt="A question card titled Select multiple: 'Which of these findings should I fix in this pass?' with three lettered checkbox options, the first two ticked, and a fourth lettered row for adding a note, above the prompt box, whose Send button is lit." width="100%">
</p>

When the agent needs you to do something rather than decide, like sign in or merge, it puts each step on the thread's to-do list, with links. Tick what you finished and send it back. A one-time code or a token goes in a masked box, and never reaches the transcript.

### Comments

Select part of an agent's reply and press ⌘I to comment on it. Leave as many as you like: they all go with your next message, each quoting the passage it's about.

<p align="center">
  <img src="assets/comments.png" alt="A thread where three passages of the agent's reply are highlighted, a comment box under the last one reading 'Add one for the closed connection too.' with an Add comment button, and '2 comments' above the prompt box." width="100%">
</p>

In a doc an agent wrote, select lines and press ⌘I to put a reference to them in your reply.

### GitHub

Browse the repo's issues and pull requests from the composer, select any number of them, and each becomes its own thread.

Sign Frizz in once, from the GitHub button in the composer or **Settings → GitHub**, with a device code. The sign-in is read-only with one exception GitHub builds in: it can read code, issues, pull requests and checks on the accounts where you install [the Frizz GitHub App](https://github.com/apps/frizz-agent-console), plus public repos, and the only thing it can do beyond reading is comment on a commit. It's what watches pull requests and issues for your workers, overnight included, and it's separate from any `gh` sign-in of your own. It's stored encrypted, with a key unique to your machine: in the keychain on a Mac, and in a separate private file elsewhere. That keeps it from token scanners and copied files, but not from a program running as you that goes after Frizz on purpose.

<p align="center">
  <img src="assets/github.png" alt="The GitHub picker, titled Start threads from issues and PRs, listing open issues from acme/acme-api with labels, authors, and comment and reaction counts; three are checked and a Start 3 investigations button is enabled." width="100%">
</p>

Workers can also read issues, diffs, and CI on their own — but only read. A worker never comments, labels, closes, or merges unless you ask it to.

### Snooze

Park a thread for an hour, until tomorrow morning, or until a date you pick. Attach a follow-up prompt and the thread wakes up already working on it. A thread waiting on a pull request can snooze until the PR has new activity instead.

<p align="center">
  <img src="assets/snooze.png" alt="The snooze menu open from the alarm clock in a thread's header, offering 1 hour, tomorrow at 9am, 1 day, 3 days, 1 week, and a custom time and prompt." width="100%">
</p>

### Goal

Give a thread a standing goal. Frizz sends it as a prompt every time the agent comes to rest, on a clock you set in minutes, or both — a scheduled send reaches the agent even mid-turn, without cutting off work in progress.

<p align="center">
  <img src="assets/goal.png" alt="The goal panel open above a thread's prompt box: a goal saying to keep going until the test suite is green, sent at every rest and every 30 minutes." width="100%">
</p>

### Launch prefix

Start every worker through a command of your own: a secret injector, a token proxy, a sandbox. Set it per project under the gear beside **Claude Code** or **Codex** in the model picker. With `op run --env-file .env --` there, a new Claude worker starts as `op run --env-file .env -- claude …`, so the variables 1Password injects are in the worker's environment and nowhere on disk.

The command gets the worker's environment, and must run the command after it with stdin and stdout passed through and stay running until it exits (`exec` does both). Frizz splits the prefix into words like a shell would but never runs it in one, so for variables or pipes, write the shell in: `sh -c 'export ANTHROPIC_BASE_URL="$(my-proxy url)"; exec "$@"' sh`. Claude picks up a change on the next thread you dispatch. Codex's prefix wraps the app-server a project's Codex threads share, and Frizz restarts it once no Codex turn is running. With a prefix set, Frizz no longer refuses to dispatch when it finds no local sign-in, since the prefix may be what supplies the credentials.

### Account helper

If you keep multiple Claude Code or Codex accounts behind a local switcher tool, Frizz can call it to list accounts in the quota gauge and switch accounts at a usage limit — see [Account helper](docs/account-helper.md).

<br/>

<h2 align="center">CLI</h2>

<!-- help:start (written by scripts/sync-readme-help.mjs; edit the launcher's help, not this) -->
```sh
$ npx frizz --help

Frizz production launcher

Usage: npx frizz [options]

Run it anywhere. One server serves EVERY project on this machine, each at its own
/project/<name> URL, so a second run joins the one already going. In a folder that is already a
project it opens that project's board; anywhere else it opens the dashboard, where projects are
added. Runs the npm-resolved immutable Frizz package, then opens it in your default browser. Use
frizz-dev only for a source checkout.

Options:
  --no-app               print the URL without opening a browser
  --port <port>          request a fixed port for a new workspace server
  --sandbox              a disposable Frizz to try things in: throwaway home and project, its
                         own port, deleted when this terminal closes; credentials (Frizz's
                         GitHub sign-in, cloudflared, Claude, Codex, the machine's frizz.sh
                         key) are shared
  --link                 print a fresh single-use access link for the running board
  --sessions             list the devices signed in to the running board
  --sign-out <id|all>    sign one device out, or every one of them
  --install-service      start Frizz at login (launchd, systemd, Task Scheduler);
                         restarts on crash on macOS and Linux
  --uninstall-service    remove the login service
  --away-check [--json]  check this machine stays reachable when you leave it: the login
                         service, remote access, sleep, restarts, agent sign-ins; changes nothing
  --status               report the board running for this project: address, pid, version
  --stop                 stop the board running for this project (running agents keep going)
  --debug                stream the full event feed to the terminal instead of the compact readout
  -h, --help             show this help


To reach the board from a phone or another machine, press R in the terminal running it: a short
walkthrough sets up a frizz.sh subdomain (no account needed), a Cloudflare Tunnel,
Tailscale, or a proxy of your own, and remembers the choice, so a plain launch serves it from then
on. The board stays on localhost, and a phone signs in with a single-use link: press L for one
as a QR, or run --link from another shell.
```
<!-- help:end -->

<br/>

<h2 align="center">FAQ</h2>

<details>
<summary><b>Does Frizz run its own agent or model?</b></summary>

> No. It drives Claude Code, Codex, OpenCode, Antigravity or another ACP agent on your machine, under your own account. Your subscription, your rate limits, your settings. OpenCode also works with no subscription, on OpenCode's free models.
>
> Frizz runs its own copy of Claude Code and Codex rather than whichever version happens to be on your PATH. Codex stays on the build Frizz was tested against. Claude Code moves to Anthropic's newest 2.1.x release once Frizz has checked that it can drive it. Set `FRIZZ_CLAUDE_BIN` or `FRIZZ_CODEX_BIN` to point it at another binary. OpenCode, Antigravity and ACP agents are the ones on your PATH.

</details>

<details>
<summary><b>Does anything leave my machine?</b></summary>

> Nothing from Frizz. There's no account, no telemetry, and the server binds to `127.0.0.1`; reaching it from another device is something you switch on yourself (press R in its terminal). The agents themselves talk to their providers, and Frizz reads GitHub directly with the read-only sign-in you give it, but Frizz is a local process looking at local files.

</details>

<details>
<summary><b>What happens if I close the tab?</b></summary>

> Nothing. Every agent runs in a detached background process, independent of the browser *and* of Frizz itself — you can stop Frizz entirely and your agents keep working. Relaunch, and it reconnects to the sessions that are still running.

</details>

<details>
<summary><b>Does it put junk in my repo?</b></summary>

> Barely. Dispatching a thread writes no thread file into your repo — the agent session *is* the thread. All Frizz adds to your working tree is a `.frizz/` directory holding a scratch directory per thread (empty unless the agent writes something in it) plus a couple of tiny hook state files. Everything durable lives outside your checkout, under `~/.frizz/` if you already have one and otherwise in your platform's own data directory (`~/Library/Application Support/Frizz` on macOS, `$XDG_DATA_HOME/frizz` on Linux, LocalAppData on Windows), so you can delete `.frizz/` and keep every thread and setting: Frizz knows the folder and gives it back its board the next time you open it. Only what an agent left in its scratch directory goes with it. The directory ignores itself, so it never shows in `git status` and your `.gitignore` needs nothing.

</details>

<details>
<summary><b>Do I have to use worktrees?</b></summary>

> No. Frizz doesn't own your git workflow and won't create branches or worktrees behind your back. Tell your agents what you want in `FRIZZ.md`. If you do run Frizz inside a linked worktree, it isolates that worktree's state from its siblings automatically.

</details>

<details>
<summary><b>Can I run it on several repos at once?</b></summary>

> Yes. One Frizz server serves every project on your machine — you don't start one per repo. Run `npx frizz` in any of them and switch projects from the board, or open the Console to see every project's threads at once. Each project's threads, settings and state stay separate.

</details>

<details>
<summary><b>Can I reach it from another machine?</b></summary>

> Yes. Press **R** in the terminal running Frizz. A short walkthrough sets up one of four ways to reach the board — a frizz.sh subdomain, a Cloudflare Tunnel you own, Tailscale, or any proxy you run — checks what each needs, prints the commands, and remembers your choice. From then on a plain `npx frizz` serves it; pick **Off** in the same place to go back to localhost only.
>
> To try any of this without touching the board you run, launch a second one with `npx frizz --sandbox` — a throwaway home and project on its own port, deleted on ctrl-c.
>
> The board stays bound to `127.0.0.1` in every case. Something in front of it — the frizz.sh relay, the tunnel, Tailscale, your proxy — carries the traffic, and Frizz gates the first visit with a single-use sign-in link shown as a QR. Press **L** for a fresh link any time, or `npx frizz --link` from another shell (over SSH, for a headless box). See [Remote access](docs/remote-access.md) for what each option needs.

</details>

<details>
<summary><b>Can I reach it from anywhere, not just my LAN?</b></summary>

> Same answer: press **R** and pick a frizz.sh subdomain (a random address with no account, or your GitHub username through Frizz's GitHub sign-in), a Cloudflare Tunnel, or Tailscale. Each is reachable from anywhere the transport is — a frizz.sh subdomain and a Cloudflare Tunnel from the open internet, Tailscale from your own devices.
>
> Before you leave the machine, `npx frizz --away-check` reads whether it will still be reachable after an idle sleep, a crash or a restart, and whether the agents' sign-ins will last. It changes nothing, and names the fix for each problem it finds ([before you leave the machine](docs/remote-access.md#before-you-leave-the-machine)).
>
> Frizz has no accounts, so the single-use sign-in link **is** the door: a phone that scans it gets a session; nobody else gets in. A session has full control of the board, apart from minting sign-in links and signing other devices out. On a frizz.sh subdomain you can limit it to reading the board and picking listed options on question cards ([what a remote session can do](docs/remote-access.md#what-a-remote-session-can-do)). Sessions are per device and can be listed and revoked with `npx frizz --sessions` and `npx frizz --sign-out`. Every project added or removed, thread started, message sent and question answered is recorded in `logs/audit.jsonl` under Frizz's data folder, with the session id of the device that did it and whether it came through that public address.

</details>

<details>
<summary><b>What platforms does it run on?</b></summary>

> macOS, Linux, and Windows.

</details>

<details>
<summary><b>How is this different from the other orchestrator apps?</b></summary>

> Those apps wrap your agents in their own workflow. Frizz doesn't: it's a viewer over the CLIs you already run, with every piece of orchestration judgment sitting in editable text instead of inside the binary.

</details>

<br/>

<h2 align="center">Glossary</h2>

Frizz has its own small vocabulary. Most of it names a feature, so this doubles as an index of the opinionated parts.

| Term | What it means |
| --- | --- |
| **Project** | A folder you added to Frizz. Each has its own board at `/project/<name>`; one server holds all of them. |
| **Console** | Every open project's threads on one board, at `/console`. |
| **Thread** | One effort, start to finish. Not a chat tab and not a branch. The session *is* the thread — there's no sidecar document to keep in sync, and dispatching doesn't write a file into your repo. |
| **Worker** | The agent driving a thread: a real Claude Code, Codex, OpenCode, Antigravity or ACP agent process, running as *you*, with your credentials and your CLI config. |
| **Sub-agent** | A helper a worker dispatches for an independent prong of its own task. Frizz binds each one back to its parent, so the fan-out is listed under the parent thread. |
| **Rested** | An agent that has ended its turn. It either needs you, or is waiting on its own sub-agents, CI or a timer. |
| **Queue** | The sidebar band of threads that need you. A thread only lands there when it genuinely wants a human. |
| **Steer** | A message sent while the agent works, which it reads at its next step. |
| **Snooze** | Hide a thread until later — an hour, tomorrow morning, or a date you pick — optionally with a follow-up prompt attached. |
| **Goal** | A standing prompt a thread receives on its own — every time it rests, on a clock, or both — until you switch it off or the agent says it's done. |
| **Scratch directory** | A folder each thread's worker gets for its own notes, under the project's `.frizz/threads/`. It is where a worker keeps what a summary of a long conversation would otherwise lose. Frizz reads nothing in it. |
| **`FRIZZ.md`** | An optional file at your repo root whose contents are injected into every thread, for when you want agents to follow your repo's own norms. Only agents Frizz starts read it. |

<br/>

<h2 align="center">Docs</h2>

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — the invariants, layout, and design decisions. Read it before changing anything.
- [`FRIZZ.md`](FRIZZ.md) — this repo's own worker norms, as a worked example of the optional per-repo prompt.
- [Remote access](docs/remote-access.md) — every way to reach a board from a phone or another machine, and what a remote session can do.

<br/>

<h2 align="center">Contributing</h2>

Issues and pull requests are welcome. Fork the repo, branch off `main`, and open the PR against `main` — CI runs on every pull request. Keep **Allow edits by maintainers** checked (GitHub offers it only on forks in a personal account, not an organization), so a follow-up commit from the maintainer can land in your PR rather than separately on `main`.

CI runs two jobs on every pull request. The first needs no install:

```sh
$ node --test board/*.test.mjs
$ node scripts/sync-portable-monitors.mjs --check
$ node --test monitors/*.test.mjs
```

The second installs the workspace, typechecks it and runs the suite. The same commands run locally:

```sh
$ npm install -g @nubjs/nub   # the suite runs through nub
$ pnpm install
$ pnpm typecheck
$ pnpm test
```

The browser tests run locally only, with `pnpm test:e2e`, which drives a headless browser. Say in the PR what you ran. The suite needs a newer Node than the runtime does: early 22.x point releases (22.15 measured) fail `receipt-bus.test.ts` on a since-fixed test-runner defect, so run it on current 22.x or ≥ 23.4.

<br/>

<h2 align="center">License</h2>

MIT

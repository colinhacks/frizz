# Agent memory, December 2026

What the agent processes hold on a machine running dozens of threads, what each reduction gives back, and what it costs. The server's own memory is [`server-memory-2026-12.md`](server-memory-2026-12.md).

Measured on 2026-12-22 on a 64 GB M1 Max, saturated (load average 250–550, 10 GB of swap in use), with 82 threads loaded: 50 at rest, 39 of those with nothing running. Figures are macOS memory footprints. `nub scripts/agent-memory.mjs` prints the same table for the machine it runs on.

## Where it was

| process | count | total | each |
|---|---:|---:|---:|
| `claude` | 63 | 5.6 GB | 90 MB, growing with age: 55 just after a resume, 110 after six hours |
| `agy` | 23 | 5.3 GB | 206 MB, nearly all of it its own Go heap |
| Claude broker | 54 | 2.2 GB | 40 MB |
| Codex app-server | 15 | 2.2 GB | 146 MB, up to 735 mid-turn |
| Codex code mode | 9 | 1.2 GB | 135 MB, up to 842 mid-turn |
| git file-system monitor | 319 | 0.7 GB | 2 MB, three processes a repository |
| ACP daemon | 20 | 0.4 GB | 21 MB |

## What each reduction gives back

By threads loaded, each on its own. They overlap: a sleeping thread has no daemon left to make smaller.

| reduction | 30 | 60 | 100 | cost |
|---|---:|---:|---:|---|
| **Sleep after 5 minutes, not an hour** | 1.5 GB | 2.9 GB | 4.9 GB | a wake: 1.4–3.4s to the first request at a load of 250, 5–11s at 530, against 0.3–1.4s warm; Antigravity about 3s |
| **No file-system monitors** | 0.3 GB | 0.6 GB | 0.9 GB | none to Frizz; hooks of the operator's own lose Claude Code's list of files a Bash command changed, unless they ask for it |
| **Smaller daemons** | 0.2 GB | 0.4 GB | 0.6 GB | none measured |
| One `agy` for a project's Antigravity threads | 0.8 GB | 1.6 GB | 2.6 GB | shared fate; not built, below |
| One broker for many Claude threads | 0.8 GB | 1.6 GB | 2.7 GB | shared fate; not built, below |

The first three landed on 2026-12-22. On that board they come to about 5 GB of the 18.6 GB the agent processes held.

How long to wait before sleeping, on the same board. The wakes are a week of that machine's messages replayed against each rest, counting only those the hour did not already make cold. A rested thread with a dev server or any other process of its own under it is left out, because the rule leaves it alone (nine more threads, 2.2 GB, at five minutes):

| rest | memory given back | wakes added a day | after a person's own message |
|---|---:|---:|---:|
| 2m | 4.7 GB | not counted | not counted |
| **5m** | **4.1 GB** | 362 | 14 |
| 10m | 2.7 GB | 180 | 9 |
| 15m | 2.6 GB | 119 | 7 |
| 30m | 0.9 GB | 49 | 3 |
| 60m (before) | 0.1 GB | 0 | 0 (25 were cold already) |

A wake costs about 0.8s of CPU, so 362 more a day is five minutes of one core.

## What was found on the way

- **A resume costs no prompt cache.** The hour was the cache's lifetime, on the belief that ending the process gave the cache up. `_live_broker_wake.mts` resumes the real CLI against a mock API: the whole earlier request comes back byte for byte, with nothing changed, after a commit, after an edited CLAUDE.md and after a changed worker contract.
- **A Workflow was invisible to the sweep.** The tailer reads shells and sub-agents off the transcript and not a Workflow run, so a thread resting beside one for an hour was ended with it. The daemon's own list has it (`_live_broker_live_work.mts`, against the real CLI: shell, sub-agent and Workflow each reported, and reported again to a server that has just restarted).
- **Every resume told the worker its context was lost.** `cc-worker/DECISIONS.md` § 2026-12-22.
- **The file-system monitors are Claude Code's.** It starts them in the auto and bypass modes to record what each Bash command changed, and they end with their `claude`. None outlived its worker, and none was left for a deleted worktree.
- **Codex app-servers stay up for a reason.** The largest belonged to threads mid-turn, and the ones that looked idle were woken hourly by timers. Code mode keeps a thread's variables in memory, which a restart loses, so they keep the hour.

## Measured and left out

- `GOGC` and `GOMEMLIMIT` for `agy`: 14–29 MB a process, and every Go build the agent runs inherits them.
- JavaScriptCore's memory settings for `claude`: no change.
- Sleeping on memory pressure: this machine reads `warn` all day, so it would be the five-minute rule with a harder name.
- `--lite-mode` for the daemons: 3 MB below the semi-space flag, for an interpreter with no JIT under every relayed line.

## One `agy` for a project's Antigravity threads

`agy acp` takes many sessions on one connection, and each one after the first is nearly free: 87 MB with none open, 154 with one, 171 with four, 196 with eight (fresh sessions; a used one adds about 50 MB). Frizz starts one process a thread. Sharing one per project, as Codex already does with its app-server, would give back about 0.4, 0.8 and 1.3 GB at 30, 60 and 100 threads on top of sleeping. In its way: `frizzctl` knows its caller by an environment variable of the process, so a shared one would have to name the thread some other way; bypass is a launch flag, so it needs a process of its own; and two turns at once in one process has not been tried.

## One broker for many Claude threads

One Node process holding eight real Agent SDK sessions is 56 MB, against about 40 MB for each of eight processes. What the separate processes protect: a turn outlives a server restart, which one shared detached process would keep, and a crash takes one thread, which it would not. In 9,215 broker starts since 2026-10-10 no broker recorded a crash while running; 9 failed to start, and about 38 left no exit record (reboots and kills). A shared one would also have to be replaced under live threads at every update, where separate ones are replaced as each thread sleeps.

Sleeping and the smaller daemon took part of what it would save: with the changes above it gives back about 0.5, 1.1 and 1.8 GB at 30, 60 and 100 threads.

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
| One `agy` for a project's Antigravity threads | — | — | — | uses more than one each, once threads sleep; not built, below |
| **One Node process for every thread's broker and ACP daemon** | 1.1 GB | 2.3 GB | 3.9 GB | shared fate, below |

The first three landed on 2026-12-22, and came to about 5 GB of the 18.6 GB the agent processes on that board held. The shared process landed the same day. With it "smaller daemons" is spent: there is one left to make smaller.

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

### Waking while the message is written

Added the same day (`packages/server/src/thread-typing.ts`): the first key in a sleeping thread's prompt box, or the first pick on its question card, starts its process, so a person's own message no longer waits for a cold one. With the real `claude`, the message then reached the API in 0.35s, where the same machine took 1.3 to 1.9s from a cold start. Eight seconds awake with nothing said sent no model request and wrote nothing to the transcript. A wake nobody typed (a timer, a pull request, another thread) still starts cold. A model or a permission changed before Send is in the message and not in the process already started, so that one, which nobody has spoken to, is replaced.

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

Not built: it would use more memory than one each. It works. Two real turns ran at once in one `agy acp` (1.6.3), each shell named its own thread through `ANTIGRAVITY_CONVERSATION_ID`, and a closed session resumed. Four used sessions in one process held 271 MB, where a process of its own holds about 206 for each.

But `agy` never gives a session's memory back. Closing all four left it at 271 MB, and opening, using and closing 28 in turn took it to 399 MB, so a shared process only grows while any thread of the project is awake. A process of its own gives everything back when its thread sleeps, five minutes after it rests, and at that rate a project rarely has two awake: 75% of the time it has any awake, it has one.

A week of 108 threads in 18 projects, replayed with that rest:

| | average held |
|---|---:|
| **one `agy` a thread** (today) | **0.50 GB** |
| one `agy` a project | 0.56 GB |
| one `agy` a project, if closing a session freed it | 0.43 GB |

Worth another look only if `session/close` starts freeing memory.

## One Node process for every agent

Built on 2026-12-22: the agent host, `packages/server/src/backend/agent-host-daemon.ts`, whose header says what a process each used to give for free and where it comes from now.

| threads loaded | one process each | agent host |
|---:|---:|---:|
| 1 | 40 MB | 76 MB |
| 10 | 0.4 GB | 82 MB |
| 20 | 0.8 GB | 87 MB |
| 40 | 1.6 GB | 90 MB |

The bundled host with stand-in agents, each past its first turn. On the maintainer's board the 82 separate ones came to 3.3 GB.

- **Nothing accumulates.** After 300 threads had started, answered and stopped, the live heap was 19.6 MB, against 18.0 after thirty, and the footprint 77 MB.
- **Threads do not wait for one another.** With ten agents sending 29 MB between them in 1.4s, a new connection to another thread was greeted in 2 ms at the median and 64 ms at the worst.
- **A wake is faster**, because no Node has to start: the session is ready in about 20 ms, against 0.9–2.0s on the same machine the same evening.
- **A crash.** In 9,234 broker starts since 2026-10-10 none died by itself mid-run: 9 never started, 37 left no exit record just before a reboot, and the rest were stopped by Frizz. An error one session leaves uncaught ends that session. Only the process itself dying (killed outright, out of memory) takes every thread's turn. Then each agent ends within a second and each thread resumes from its transcript.
- **An update** starts a second host beside the first. The old one empties as its threads sleep, and exits.

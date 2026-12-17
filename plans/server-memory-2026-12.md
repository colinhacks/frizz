# Server memory, December 2026

On 2026-12-16 the server process on a 64 GB Mac reached a footprint of 115–211 GB (`vmmap --summary`), the machine swapped 26 GB, and RPCs timed out after 30 s. After a restart it peaked at 15.8 GB within two hours and then ran at 1.4–3.6 GB. Its load was about 30 projects, the busiest board with about 47 active threads, many of them Codex and Antigravity threads with monitors, PR watchers and timers.

## What held the memory

Not the JavaScript heap. Sampled every 10 s on the live process, RSS climbed from about 1 GB to 4 GB and dropped straight back while `heapUsed` stayed near 400 MB and `external` under 300 MB. `vmmap` put the difference in **Malloc Large (empty)**: freed large blocks that macOS's allocator keeps, dirty and counted against the process, about 64 of them. The cached block sizes matched whole-file reads of live transcripts: a 29 MB Antigravity transcript read as a Buffer and then a two-byte string (28.2 MB and 56.0 MB blocks), and Codex rollouts of 110–128 MB.

The pattern that fills that cache is reading a growing file whole, again and again. Each read asks for a block a little bigger than the last, which no cached block fits, and the freed one joins the cache. Reproduced on Node 26.13.1 outside Frizz: re-reading a buffer that grew from 20 MB to 170 MB in 128 KB steps reached a 10.5 GB footprint while live data never passed 170 MB; reading the same size every time stayed at 214 MB.

Frizz did exactly that. A sampling profile of the live server (CDP, 10 minutes, objects collected by GC included) allocated 122 GB:

- 70 GB in `readSessionMeta` under the tailer's foreign Codex scan, which read the first line of every rollout under `~/.codex/sessions` for every project on every tick (fixed in `02b20e0be`).
- The Codex, ACP, OpenCode and Antigravity transcript readers read their whole file and projected it again on every read, about once a second for a subscribed working thread. Only Claude transcripts were folded incrementally (the retained fold in `transcript.ts`).
- A sub-agent drawer's context reading read the child's whole transcript every 2.5 s.
- The page's running hash of each transcript was remembered for 16 files. On a board with more live threads, each page read hashed the whole file again.

The 211 GB itself is not fully reconstructed. The allocator's cache bounds at about 64 times the largest block, about 35 GB for the largest rollout here. The rest most likely accumulated while the event loop was stalled by this work: `/events` (the SSE fallback a page opens when `/ws` does not answer) queued every board delta for a client that had stopped reading, and `pipeToApp` moved any stream into the response as fast as the handler made it.

## What changed

- **Every transcript reader folds incrementally.** `line-fold.ts` frames a file a piece at a time into the line handlers the Codex, ACP, OpenCode and Antigravity projectors became, so fed the whole file they make the same calls as before, and fed it as it grows they hold the same projection. The retained fold cache serves every backend, keyed by path and identity, and every reader that names a file by path reads through it (`readRetainedFile`). Only a compressed cold Codex rollout is still parsed in one pass; it never grows.
- **The newest record of a file is read from its end** in a fixed ladder of window sizes (`file-tail.ts`): a sub-agent's context usage and model.
- **The page's running hashes** are remembered for as many files as the folds are (1024).
- **`pipeToApp` waits for `drain`**, and **`/events` closes a subscriber** once 8 MB waits for it, as `/ws` does at 4 MB. Its teardown is registered before its first `await`, so a client that leaves while the keyframe is read no longer leaks its bus subscription.
- **An archived thread at rest keeps no tail state** (`tailer.ts` `dropDormant`). The tailer kept a whole state for every thread it had ever read, so it grew with the archive: 2,211 of 2,540 threads across the 28 boards here, 44 MB of heap. Such a thread now keeps only the telemetry the board reads (9 MB across those boards). Its state goes to the durable copy the boot reads (`tail_state`) and comes back from it, field for field, when a drawer, a dismissal, a permission change, its row or its transcript moves. On a copy of the busiest board, the tailer's heap after a restart went from 24 MB to 14 MB.

## How it is held

- `transcript-growth.test.ts`: for every backend, a fold fed a file in random pieces matches one pass over each prefix; every file reader, read after each of forty appends, reads only about what was appended and never calls `readFileSync`; and forty threads read in turn do the same. Against the code before this change, every reader fails it.
- `scripts/memory-soak.mjs`: 48 threads across the four backends, 1–12 MB each, appended to and read every tick through the push reader and the page. It fails when the least the process holds rises over the run, or when its peaks rise far above that floor. On this change the floor stays near 520 MB and the peaks within 150 MB of it. The code before it peaked at 0.8–1.2 GB over floors near 400 MB, and on `--threads 2 --min-mb 20 --max-mb 60` at 4.6–4.9 GB over floors near 1 GB, where this change holds 750–775 MB.
- Checked on this Mac's real transcripts, read-only: 207 Antigravity, 410 native Antigravity and 322 Codex files (up to 269 MB) project the same as before, and match at random growth points.
- `tailer.dormant.test.ts`: a board of archived threads holds about a seventh of the heap that a tailer with no durable copy holds; a thread let go reads the same as one kept for every reader, after a lookup brings it back, after it is let go again and after a restart; and a change made while it is back reaches the copy. Without the drop, or without its write, those cases fail. On copies of five real boards, 2,059 threads read the same let go as kept, and a restart rewrites none of their copies.

## Known limits

- The retained folds have a 256 MB budget. A set of folds read in turn that is larger than the budget makes LRU drop each one before its next read, so every read folds its file again. Memory stays bounded (the refold reads 16 MB windows), but the work is wasted. Real folds hold about 2–28% of their file, so this takes well over a gigabyte of transcripts read in rotation.
- An archived Codex or Antigravity thread keeps its tail state: the durable copy cannot hold its live sub-agent tracker, so bringing it back would mean reading the whole rollout again.
- A bridge reattaching to an ACP, OpenCode or Antigravity agent still reads that transcript whole once (`acpOpenToolCalls`, `antigravityToolCalls` and their neighbors). That happens once per reattach, not once per read.

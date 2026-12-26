# One sign-off per thread, in a file

Status: built 2026-12-25, as an experiment that is off by default (Settings → Experiments → One living sign-off).

## The idea

A thread's sign-off is an ordinary file, `SIGNOFF.md`, in the folder every thread already has. The worker keeps it
true with one command. Frizz always draws the current version in the chat, where the worker's last message
would be. There is only ever one, so nothing piles up and nothing in it goes stale.

The chat is what was said, and the sign-off is what is still true. It is the one place an open question or a step for
the human lives.

It is plain Markdown. A ` ```question ` block is a card, and a `- [ ]` item is a step only the human can do.

## A thread keeps one, or it does not, for its whole life

A worker told to keep the file must not repeat it in the chat, or it says everything twice. So a chat without the file
drawn in it is missing its news, and "off" cannot be a display switch: it changes what the worker is told. A thread told
one thing and then the other has its story half in the file and half in the chat.

So the setting is read once, when a thread starts, and stamped on its row (`session.sign_off_file`,
`sign-off-mode.ts keepsSignOffFile`). From then on the row is the answer everywhere: the contract a resume sends, the
reminders the scheduler leaves out, how the chat is drawn. Turning the setting on or off reaches only threads that start
after it, and there is no switch on a thread. Child threads never keep one, because their parent reads them.

A thread that keeps one and has written none yet is an ordinary chat.

## What the human sees

From the top: one line that opens the whole chat; the human's last message; anything the worker said to them
since; a thin rule; the sign-off. A reply newer than the file goes under it. Only work is ever folded, never
something the worker said since the human last wrote. That is what hid 562 write-ups in five days in November.

Once opened, the chat stays open. Each save of the file is one row in it: the worker's own line for what it changed
(`note`, required on every save, like a commit message), which opens to the lines that went in and out. Read back later,
those rows and the replies are what happened when. A wake that changed nothing has no row of its own.

Frizz does not mark what changed in the sign-off itself. A worker that wants the human to notice can cross out the old
words or use a callout, which Markdown already gives it.

### Nothing moves under somebody who is reading or answering

- **A question somebody has started answering keeps its card, its words and its place** until they are done
  (`lib/heldQuestions.ts`). "Started" is a pick, a word typed, or the focus in the card. When the worker rewords it, the
  card says so and offers the new words. When the worker takes it out, the card says that and can still be answered. The
  server takes an answer to either version, and settles the question on the words the human saw.
- **The page holds its place** while the file is rewritten above or below what is being read (`lib/signOffPlace.ts`).
- **A question that is settled leaves the file by itself**, so an answered one never lingers.
- **The newest page of the chat always carries the file and the human's last message**, however long the turn after them
  was (`transcript.ts latestTranscriptWindow`). They come as copies ahead of the page, and stand once, at their own
  place, when an earlier page is loaded.

## Writing it: one command, which also ends the turn

`frizzctl signoff` takes what changed, and what the worker says to the human:

```json
{
  "note": "What changed, in one line",
  "edits": [{ "at": "The first few words", "to": "the last few words", "text": "What stands there now" }],
  "reply": "What the human reads in the chat, above the sign-off",
  "waiting": { "status": "working", "for": "2h" }
}
```

`waiting` and `"done": true` say where the thread stands, as the `awaiting` and `done` fences do in a message. With
neither, it is the human's move. `{}` is a wake with nothing new: the thread rests where it stood. When what it was
waiting on is over, it goes back to where it stood before the wait, unless the sign-off was changed for that wait. Its
words may be about it then, so the worker is asked where things stand.

A `waiting` that names nothing is on everything the thread has running or armed (`scheduler.runningNow`), and Frizz fills
in the names. So a worker sets a timer and rests on it in one call, before it could have read the timer's id. It names
what it waits on only when something else it left running, such as a dev server, is not it.

An edit names the text it replaces by how it starts, and by how it ends when it runs past one line, so nothing being
replaced is written out again. An edit that fits nowhere, or in two places, changes nothing and gets the current file
back. The whole call is judged before anything is written (`sign-off-save.ts`): a question nobody could answer, a wait
on something that is not running and a `done` over anything still open are refused on the spot, where a message's fences
are corrected in a later wake.

**What it prints is the message the turn rested on.** Every reader of a rest (the tailer's fold, the projection, the
scheduler) reads a closing message, so the command prints one between two marker lines, with the reply and the fence
(`packages/shared/src/signed-off.ts`). It is in the transcript, so a restart, a fork and a takeover all read it. The
versions are in the database, and the file on disk mirrors the newest. A worker may also edit the file by hand: the next
save starts from what is on disk.

**Why the turn ends there.** A model cannot stop on a tool call: every result goes back to it as one more request, and
each request re-reads the whole thread, 316,000 tokens for the median sign-off on the maintainer's machine. This is how
an agent works, not something Frizz sends, so dropping the sign-off nudges does not remove it. Frizz ends the turn as
the command returns (a `PostToolUse` hook answering `continue: false`).

**Nothing the human asked can be lost.** Ending every turn on a file edit lost the answer in 6 of 8 runs: the worker
was about to reply. So when the human wrote during the turn, the command is refused without a `reply`. An empty one is
allowed, and means the sign-off already answers them. Having to choose is also what stopped the repeating.

**What the hook leaves behind matters.** Its reason is written into the transcript, and the worker reads it on its next
turn. "The turn is over" made Haiku skip two later updates. "You rested here. The next message starts a new turn." did
not.

A worker that only has something to say just says it, and its turn ends as anywhere else.

### Where Frizz cannot end the turn

**Only Claude Code's turn is cut.** Codex's `turn/interrupt` drops a message the human sent while the turn ran and writes
"interrupted" into the transcript, so Frizz does not use it, and the other harnesses have nothing like the hook. There the
turn always goes on to one closing message. Told to write nothing in it, a live Codex wrote its whole sign-off again.

So on those harnesses **the closing message is what the worker says to the human**, and `reply` is not taught:

- An answer to the human is an ordinary message, with no command at all.
- `Nothing to add.` is drawn nowhere, and the thread rests where the last sign-off left it. A quiet wake is that one
  message.
- The command runs only when the file changes or the thread starts waiting on something, in the same call as the last
  piece of work, so it costs no request of its own.

A rest is read off the call that ran the command (`runsSignOff`), whatever else the call printed. Codex hands back a
command's output wrapped in JSON, and a worker may run something after it in the same call.

### Why a command and not the file tools, or a tool of its own

Claude Code asks for a read before an edit, and newer models may skip it when the read needs no permission. In real
threads since 2026-12-09 it refused 54 of 7,351 edits, 47 of them after a compaction. Workers reread files of their own
754 times without being asked to. The command never needs a read, and Frizz hands the file back after a compaction.

Raced on the made-up story of eight events, through the SDK, with a real compaction halfway (Opus three times, Sonnet
and Haiku twice each):

| Opus, over the story | Requests | Tokens written |
|---|---|---|
| Today's contract (earlier runs, no compaction) | 10 or 11 | about 3,600 |
| File tools, then a command to rest | 10 or 11 | about 4,800 |
| A `sign_off` tool, then a reply | 10 | about 2,800 |
| A `sign_off` tool carrying the reply | 8 | about 2,900 |
| **A command carrying the reply** | 8 | about 3,400 |

Eight is the fewest possible: one per event. The tool writes less than the command, about 60 tokens an event. The
command wins anyway, because a worker reaches Frizz through one command line on every harness (2026-10-11,
`ARCHITECTURE.md`), and a tool in the model's registry is carried by every request.

With the final wording, eight more runs (six with the command, two with the tool): all eight answered the human, none
said the same thing in both places, and seven took exactly one request an event. One Sonnet run took two more. Haiku
makes a needless edit on one quiet wake in most runs, whichever way it writes.

### Live, against today's contract

One story played through a running Frizz (2026-12-25), the same for every worker: fix a small importer, answer a question
about it, check for a file on a timer and say nothing, ask about refunds, add a flag, take a second message on the way,
be compacted, answer again, wrap up.

| | Requests | Tokens read | Tokens written |
|---|---|---|---|
| Claude, today | 22 | 1.76M | 7,100 |
| **Claude, one sign-off** | 16 and 19 | 1.03M and 1.23M | 8,100 and 8,600 |
| Codex, today | 26 | 1.27M | 3,000 |
| **Codex, one sign-off** | 27, 29 and 30 | 1.01M, 1.09M and 1.12M | 2,700 to 3,200 |

Every message the human wrote was answered, and every file told the whole thread at the end. Codex spends no request on
the sign-off itself; what it saves is reading, because this contract is about half as long as today's.

These runs are where the finer rules come from. Each of them cost a live worker a request or more before it was one:

- `waiting` may name nothing, so a timer and the rest fit in one call.
- A timer is over once its wake is handed to the worker, not when its row is settled a pass later. And a thread goes
  back to where it stood when its wait came to nothing, even one that has no sign-off yet.
- An edit's own blank lines stand, a `to` that is only a closing fence means that whole line, and an edit may not leave
  half of a question behind.

### Considered: a file any message can include, and a message that becomes the file

Two looser designs, raced on the same story and harness (2026-12-25).

**Agents may include a file in a message** (`<!-- include notes.md -->`, drawn as the file is now), and nobody tells them
to keep one sign-off. In seven runs (Opus three, Sonnet two, Haiku two) none ever used it. After the correction all
seven still had the wrong number on screen above it, and six had the same question on screen twice. It is the
cheapest: about 2,100 tokens for Opus, against 3,400 for the command. The pile is what costs least to write.

**The first sign-off is an ordinary message, and becomes the file at the first edit.** Opus did it cleanly all three times.
Three of the other four runs stumbled at the hand-over: one Sonnet had not marked its message, so there was nothing to
edit, and both Haikus left the wrong number in. The file from the start has no hand-over.

In real threads since 2026-12-09, 481 of 697 threads that signed off did so more than once.

## Where it lives

- **Shared:** `sign-off-file.ts` (edits, and how the file reads into prose, cards and steps), `signed-off.ts` (what the
  command prints).
- **Server:** `sign-off-save.ts` (the command), `sign-off-files.ts` (the versions, the questions and steps in them, the
  fence), `sign-off-mode.ts` (the stamp), `sign-off-projection.ts` (how the chat reads it), `workerPromptSignOff.ts` (the
  contract), `backend/claude-worker-hooks.ts` (ends the turn, and refuses a sub-agent, whose shell acts as its parent's
  thread).
- **Web:** `lib/signOffFile.ts` (what the closed chat draws), `components/SignOffRows.tsx`, `lib/heldQuestions.ts`,
  `lib/signOffPlace.ts`.
- **Command line:** `frizzctl signoff`. `frizzctl done`, a chat's ` ```question ` fence and `steps:` are refused on such a
  thread, each naming the file instead.

`packages/web/src/components/signOffFile.e2e.test.ts` plays it on a real stack.

## If it becomes the default

Once no thread is left on the old contract, these can go:

- `signoff-completeness.ts`, most of `sign-offs.ts` and the web's `signOffs.ts`: which messages are sign-offs, and
  which one is kept.
- `restatedFences.ts` and the placing half of `questionShadow.ts`: one card for a question asked, copied and
  referenced in several messages.
- `id:`-only references, `frizzctl unask` as a step of its own, the `done` ledger and the closing fences.

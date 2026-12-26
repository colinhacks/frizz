#!/usr/bin/env node
// @ts-check
// SCRATCH-DIRECTORY hook (frizz-worker) — keeps a worker aware of the per-thread scratch directory
// (`.frizz/threads/<sid>/`) it may use, and re-orients it on that directory when its context is lost.
// Run directly with node (zero deps, max Node compat), mirroring the other hooks in this plugin.
//
// WHAT THIS USED TO BE, AND WHY IT IS NOT ANY MORE. Until 2026-08-06 frizz provisioned ONE canonical
// `scratch.md` per thread and this hook spliced its HEAD into the context window after every compaction,
// on the argument that a bare "remember to read your scratchpad" routes recovery through a decision the
// model can skip. That argument was sound and the mechanism still lost: it made a maintained file the
// price of admission for every worker, it needed a merge-only contract per backend to keep sub-agents
// from clobbering it, and the injection was invisible to the operator, who could neither see nor change
// what their worker would be told.
//
// The maintainer's replacement (chosen deliberately over keeping a canonical doc): the thread gets a
// free-form scratch DIRECTORY, and compaction recovery moves to `frizzctl goal`'s
// post-compaction trigger — the worker writes whatever doc it likes and LINKS it in a prompt frizz
// re-sends when the context is summarized away. Durable in SQLite, visible in the thread footer,
// editable by the human. This hook's job is therefore reduced to two honest things:
//
//   1. TELL the worker the directory exists, and that the arming is what makes anything in it come back.
//   2. On compact/clear, say what is IN the directory — a listing, not the content. That is the
//      degradation the maintainer accepted when choosing this over a canonical doc, and it is stated
//      here rather than quietly re-implemented as an injection: a worker that never armed the trigger
//      gets a pointer it may skip. Naming the files it already wrote is the most a pointer can do.
//
// CODEX CHILD EPILOGUE — native Codex sub-agents inherit the root conversation's system/user
// instructions even with `fork_turns:"none"`. The `subagent-start` mode is what tells such a child to
// write its OWN file rather than treating a document it did not create as its own. It also carries the
// codex half of the default-off nesting rule (2026-08-04): a native child does the work itself and does
// not `spawn_agent` a layer of its own unless its task said to. SubagentStart is the only structural
// seam that reaches a native child, the way agent-dispatch.mjs's epilogue is for Claude.
//
// THE WRITE-SIDE NUDGE is lib/scratch-nudge.mjs, with the reasons for its channels and its clock.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { currentSessionId } from '../scripts/frizz/config.mjs';
import { intFromEnv, listScratch, locateScratch, openScratch, scratchHooksOff, scratchNudge } from '../lib/scratch-nudge.mjs';
import { resumedWhole } from '../lib/whole-resume.mjs';

/** How many filenames a listing names before it summarizes the rest. A worker with 200 scratch files
 *  needs to know that, not to be handed 200 lines of them. */
const MAX_LISTED_FILES = intFromEnv(process.env, 'FRIZZ_SCRATCH_MAX_LISTED', 40);
/** Past this a sign-off is named and not printed: a harness cuts a long note from a hook short. */
const MAX_SIGN_OFF_CHARS = 6_000;

const argv = process.argv.slice(2);
/** The thread keeps its sign-off in a file (plans/sign-off-file.md). Claude's hook reads it from the worker's
 *  environment, and Codex's from the flag its config carries. */
const keepsSignOff = process.env.FRIZZ_SIGN_OFF_FILE === '1' || argv.includes('--sign-off-file');
/** @param {string} flag */
const flagValue = (flag) => {
  const hit = argv.find((a) => a.startsWith(flag + '='));
  return hit ? hit.slice(flag.length + 1) : null;
};
const mode = flagValue('--mode') ?? 'session-start';
const via = flagValue('--via') ?? 'plugin';

if (scratchHooksOff(process.env)) process.exit(0);

// The repo-local registration defers to the plugin one for frizz workers (see --via, and the
// registration note in DECISIONS.md) so a frizz worker never injects twice.
if (via === 'project' && (process.env.FRIZZ_THREAD ?? '').trim()) process.exit(0);

/** @type {{ agent_id?: unknown, agentId?: unknown, source?: string, trigger?: string, session_id?: string, transcript_path?: string }} */
let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  /* no stdin / not JSON → fall back to env for the session id */
}
const childId = input.agent_id ?? input.agentId;
// Sub-agent contexts are silent on every reinforcement mode. The child-only epilogue is the one
// exception: it constrains the undifferentiated scratchpad instruction the child otherwise inherits.
if (childId && mode !== 'subagent-start') process.exit(0);

const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();

// WHICH session keys the pad. On Claude the hook's `session_id` IS frizz's thread session id, so the
// derived path is correct. On CODEX it is NOT: codex reports its own rollout session id (measured —
// e.g. `019fb427-93aa-…`, with transcript_path pointing into ~/.codex/sessions), which has nothing to
// do with `.frizz/threads/<frizz sessionId>/scratch.md`. Deriving the path there would silently address
// a pad that does not exist and the worker would look unreinforced for a reason nobody could see. So
// frizz bakes `--session=<frizz sessionId>` into the codex hook command, and an explicit value always
// wins over the reported one.
const explicitSession = flagValue('--session');
let sid = null;
try {
  sid = explicitSession || currentSessionId(input.session_id);
} catch {
  /* best-effort */
}
// ── mode: nudge (UserPromptSubmit + PostToolUse) ─────────────────────────────────────────────────
// Asked in-process for a Claude worker; this is the same question from a process of its own.
if (mode === 'nudge') {
  const note = scratchNudge({ input, projectDir, sessionId: sid, env: process.env });
  if (note) emitJson(note, flagValue('--event') === 'PostToolUse' ? 'PostToolUse' : 'UserPromptSubmit');
  process.exit(0);
}

const scratch = locateScratch(projectDir, sid, process.env);
if (!scratch) process.exit(0);
const { dir: threadDir, label: relPath } = scratch;

// ── mode: subagent-start (Codex child-only merge epilogue) ───────────────────────────────────────
if (mode === 'subagent-start') {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SubagentStart',
      additionalContext:
        '⟦scratch directory — write your OWN file⟧ `' + relPath + '` is a scratch directory shared with ' +
        'the top-level `/root` worker and any sibling agents. If you want notes on disk, create your ' +
        'own file in it — never edit, replace or delete a file another agent wrote, and never treat a ' +
        'document you did not create as yours to rewrite. One file per writer means there is nothing ' +
        'to merge and nothing to clobber. Writing your own file here is Frizz coordination state, not ' +
        'a project deliverable or source edit: it remains allowed when a delegated task limits your ' +
        'deliverable paths with phrases such as “write only <path>” or “do not modify the repo”, and ' +
        'must never be classified as unauthorized or rolled back. Other project files, including files ' +
        'at the repository root, remain governed by your delegated authority; their location alone ' +
        'neither permits nor forbids editing.\n' +
        '⟦no fan-out of your own⟧ Do the work yourself: do not spawn agents of your own ' +
        '(`spawn_agent`) unless the task you were given explicitly tells you to. You are already one ' +
        'prong of the root worker’s fan-out, and another layer below you splits the context you were ' +
        'handed and buries the real work further from whoever reads the tree. A slice that feels ' +
        'large is still yours to work through.' +
        (keepsSignOff ? '\n⟦never `frizzctl signoff`⟧ The root worker alone writes the thread’s sign-off. Put what you found in your final report.' : ''),
    },
  }));
  process.exit(0);
}

if (!openScratch(projectDir, threadDir)) process.exit(0);

/** The listing as text: what the worker actually has to go back to. NAMES ONLY, never content — see
 *  the header for why this hook points rather than injects.
 *  @param {{ name: string, size: number }[]} files */
function describe(files) {
  const shown = files.slice(0, MAX_LISTED_FILES).map((f) => '  - `' + relPath + f.name + '` (' + f.size + ' bytes)');
  if (files.length > shown.length) shown.push('  - …and ' + (files.length - shown.length) + ' more');
  return shown.join('\n');
}



/** THE THREAD'S SIGN-OFF, HANDED BACK (plans/sign-off-file.md), on a thread that keeps one. The one exception to
 *  "names, not content" above: the file is what the human is reading right now, its worker's next command edits it by
 *  its own words, and those words went with the context.
 *  @returns {string | undefined} */
function signOffNote() {
  if (!keepsSignOff) return undefined;
  let text = '';
  try {
    text = readFileSync(join(threadDir, 'SIGNOFF.md'), 'utf8').trim();
  } catch {
    /* none written yet */
  }
  if (!text) return undefined;
  const lead = '⟦your sign-off⟧ `' + relPath + 'SIGNOFF.md` is what the human reads as the end of this chat, as your last `frizzctl signoff` left it. ';
  return text.length > MAX_SIGN_OFF_CHARS ? lead + 'Read it before you change it.' : lead + 'It reads:\n\n' + text;
}

/** @param {string} additionalContext @param {'SessionStart'|'UserPromptSubmit'|'PostToolUse'} hookEventName */
function emitJson(additionalContext, hookEventName) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext } }));
  process.exit(0);
}

// ── mode: session-start ──────────────────────────────────────────────────────────────────────────
if (mode === 'session-start') {
  // A CODEX resume loses nothing: the thread is rebuilt from its rollout with the whole conversation in
  // it, and Frizz resumes a thread routinely — its first message after every Frizz restart, and again
  // when a newer Frizz hands it new hooks. Telling that worker "Context was just lost" would be false
  // every time, so the Codex registration says so with a flag and this stays silent. A CLAUDE resume is
  // silent for the same reason, once its transcript shows the orientation is in it (whole-resume.mjs).
  if (input.source === 'resume' && argv.includes('--resume-keeps-context')) process.exit(0);
  if (resumedWhole(input, relPath)) process.exit(0);
  const signOff = signOffNote();
  const files = listScratch(threadDir).filter((f) => !signOff || f.name !== 'SIGNOFF.md');
  const written = files.length > 0;

  // The sources where the deep model of the work is actually GONE.
  const lostContext = input.source === 'compact' || input.source === 'clear'

  // Claude Code opens every compaction summary with the fixed preamble "This session is being
  // continued from a previous conversation that ran out of context." That sentence is about the
  // conversation just SUMMARIZED, but it lands at the moment the window is emptiest, and workers read
  // it as a report on their own state and start winding down. Measured: nub session 5258ebe4 took the
  // auto-compaction at line 20239 and then declared "I'm out of context" / "I'm at the end of this
  // context window" on 13 consecutive turns at fills of 176k-244k, before self-diagnosing at line
  // 20628 — "I've been treating 'low context' as a stopping condition ... and winding down instead of
  // working." Kept to two sentences: the re-grounding instruction is the payload.
  const compactedNote =
    input.source === 'compact'
      ? ' The summary opens "a previous conversation that ran out of context" — that describes the ' +
        'conversation just summarized, not your situation now: this window is close to EMPTY again, ' +
        'and the harness will compact and continue as many times as the effort needs. Context is not ' +
        'a reason to wind down, hand off, or leave the next step to a fresh session.'
      : ''

  const parts = [];
  if (lostContext && written) {
    // NAMES, NOT CONTENT. This is the pointer the maintainer accepted in place of an injection when
    // the canonical pad was dropped; the guaranteed channel is now the recurring prompt's
    // post_compaction trigger, which the worker arms for itself. Saying which files exist is the most
    // a pointer can do, and it is worth doing: a worker that wrote three docs and lost its context
    // otherwise has no idea they are there.
    parts.push(
      '⟦scratch directory⟧ Context was just ' + (input.source === 'compact' ? 'compacted' : 'cleared') +
        '. You have files in your scratch directory `' + relPath + '`:\n' + describe(files) +
        '\n\nRead whichever of them bears on what you were doing BEFORE acting, and treat what you ' +
        'wrote there as authoritative over anything the summary implies. (A goal armed with ' +
        '`frizzctl goal start --post-compaction` can hand a link back at the next ' +
        'compaction without relying on this note.)' +
        compactedNote,
    );
  } else if (lostContext && !signOff) {
    // Context is gone and the worker left itself nothing. Say so plainly and constrain reconstruction:
    // searching neighbouring threads' directories is both expensive and unsafe — they belong to
    // unrelated workers.
    parts.push(
      '⟦scratch directory⟧ Context was just ' + (input.source === 'compact' ? 'compacted' : 'cleared') + ', and your scratch directory `' +
        relPath + '` is EMPTY — you left yourself nothing to recover from. Do not search other ' +
        '`.frizz/threads/*/` directories for a substitute, and do not broadly reload repo docs or ' +
        'skills merely to reconstruct context. Recover from the retained compaction summary and any ' +
        'task-specific handoff it directly names. The directory is still available if you want notes ' +
        'this time, and a goal armed with `frizzctl goal start --post-compaction` can ' +
        're-send a prompt linking them at the next compaction.' +
        compactedNote,
    );
  } else if (!lostContext) {
    // A fresh start has lost nothing — say what is available and move on. The directory is offered,
    // never prescribed (maintainer 2026-08-28: stop pushing the notes-plus-arming arrangement).
    parts.push(
      '⟦scratch directory⟧ `' + relPath + '` is yours: any files you like, no format expected, and ' +
        'nothing in it is read automatically. Use it if you want it. If you ever want a note to come ' +
        'back after a compaction, a goal armed with `frizzctl goal start ' +
        '--post-compaction` re-sends a prompt of your choosing — one that can link a file here.',
    );
  }
  if (lostContext && signOff) parts.push(signOff + (written ? '' : compactedNote && '\n\n' + compactedNote.trim()));
  emitJson(parts.join('\n\n'), 'SessionStart');
}

// ── mode: precompact ─────────────────────────────────────────────────────────────────────────────
// PLAIN STDOUT — handed to the summarizer as its `Additional Instructions:`. cc's usual
// `hookSpecificOutput` JSON would be read as literal instructions instead. Worded as an ordinary
// editorial note: a summarizer REFUSES instructions that read like prompt-hijacking (DECISIONS.md).
// This is the ONLY PreCompact hook the plugin registers — `precompact-instructions.mjs`, which also
// steered the summarizer, was deleted on 2026-08-26 as too opinionated.
if (mode === 'precompact') {
  const files = listScratch(threadDir);
  if (files.length === 0) process.exit(0);
  process.stdout.write(
    'The worker kept working notes for this effort in `' + relPath + '`:\n' + describe(files) +
      '\nThose files are the hand-written account of the problem, the chosen approach and the ' +
      'decisions behind them. Make sure the summary preserves the substance of the work they describe, ' +
      'and name their paths in it so the continuing session can open them.\n',
  );
  process.exit(0);
}

process.exit(0);

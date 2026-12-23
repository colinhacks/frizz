// @ts-check
// WHERE A SESSION'S SCRATCH DIRECTORY IS, WHAT IS IN IT, AND THE NUDGE TO WRITE THERE.
//
// Shared by the two things that speak about it. hooks/scratchpad.mjs is a process Claude Code or Codex
// starts, for the rare moments (a session start, a compaction). The nudge is asked after EVERY tool call, so
// a Claude worker's daemon asks it in-process (packages/server/src/backend/claude-worker-hooks.ts); as a
// Node process of its own it cost 120-160 ms of CPU each time, nearly always to say nothing (2026-12-22).
// `--mode=nudge` stays for a session with no daemon to ask: a plain `claude` in this repo, and one from
// before the change.
//
// THE WRITE-SIDE NUDGE — two channels:
//   UserPromptSubmit — the turn boundary.
//   PostToolUse      — MID-TURN, and this is the one that matters. A frizz worker runs enormous
//                      autonomous turns (dozens of tool calls between human prompts), so a
//                      turn-boundary-only nudge can miss an entire session's worth of work. PostToolUse
//                      additionalContext was verified live against cli 2.1.220: a real session quoted a
//                      sentinel injected after a Bash call. Both channels share one state file, so the
//                      interval is global — firing per tool call does NOT multiply the nudges.
//
// NO HOOK FIRES ON CONTEXT PRESSURE — measured, not assumed. Claude Code 2.1.220 exposes 31 hook
// events and not one of them signals an approaching context limit; no hook input carries a token
// count at all (the docs say plainly: poll the transcript yourself). So this computes the fill
// itself from the transcript's newest usage record — `input + cache_creation + cache_read` is the
// live context size — reading only the file's TAIL, since transcripts reach tens of megabytes.
//
// STALENESS IS GROWTH SINCE THE LAST WRITE, never an absolute threshold: the window size is not
// knowable from a hook (a real compaction in this project fired at preTokens 935,291 on a 1M-window
// session, while a 200k session compacts near 160k). Growth is window-independent and self-resetting.
//
// NOT A BLOCKING GATE. A Stop hook could refuse to let the worker rest until it writes, and that was
// tried and REMOVED on 2026-07-02 (maintainer's call): the block-until-file-edited nag forced even
// trivial workers into Read/Edit dances that render as noise in the chat UI. This nudges; it never
// blocks.
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, readdirSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { projectFrizzDir, scratchDirLabel } from './project-frizz-dir.mjs';

/** @typedef {Record<string, string | undefined>} Env */

/** @param {Env} env @param {string} name @param {number} fallback */
export function intFromEnv(env, name, fallback) {
  const n = parseInt(String(env[name] ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Context-token growth since the last scratch write that marks the directory stale. 60k is ~a third of
 *  a 200k window and ~6% of a 1M one: frequent enough that a long effort is reminded while there is
 *  still something to record, rare enough not to be chatter. Also the first-write trigger — an EMPTY
 *  directory has no write to count from, so its baseline is the first reading this hook took, and the
 *  first nudge lands once the session has added 60k tokens of its own to what it opened on. */
const STALE_TOKENS = 60000;

// ALWAYS ON — deliberately not settings-gated. The scratchpad is the CANONICAL document for a thread,
// so re-grounding on it after a compaction is not an opinion a project opts into; it is what makes the
// pad worth writing at all. An earlier revision put this behind an opt-in setting that defaulted OFF,
// which meant the default worker got nothing back after a compaction — the exact failure the pad
// exists to prevent (maintainer's correction: the thing that should be opt-in is the FORK-based
// auto-updating, not the re-grounding).
//
// The escape hatch is an env var, not a setting, because it is for a one-off ("this session is doing
// something where the injection is in the way"), not a project posture. Anything affirmative-looking
// is ignored: only an explicit off value disables.
/** @param {Env} env @returns {boolean} */
export function scratchHooksOff(env) {
  return /^(off|0|false|no|disabled)$/i.test((env.FRIZZ_SCRATCHPAD_HOOK ?? '').trim());
}

/**
 * This session's scratch directory and how a worker is told it, or null where there is none to name: no
 * session id to key it by (an unkeyed pad would bleed between sessions), or a home project whose Frizz
 * folder cannot be told (project-frizz-dir.mjs). Nothing is created.
 * @param {string} projectDir @param {string | null} sessionId @param {Env} env
 * @returns {{ dir: string, label: string } | null}
 */
export function locateScratch(projectDir, sessionId, env) {
  if (!sessionId) return null;
  const frizzDir = projectFrizzDir(projectDir, env);
  if (!frizzDir) return null;
  return { dir: join(frizzDir, 'threads', sessionId), label: scratchDirLabel(projectDir, sessionId, env) ?? '' };
}

/**
 * Make sure the directory is there, so a first Write lands. False when the project folder itself has gone.
 *
 * Claude Code fixes CLAUDE_PROJECT_DIR when the session starts, so it still names the old path after
 * the project's folder is renamed. Writing there would `mkdir -p` an empty stub of the old folder, and
 * Claude Code then moves the session's working directory into that stub. A folder that has gone gets
 * nothing: Frizz leaves a link at the old path while a worker from before the rename runs, and retires
 * the worker into the new folder at its next rest (packages/server/src/project-relocation.ts).
 * @param {string} projectDir @param {string} dir @returns {boolean}
 */
export function openScratch(projectDir, dir) {
  if (!existsSync(projectDir)) return false;
  // Frizz's dispatcher already provisions this for a real thread; this only covers a session that
  // started outside a dispatch.
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    /* a read-only or racing FS just means the agent's Write creates it instead */
  }
  return true;
}

/** The worker's own files in the scratch directory, newest first — name, size, and how long ago it was
 *  touched. Dotfiles are excluded: frizz keeps its own per-thread bookkeeping in here
 *  (`.scratchpad-state.json`), and reporting that back to the worker as its own notes would be a lie.
 *  @param {string} dir
 *  @returns {{ name: string, size: number, mtimeMs: number }[]} */
export function listScratch(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    try {
      const st = statSync(join(dir, name));
      if (!st.isFile()) continue;
      out.push({ name, size: st.size, mtimeMs: st.mtimeMs });
    } catch {
      // vanished between the listing and the stat — simply not listed
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** Live context fill in tokens from the transcript's newest usage record, or null.
 *  Reads only the TAIL — transcripts reach tens of megabytes, and on PostToolUse this runs after
 *  every single tool call. Scanning backwards means the one line the tail read may have cut in half
 *  is reached last, and its parse failure is simply skipped.
 *  @param {string} path */
function contextTokens(path) {
  let fd = null;
  try {
    const size = statSync(path).size;
    const want = Math.min(size, 128 * 1024);
    const buf = Buffer.alloc(want);
    fd = openSync(path, 'r');
    readSync(fd, buf, 0, want, size - want);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      const u = rec?.message?.usage;
      if (!u) continue;
      const n =
        (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

/** @param {string} statePath @returns {{ mtimeMs?: number, tokensAtWrite?: number, tokensAtNudge?: number }} */
function readState(statePath) {
  try {
    const s = JSON.parse(readFileSync(statePath, 'utf8'));
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
}
/** @param {string} statePath @param {{ mtimeMs?: number, tokensAtWrite?: number, tokensAtNudge?: number }} s */
function writeState(statePath, s) {
  try {
    writeFileSync(statePath, JSON.stringify(s) + '\n');
  } catch {
    /* best-effort — a lost state file costs at most one extra nudge */
  }
}

/**
 * The note to add to this session's context after a tool call or at a new prompt, or null to say nothing.
 * Answers one question: has the context moved on since the scratch directory was last written?
 * @param {{
 *   input: { agent_id?: unknown, agentId?: unknown, transcript_path?: unknown },
 *   projectDir: string, sessionId: string | null, env: Env,
 * }} call
 * @returns {string | null}
 */
export function scratchNudge({ input, projectDir, sessionId, env }) {
  // Sub-agent contexts are silent: the directory is the thread's.
  if (scratchHooksOff(env) || input.agent_id || input.agentId) return null;
  const scratch = locateScratch(projectDir, sessionId, env);
  if (!scratch || !openScratch(projectDir, scratch.dir)) return null;
  const staleTokens = intFromEnv(env, 'FRIZZ_SCRATCHPAD_STALE_TOKENS', STALE_TOKENS);
  const statePath = join(scratch.dir, '.scratchpad-state.json');
  const relPath = scratch.label;

  const tokens = typeof input.transcript_path === 'string' && input.transcript_path ? contextTokens(input.transcript_path) : null;
  // No readable usage yet, or an unparseable transcript → say nothing. The nudge is an optimization;
  // silence is always safe.
  if (!tokens) return null;

  const files = listScratch(scratch.dir);

  // The NEWEST write across the whole directory is the clock. A worker with several docs has "written
  // recently" if it touched ANY of them — the nudge asks whether the effort is being recorded at all,
  // not whether one particular file moved. Zero when the directory is empty.
  const mtimeMs = files.length ? Math.max(...files.map((f) => f.mtimeMs)) : 0;

  let state = readState(statePath);
  // A changed mtime means something was just written — rebase the baseline to NOW and go quiet. This is
  // also the first-ever observation, and it is why a fresh write buys a full interval of silence. It
  // fires for a human's hand-edit exactly as for the agent's Write: both are just an mtime change.
  if (state.mtimeMs !== mtimeMs) {
    state = { mtimeMs, tokensAtWrite: tokens, tokensAtNudge: 0 };
    writeState(statePath, state);
  }

  // An EMPTY directory counts from the first reading too (`tokensAtWrite`, set above the first time this
  // looked), never from zero. A session opens on a fixed context of its own, the system prompt, the tool
  // schemas and the project's instructions, which is already more than the interval: counted from zero,
  // the "empty" note went out after the first tool call of nearly every session, about nothing the
  // worker had done.
  const baseline = state.tokensAtWrite ?? tokens;
  const grown = tokens - baseline;
  if (grown < staleTokens) return null;
  // Space repeat nudges by the same interval. Both channels share this state, so firing on every tool
  // call does not multiply reminders — it only makes the existing budget land sooner and mid-turn.
  if (state.tokensAtNudge && tokens - state.tokensAtNudge < staleTokens) return null;

  writeState(statePath, { ...state, tokensAtNudge: tokens });

  // The stale note reports the growth since the last write; the empty one, how deep the session is.
  const k = Math.round((mtimeMs ? grown : tokens) / 1000);
  return mtimeMs
    ? '⟦scratch notes stale⟧ Your context has grown ~' + k + 'k tokens since you last wrote anything ' +
        'in `' + relPath + '`. Top the notes up in passing if you still want them current (a goal ' +
        'armed with `frizzctl goal start --post-compaction` can link them). This is a background note, NOT a task and ' +
        'NOT a reason to pause: do not stop working to service it, and never end a turn on it while ' +
        'the human\'s instruction still has parts left.'
    : '⟦scratch directory empty⟧ This session is ~' + k + 'k tokens deep and `' + relPath + '` is ' +
        'empty. That is fine — notes are optional and writing them is not doing the work. The ' +
        'directory is available if you want notes, and `frizzctl goal start ' +
        '--post-compaction` can re-send a prompt linking them after a compaction. This is a ' +
        'background note, NOT a task and NOT a reason to pause: keep going with what you were asked to do.';
}

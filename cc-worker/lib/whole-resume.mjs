// @ts-check
// A RESUMED CLAUDE SESSION HAS LOST NOTHING: `claude --resume` puts the whole conversation back, with the
// orientation this plugin wrote at its start still in it. Frizz resumes a thread as a matter of course,
// many times a day, whenever one that gave its process back takes its next message (thread-hibernation.ts).
// Until 2026-12-22 every one of those wakes told the worker its context was gone and its notes were empty,
// which was false, and left a second copy of the orientation in the conversation for good (one thread had
// collected 142,000 characters of them). So a hook asks here first, and says nothing.
//
// Whether the orientation is there is read off the transcript, not assumed: a FORK is a resume too, and its
// conversation is another thread's, naming that thread's scratch directory and not its own.
import { closeSync, openSync, readSync } from 'node:fs';

// The orientation is the first thing in a session, within 3 KB of the start in all 342 worker transcripts
// of the five days to 2026-12-22.
const HEAD_BYTES = 64 * 1024;

/** Whether this session start is a resume whose conversation already names `label`, the scratch directory
 *  of this very session. Anything it cannot read answers no, and the hook speaks.
 *  @param {{ source?: unknown, transcript_path?: unknown }} input
 *  @param {string} label */
export function resumedWhole(input, label) {
  if (!label || input.source !== 'resume' || typeof input.transcript_path !== 'string') return false;
  let fd = null;
  try {
    fd = openSync(input.transcript_path, 'r');
    const head = Buffer.alloc(HEAD_BYTES);
    return head.toString('utf8', 0, readSync(fd, head, 0, HEAD_BYTES, 0)).includes(label);
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

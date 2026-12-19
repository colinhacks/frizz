// How every detached daemon's small JSON files reach disk, shared by all three daemon families (the
// Claude session broker, the Codex app-server daemon and native listener, the ACP agent daemon): the
// record that says a daemon is up, the identity it leaves behind, the mark of a planned retirement and
// the exit breadcrumb.
//
// Each of them is read by another process at a moment nobody coordinates, so a reader must only ever see
// a whole file. `writeFileSync` on the path itself does not give that: it empties the file and then fills
// it, and a reader landing in between gets zero bytes. Every reader here takes unparseable JSON for "there
// is no such file", so a torn read is silent and wrong:
//   - a live daemon's record reads as "no daemon", and a second one is forked for the same session;
//   - the last-known identity reads as "unknown daemon", and a death whose cause IS recorded is reported
//     as "left no exit record". A dying broker and the server rewrite that file at the same instant, so
//     this one happened for real: 16 of 144 runs on a starved machine, every one with a zero-byte read.
//
// So the text goes to a sibling file first and is renamed over the path, which replaces it in one step.
import { renameSync, unlinkSync, writeFileSync } from "node:fs"

/** Write `text` to `path` so that a concurrent reader sees the old file or the new one, never part of
 *  either. Throws when it cannot be written at all; a caller for whom the file is optional catches.
 *
 *  The sibling is named by pid because two processes may write one path at once, and it does not end in
 *  `.json`, which is how the hosts enumerate a directory of records. */
export function writeDaemonRecord(path: string, text: string, options: { mode?: number } = {}): void {
  const partial = `${path}.${process.pid}.partial`
  try {
    writeFileSync(partial, text, options)
  } catch (error) {
    // A full disk, a missing directory: whatever record is already there is whole, so it stays.
    try { unlinkSync(partial) } catch {}
    throw error
  }
  try {
    renameSync(partial, path)
  } catch (error) {
    try { unlinkSync(partial) } catch {}
    // Windows refuses a rename over a file another program holds open without sharing it (a virus
    // scanner, for one). There a file a reader might catch half-written is still better than no file.
    if (process.platform !== "win32") throw error
    writeFileSync(path, text, options)
  }
}

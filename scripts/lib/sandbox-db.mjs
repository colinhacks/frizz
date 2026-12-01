// WHERE A SANDBOX'S DATABASE IS — the one answer, for every seed and verify script.
//
// Frizz kept one SQLite file per project until 2026-08-27 (`~/.frizz/projects/<id>/ui.db`); the
// singleton made that a vestige of the one-server-per-repo era and it became ONE file for the machine
// at `~/.frizz/ui.db`, every row tagged with its `project_id` (packages/server/src/frizz-db.ts).
//
// Fifty-three scripts under `scripts/` each carried their own hand-written copy of the old path — three
// different spellings of it — so the cutover moved the database and left every one of them throwing
// "no ui.db under …/.frizz/projects — is the stack booted?" against any current sandbox. That is the
// same failure as the awaiting card's two renderers, one layer down: a fact duplicated by hand in N
// places, and the source of truth moved out from under all of them. The fix is not to sweep the new
// path into fifty-three files, which rebuilds the problem — it is for the fact to have one home.
//
// The PRE-CUTOVER layout is still read, so a sandbox kept from an older build still seeds.

import { execFileSync } from "node:child_process"
import { existsSync, globSync, readFileSync } from "node:fs"
import { basename, join } from "node:path"

/**
 * Resolve a sandbox HOME's database and the project rows belong to.
 *
 * @param {string} home - the sandbox HOME an adhoc stack printed (`--home=…`).
 * @returns {{ db: string, stateDir: string, projectId: string, hasProjectId: boolean, unified: boolean }}
 *   `db` the file to hand `sqlite3`; `stateDir` the project's own directory, which still holds the
 *   broker records and sockets under BOTH layouts; `projectId` the launcher's id (its directory name);
 *   `hasProjectId` whether the `session` table carries the column, so a caller's INSERT can supply it
 *   on the unified schema and omit it on the legacy one.
 * @throws if the stack has not booted far enough to have created either.
 *
 * `projectId` is the LAUNCHER's: the project an unprefixed `/_frizz/rpc/…` call reaches, which is the
 * one every seed's RPC writes land on. The running server names it in `~/.frizz/server.lock`. Until
 * 2026-12-01 this took the FIRST directory under `projects/` instead, which is the launcher's only
 * while it is the sole one: on a stack booted with `--also-project`, a tenant whose id sorted first
 * got the rows, and `seed-done-thread.mjs` then failed `setThreadState` with "no session registered
 * for done-thread" against the launcher. A caller that wants a TENANT's rows knows which id it wants
 * and should name it rather than discover it here (see scripts/seed-question-at-current-rest.mjs, or
 * seed-console-bands.mjs's `--project=<id>=<dir>`).
 */
export function resolveSandboxDb(home) {
  if (!home) throw new Error("resolveSandboxDb: no --home given")
  const unifiedDb = join(home, ".frizz/ui.db")
  const unified = existsSync(unifiedDb)
  const db = unified ? unifiedDb : globSync(join(home, ".frizz/projects/*/ui.db"))[0]
  if (!db) throw new Error(`no ui.db under ${home}/.frizz — is the stack booted?`)
  // The broker records, sockets and per-project state live under `projects/<id>/` in BOTH layouts; only
  // the database moved. Under the legacy one that directory is the database's own parent.
  const stateDir = unified ? launcherStateDir(home) : join(db, "..")
  const projectId = basename(stateDir)
  const hasProjectId = execFileSync("sqlite3", [db, "PRAGMA table_info(session)"], { encoding: "utf8" }).includes("|project_id|")
  return { db, stateDir, projectId, hasProjectId, unified }
}

/**
 * The launcher's state directory under a unified sandbox: the one the server's `server.lock` names, or
 * the sole project directory when there is no lock to read (a `--keep` sandbox between boots).
 * Several directories and no lock is refused rather than guessed: a guess is how a seed wrote its rows
 * to a tenant (see `resolveSandboxDb`).
 */
function launcherStateDir(home) {
  const dirs = globSync(join(home, ".frizz/projects/*"))
  if (dirs.length === 0) throw new Error(`no project state dir under ${home}/.frizz/projects — is the stack booted?`)
  const lock = join(home, ".frizz/server.lock")
  const projectId = existsSync(lock) ? JSON.parse(readFileSync(lock, "utf8")).projectId : undefined
  if (projectId) return join(home, ".frizz/projects", projectId)
  if (dirs.length === 1) return dirs[0]
  throw new Error(`${dirs.length} projects under ${home}/.frizz/projects and no server.lock naming the launcher — is the stack running?`)
}

/**
 * The `project_id` column and its value for a `session` INSERT, as a prefix pair — empty strings on the
 * legacy schema, so one template literal works against both:
 *
 *   `INSERT INTO session (${cols}slug, …) VALUES (${vals}'${slug}', …)`
 *
 * @param {{ projectId: string, hasProjectId: boolean }} resolved - from `resolveSandboxDb`.
 */
export function sessionProjectColumns({ projectId, hasProjectId }) {
  return hasProjectId ? { cols: "project_id, ", vals: `'${projectId}', ` } : { cols: "", vals: "" }
}

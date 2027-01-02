import type { Cardinality, Materialize, ParamsArg, Query } from "reylo"
import type Database from "./sqlite.ts"

// ONE DATABASE, EVERY PROJECT — the seam that keeps a project's rows its own (2026-08-27).
//
// Frizz kept one SQLite file per project until this landed: `~/.frizz/projects/<id>/ui.db`, fifty-four
// of them on the maintainer's machine, each carrying its own copy of every table and its own unversioned
// migration state. A bad migration (the retired thread_watch table coming back with a new shape) left
// seven of them unopenable at once and the launch project among them, which aborted a restart; the
// maintainer's verdict was that the per-project file was a vestige of the one-server-per-repo era and
// should go. So every table now carries `project_id`, one file holds every project, and this module is
// how a tenant addresses only its own rows without every call site learning that.
//
// A ProjectScope wraps the SHARED connection for ONE project. `run` takes a statement written as a .sql
// file and binds the project id itself, so call sites never pass one. A statement that does not name
// `:project_id` does not typecheck here, and throws: a forgotten scope never reaches another project's
// thread. Until 2026-12-25 the scope also prepared SQL strings, and could check that only when they ran.
//
// WHAT THAT CANNOT SEE: a subquery. A statement with the outer WHERE scoped and the inner SELECT not would
// pass, and the inner one would then see every project. storage.isolation.test.ts is the net for that:
// every method is run against one project with an identical twin in another, and the twin's rows are
// compared before and after.
//
// `writes` counts every write through this scope. It is what storage.ts's memoised whole-table read
// invalidates on instead of `total_changes()`: the connection is shared, so that counter moves for
// every project's writes and would re-read this project's rows whenever ANY project wrote. A write to
// this project's rows can only come through this scope (or through a raw `db.exec`, which the boot
// repairs are — and they run before any cache exists), so the count is exact for the one connection.

export interface ProjectScope {
  readonly projectId: string
  /** The shared connection. Raw access: nothing run here is scoped. */
  readonly db: Database
  /** Runs a query written as a .sql file, bound to this project. One that does not name `:project_id`
   *  does not typecheck, and throws. */
  run<Params extends { project_id: string }, Row, C extends Cardinality>(
    query: Query<Params, Row, C, "sqlite", any>,
    ...params: ParamsArg<Omit<Params, "project_id">>
  ): Materialize<Row, C>
  /** How many writes this scope has made — see the note above. */
  writes(): number
}

/** How many rows a write returned: what `.changes` said, which Reylo does not report. The statement ends
 *  in RETURNING, which gives a row for each one it wrote. */
export function written(rows: readonly unknown[] | object | null): number {
  return Array.isArray(rows) ? rows.length : rows === null ? 0 : 1
}

export function scopeDatabase(db: Database, projectId: string): ProjectScope {
  if (typeof projectId !== "string" || projectId.length === 0) throw new Error("a project scope needs a project id")
  let writes = 0
  return {
    projectId,
    db,
    run(query, ...[params]) {
      if (!query.params.includes("project_id")) {
        throw new Error(`unscoped statement run through a project scope: ${query.source ?? query.raw.trim().slice(0, 120)}`)
      }
      if (!query.readOnly) writes++
      return db.run(query, { ...params, project_id: projectId } as any)
    },
    writes: () => writes,
  }
}

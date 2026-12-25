// Written by `reylo generate:typescript` from queries/**/*.sql: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Query, QueryColumns } from "reylo";

/**
 * ```sql
 * UPDATE wake_delivery SET
 *   state = 'delivered', lease_owner = NULL, lease_until = NULL, last_error = NULL,
 *   delivered_at = :now, terminal_at = :now, updated_at = :now
 * WHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner
 * RETURNING id
 * ```
 */
export const acknowledgeWake = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "UPDATE wake_delivery SET\n  state = 'delivered', lease_owner = NULL, lease_until = NULL, last_error = NULL,\n  delivered_at = :now, terminal_at = :now, updated_at = :now\nWHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner\nRETURNING id\n",
  params: ["now","project_id","id","owner"],
  cardinality: "maybeOne",
  text: "UPDATE wake_delivery SET\n  state = 'delivered', lease_owner = NULL, lease_until = NULL, last_error = NULL,\n  delivered_at = ?, terminal_at = ?, updated_at = ?\nWHERE project_id = ? AND id = ? AND state = 'leased' AND lease_owner = ?\nRETURNING id",
  order: ["now","now","now","project_id","id","owner"],
  marks: [[124,125],[141,142],[157,158],[178,179],[189,190],[230,231]],
  inputs: {"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"owner":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/acknowledge_wake.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<acknowledgeWake.Params, acknowledgeWake.Row, "maybeOne", "sqlite", acknowledgeWake.QueryError> & QueryColumns<acknowledgeWake.Row> & {
  readonly source: string;
  readonly "~standard": acknowledgeWake.StandardQuery;
};
export declare namespace acknowledgeWake {
  type Params = { now: number; project_id: string; id: string; owner: string };
  type Row = { id: string };
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }] } }
}

/**
 * claim_wake minus the due check: see `adopt` in wake-store.ts.
 *
 * ```sql
 * UPDATE wake_delivery SET
 *   state = 'leased', attempts = attempts + 1, lease_owner = :owner, lease_until = :leaseUntil,
 *   last_error = NULL, sent_at = NULL, updated_at = :now
 * WHERE project_id = :project_id AND id = :id AND state = 'pending' AND attempts < :maxAttempts
 * RETURNING id
 * ```
 */
export const adoptWake = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "-- claim_wake minus the due check: see `adopt` in wake-store.ts.\nUPDATE wake_delivery SET\n  state = 'leased', attempts = attempts + 1, lease_owner = :owner, lease_until = :leaseUntil,\n  last_error = NULL, sent_at = NULL, updated_at = :now\nWHERE project_id = :project_id AND id = :id AND state = 'pending' AND attempts < :maxAttempts\nRETURNING id\n",
  params: ["owner","leaseUntil","now","project_id","id","maxAttempts"],
  cardinality: "maybeOne",
  text: "-- claim_wake minus the due check: see `adopt` in wake-store.ts.\nUPDATE wake_delivery SET\n  state = 'leased', attempts = attempts + 1, lease_owner = ?, lease_until = ?,\n  last_error = NULL, sent_at = NULL, updated_at = ?\nWHERE project_id = ? AND id = ? AND state = 'pending' AND attempts < ?\nRETURNING id",
  order: ["owner","leaseUntil","now","project_id","id","maxAttempts"],
  marks: [[149,150],[166,167],[219,220],[240,241],[251,252],[290,291]],
  inputs: {"owner":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":true},"leaseUntil":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":true},"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"maxAttempts":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/adopt_wake.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<adoptWake.Params, adoptWake.Row, "maybeOne", "sqlite", adoptWake.QueryError> & QueryColumns<adoptWake.Row> & {
  readonly source: string;
  readonly "~standard": adoptWake.StandardQuery;
};
export declare namespace adoptWake {
  type Params = { owner?: string | null; leaseUntil?: number | null; now: number; project_id: string; id: string; maxAttempts: number };
  type Row = { id: string };
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }] } }
}

/**
 * ```sql
 * UPDATE wake_delivery SET
 *   state = 'leased', attempts = attempts + 1, lease_owner = :owner, lease_until = :leaseUntil,
 *   last_error = NULL, sent_at = NULL, updated_at = :now
 * WHERE project_id = :project_id AND id = :id AND state = 'pending' AND next_attempt_at <= :now AND attempts < :maxAttempts
 * RETURNING id
 * ```
 */
export const claimWake = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "UPDATE wake_delivery SET\n  state = 'leased', attempts = attempts + 1, lease_owner = :owner, lease_until = :leaseUntil,\n  last_error = NULL, sent_at = NULL, updated_at = :now\nWHERE project_id = :project_id AND id = :id AND state = 'pending' AND next_attempt_at <= :now AND attempts < :maxAttempts\nRETURNING id\n",
  params: ["owner","leaseUntil","now","project_id","id","maxAttempts"],
  cardinality: "maybeOne",
  text: "UPDATE wake_delivery SET\n  state = 'leased', attempts = attempts + 1, lease_owner = ?, lease_until = ?,\n  last_error = NULL, sent_at = NULL, updated_at = ?\nWHERE project_id = ? AND id = ? AND state = 'pending' AND next_attempt_at <= ? AND attempts < ?\nRETURNING id",
  order: ["owner","leaseUntil","now","project_id","id","now","maxAttempts"],
  marks: [[84,85],[101,102],[154,155],[175,176],[186,187],[233,234],[250,251]],
  inputs: {"owner":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":true},"leaseUntil":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":true},"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"maxAttempts":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/claim_wake.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<claimWake.Params, claimWake.Row, "maybeOne", "sqlite", claimWake.QueryError> & QueryColumns<claimWake.Row> & {
  readonly source: string;
  readonly "~standard": claimWake.StandardQuery;
};
export declare namespace claimWake {
  type Params = { owner?: string | null; leaseUntil?: number | null; now: number; project_id: string; id: string; maxAttempts: number };
  type Row = { id: string };
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }] } }
}

/**
 * ```sql
 * UPDATE wake_delivery SET
 *   state = 'delivered', lease_owner = NULL, lease_until = NULL, last_error = NULL,
 *   delivered_at = :now, terminal_at = :now, updated_at = :now
 * WHERE project_id = :project_id AND id = :id AND state IN ('pending', 'leased')
 * RETURNING id
 * ```
 */
export const confirmWake = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "UPDATE wake_delivery SET\n  state = 'delivered', lease_owner = NULL, lease_until = NULL, last_error = NULL,\n  delivered_at = :now, terminal_at = :now, updated_at = :now\nWHERE project_id = :project_id AND id = :id AND state IN ('pending', 'leased')\nRETURNING id\n",
  params: ["now","project_id","id"],
  cardinality: "maybeOne",
  text: "UPDATE wake_delivery SET\n  state = 'delivered', lease_owner = NULL, lease_until = NULL, last_error = NULL,\n  delivered_at = ?, terminal_at = ?, updated_at = ?\nWHERE project_id = ? AND id = ? AND state IN ('pending', 'leased')\nRETURNING id",
  order: ["now","now","now","project_id","id"],
  marks: [[124,125],[141,142],[157,158],[178,179],[189,190]],
  inputs: {"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/confirm_wake.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<confirmWake.Params, confirmWake.Row, "maybeOne", "sqlite", confirmWake.QueryError> & QueryColumns<confirmWake.Row> & {
  readonly source: string;
  readonly "~standard": confirmWake.StandardQuery;
};
export declare namespace confirmWake {
  type Params = { now: number; project_id: string; id: string };
  type Row = { id: string };
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }] } }
}

/**
 * ```sql
 * SELECT COUNT(*) AS count FROM wake_delivery
 * WHERE project_id = :project_id AND state IN ('delivered', 'superseded', 'exhausted')
 * ```
 */
export const countTerminalWakes = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "SELECT COUNT(*) AS count FROM wake_delivery\nWHERE project_id = :project_id AND state IN ('delivered', 'superseded', 'exhausted')\n",
  params: ["project_id"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT COUNT(*) AS count FROM wake_delivery\nWHERE project_id = ? AND state IN ('delivered', 'superseded', 'exhausted')",
  order: ["project_id"],
  marks: [[63,64]],
  inputs: {"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["count","int"]],
  row: (v) => ({ "count": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  outer: {},
  source: "queries/wake/count_terminal_wakes.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<countTerminalWakes.Params, countTerminalWakes.Row, "one", "sqlite", countTerminalWakes.QueryError> & QueryColumns<countTerminalWakes.Row> & {
  readonly source: string;
  readonly "~standard": countTerminalWakes.StandardQuery;
};
export declare namespace countTerminalWakes {
  type Params = { project_id: string };
  type Row = { count: number };
  type QueryError = import("reylo").SqliteQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string | number | bigint | Uint8Array): number }] } }
}

/**
 * ```sql
 * UPDATE wake_delivery SET
 *   lease_until = :retryAt, last_error = :error, updated_at = :now
 * WHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner
 * RETURNING id
 * ```
 */
export const deferWakeFailure = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "UPDATE wake_delivery SET\n  lease_until = :retryAt, last_error = :error, updated_at = :now\nWHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner\nRETURNING id\n",
  params: ["retryAt","error","now","project_id","id","owner"],
  cardinality: "maybeOne",
  text: "UPDATE wake_delivery SET\n  lease_until = ?, last_error = ?, updated_at = ?\nWHERE project_id = ? AND id = ? AND state = 'leased' AND lease_owner = ?\nRETURNING id",
  order: ["retryAt","error","now","project_id","id","owner"],
  marks: [[41,42],[57,58],[73,74],[94,95],[105,106],[146,147]],
  inputs: {"retryAt":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":true},"error":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":true},"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"owner":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/defer_wake_failure.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<deferWakeFailure.Params, deferWakeFailure.Row, "maybeOne", "sqlite", deferWakeFailure.QueryError> & QueryColumns<deferWakeFailure.Row> & {
  readonly source: string;
  readonly "~standard": deferWakeFailure.StandardQuery;
};
export declare namespace deferWakeFailure {
  type Params = { retryAt?: number | null; error?: string | null; now: number; project_id: string; id: string; owner: string };
  type Row = { id: string };
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }] } }
}

/**
 * ```sql
 * SELECT * FROM wake_delivery
 * WHERE project_id = :project_id AND id = :id
 * ```
 */
export const getWake = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "SELECT * FROM wake_delivery\nWHERE project_id = :project_id AND id = :id\n",
  params: ["project_id","id"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT * FROM wake_delivery\nWHERE project_id = ? AND id = ?",
  order: ["project_id","id"],
  marks: [[47,48],[58,59]],
  inputs: {"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"],["project_id","text"],["thread_slug","text"],["session_id","text"],["fence_id","text"],["hint_key","text"],["message","text"],["reason","text"],["state","text"],["attempts","int"],["next_attempt_at","int"],["lease_owner","text"],["lease_until","int"],["last_error","text"],["created_at","int"],["updated_at","int"],["delivered_at","int"],["terminal_at","int"],["sent_at","int"]],
  row: (v) => ({ "id": v[0], "project_id": v[1], "thread_slug": v[2], "session_id": v[3], "fence_id": v[4], "hint_key": v[5], "message": v[6], "reason": v[7], "state": v[8], "attempts": v[9], "next_attempt_at": v[10], "lease_owner": v[11], "lease_until": v[12], "last_error": v[13], "created_at": v[14], "updated_at": v[15], "delivered_at": v[16], "terminal_at": v[17], "sent_at": v[18] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  outer: {},
  source: "queries/wake/get_wake.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<getWake.Params, getWake.Row, "maybeOne", "sqlite", getWake.QueryError> & QueryColumns<getWake.Row> & {
  readonly source: string;
  readonly "~standard": getWake.StandardQuery;
};
export declare namespace getWake {
  type Params = { project_id: string; id: string };
  type Row = { id: string; project_id: string; thread_slug: string; session_id: string; fence_id: string; hint_key: string; message: string; reason: string; state: string; attempts: number; next_attempt_at: number; lease_owner: string | null; lease_until: number | null; last_error: string | null; created_at: number; updated_at: number; delivered_at: number | null; terminal_at: number | null; sent_at: number | null };
  type QueryError = import("reylo").SqliteQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "project_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "thread_slug"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "session_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "fence_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "hint_key"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "message"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "reason"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "state"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "attempts"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "next_attempt_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "lease_owner"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "lease_until"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "last_error"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "created_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "updated_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "delivered_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "terminal_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "sent_at"; decode(value: string | number | bigint | Uint8Array): number }] } }
}

/**
 * ```sql
 * INSERT INTO wake_delivery (
 *   project_id, id, thread_slug, session_id, fence_id, hint_key, message, reason, state, attempts,
 *   next_attempt_at, lease_owner, lease_until, last_error, created_at, updated_at,
 *   delivered_at, terminal_at
 * ) VALUES (
 *   :project_id, :id, :slug, :sessionId, :fenceId, :hintKey, :message, :reason, 'pending', 0,
 *   :notBefore, NULL, NULL, NULL, :now, :now, NULL, NULL
 * )
 * ON CONFLICT DO NOTHING
 * RETURNING id
 * ```
 */
export const insertWake = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "INSERT INTO wake_delivery (\n  project_id, id, thread_slug, session_id, fence_id, hint_key, message, reason, state, attempts,\n  next_attempt_at, lease_owner, lease_until, last_error, created_at, updated_at,\n  delivered_at, terminal_at\n) VALUES (\n  :project_id, :id, :slug, :sessionId, :fenceId, :hintKey, :message, :reason, 'pending', 0,\n  :notBefore, NULL, NULL, NULL, :now, :now, NULL, NULL\n)\nON CONFLICT DO NOTHING\nRETURNING id\n",
  params: ["project_id","id","slug","sessionId","fenceId","hintKey","message","reason","notBefore","now"],
  cardinality: "maybeOne",
  text: "INSERT INTO wake_delivery (\n  project_id, id, thread_slug, session_id, fence_id, hint_key, message, reason, state, attempts,\n  next_attempt_at, lease_owner, lease_until, last_error, created_at, updated_at,\n  delivered_at, terminal_at\n) VALUES (\n  ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0,\n  ?, NULL, NULL, NULL, ?, ?, NULL, NULL\n)\nON CONFLICT DO NOTHING\nRETURNING id",
  order: ["project_id","id","slug","sessionId","fenceId","hintKey","message","reason","notBefore","now","now"],
  marks: [[247,248],[250,251],[253,254],[256,257],[259,260],[262,263],[265,266],[268,269],[287,288],[308,309],[311,312]],
  inputs: {"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"slug":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"sessionId":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"fenceId":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"hintKey":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"message":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"reason":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"notBefore":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/insert_wake.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<insertWake.Params, insertWake.Row, "maybeOne", "sqlite", insertWake.QueryError> & QueryColumns<insertWake.Row> & {
  readonly source: string;
  readonly "~standard": insertWake.StandardQuery;
};
export declare namespace insertWake {
  type Params = { project_id: string; id: string; slug: string; sessionId: string; fenceId: string; hintKey: string; message: string; reason: string; notBefore: number; now: number };
  type Row = { id: string };
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }] } }
}

/**
 * ```sql
 * SELECT MAX(MAX(COALESCE(delivered_at, 0), COALESCE(sent_at, 0))) AS at
 * FROM wake_delivery WHERE project_id = :project_id AND thread_slug = :slug
 * ```
 */
export const lastHandoff = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "SELECT MAX(MAX(COALESCE(delivered_at, 0), COALESCE(sent_at, 0))) AS at\nFROM wake_delivery WHERE project_id = :project_id AND thread_slug = :slug\n",
  params: ["project_id","slug"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT MAX(MAX(COALESCE(delivered_at, 0), COALESCE(sent_at, 0))) AS at\nFROM wake_delivery WHERE project_id = ? AND thread_slug = ?",
  order: ["project_id","slug"],
  marks: [[109,110],[129,130]],
  inputs: {"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"slug":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["at","int"]],
  row: (v) => ({ "at": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  outer: {},
  source: "queries/wake/last_handoff.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<lastHandoff.Params, lastHandoff.Row, "one", "sqlite", lastHandoff.QueryError> & QueryColumns<lastHandoff.Row> & {
  readonly source: string;
  readonly "~standard": lastHandoff.StandardQuery;
};
export declare namespace lastHandoff {
  type Params = { project_id: string; slug: string };
  type Row = { at: number | null };
  type QueryError = import("reylo").SqliteQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "at"; decode(value: string | number | bigint | Uint8Array): number }] } }
}

/**
 * ```sql
 * SELECT * FROM wake_delivery
 * WHERE project_id = :project_id AND state IN ('pending', 'leased')
 * ORDER BY created_at, id
 * ```
 */
export const listOpenWakes = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "SELECT * FROM wake_delivery\nWHERE project_id = :project_id AND state IN ('pending', 'leased')\nORDER BY created_at, id\n",
  params: ["project_id"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT * FROM wake_delivery\nWHERE project_id = ? AND state IN ('pending', 'leased')\nORDER BY created_at, id",
  order: ["project_id"],
  marks: [[47,48]],
  inputs: {"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"],["project_id","text"],["thread_slug","text"],["session_id","text"],["fence_id","text"],["hint_key","text"],["message","text"],["reason","text"],["state","text"],["attempts","int"],["next_attempt_at","int"],["lease_owner","text"],["lease_until","int"],["last_error","text"],["created_at","int"],["updated_at","int"],["delivered_at","int"],["terminal_at","int"],["sent_at","int"]],
  row: (v) => ({ "id": v[0], "project_id": v[1], "thread_slug": v[2], "session_id": v[3], "fence_id": v[4], "hint_key": v[5], "message": v[6], "reason": v[7], "state": v[8], "attempts": v[9], "next_attempt_at": v[10], "lease_owner": v[11], "lease_until": v[12], "last_error": v[13], "created_at": v[14], "updated_at": v[15], "delivered_at": v[16], "terminal_at": v[17], "sent_at": v[18] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  outer: {"order":true},
  source: "queries/wake/list_open_wakes.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<listOpenWakes.Params, listOpenWakes.Row, "many", "sqlite", listOpenWakes.QueryError> & QueryColumns<listOpenWakes.Row> & {
  readonly source: string;
  readonly "~standard": listOpenWakes.StandardQuery;
};
export declare namespace listOpenWakes {
  type Params = { project_id: string };
  type Row = { id: string; project_id: string; thread_slug: string; session_id: string; fence_id: string; hint_key: string; message: string; reason: string; state: string; attempts: number; next_attempt_at: number; lease_owner: string | null; lease_until: number | null; last_error: string | null; created_at: number; updated_at: number; delivered_at: number | null; terminal_at: number | null; sent_at: number | null };
  type QueryError = import("reylo").SqliteQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "project_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "thread_slug"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "session_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "fence_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "hint_key"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "message"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "reason"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "state"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "attempts"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "next_attempt_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "lease_owner"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "lease_until"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "last_error"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "created_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "updated_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "delivered_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "terminal_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "sent_at"; decode(value: string | number | bigint | Uint8Array): number }] } }
}

/**
 * ```sql
 * SELECT * FROM wake_delivery
 * WHERE project_id = :project_id
 * ORDER BY created_at, id
 * ```
 */
export const listWakes = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "SELECT * FROM wake_delivery\nWHERE project_id = :project_id\nORDER BY created_at, id\n",
  params: ["project_id"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT * FROM wake_delivery\nWHERE project_id = ?\nORDER BY created_at, id",
  order: ["project_id"],
  marks: [[47,48]],
  inputs: {"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"],["project_id","text"],["thread_slug","text"],["session_id","text"],["fence_id","text"],["hint_key","text"],["message","text"],["reason","text"],["state","text"],["attempts","int"],["next_attempt_at","int"],["lease_owner","text"],["lease_until","int"],["last_error","text"],["created_at","int"],["updated_at","int"],["delivered_at","int"],["terminal_at","int"],["sent_at","int"]],
  row: (v) => ({ "id": v[0], "project_id": v[1], "thread_slug": v[2], "session_id": v[3], "fence_id": v[4], "hint_key": v[5], "message": v[6], "reason": v[7], "state": v[8], "attempts": v[9], "next_attempt_at": v[10], "lease_owner": v[11], "lease_until": v[12], "last_error": v[13], "created_at": v[14], "updated_at": v[15], "delivered_at": v[16], "terminal_at": v[17], "sent_at": v[18] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  outer: {"order":true},
  source: "queries/wake/list_wakes.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<listWakes.Params, listWakes.Row, "many", "sqlite", listWakes.QueryError> & QueryColumns<listWakes.Row> & {
  readonly source: string;
  readonly "~standard": listWakes.StandardQuery;
};
export declare namespace listWakes {
  type Params = { project_id: string };
  type Row = { id: string; project_id: string; thread_slug: string; session_id: string; fence_id: string; hint_key: string; message: string; reason: string; state: string; attempts: number; next_attempt_at: number; lease_owner: string | null; lease_until: number | null; last_error: string | null; created_at: number; updated_at: number; delivered_at: number | null; terminal_at: number | null; sent_at: number | null };
  type QueryError = import("reylo").SqliteQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "project_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "thread_slug"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "session_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "fence_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "hint_key"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "message"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "reason"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "state"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "attempts"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "next_attempt_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "lease_owner"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "lease_until"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "last_error"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "created_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "updated_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "delivered_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "terminal_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "sent_at"; decode(value: string | number | bigint | Uint8Array): number }] } }
}

/**
 * ```sql
 * UPDATE wake_delivery SET
 *   sent_at = :now, lease_until = :confirmUntil, last_error = NULL, updated_at = :now
 * WHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner
 * RETURNING id
 * ```
 */
export const markWakeSent = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "UPDATE wake_delivery SET\n  sent_at = :now, lease_until = :confirmUntil, last_error = NULL, updated_at = :now\nWHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner\nRETURNING id\n",
  params: ["now","confirmUntil","project_id","id","owner"],
  cardinality: "maybeOne",
  text: "UPDATE wake_delivery SET\n  sent_at = ?, lease_until = ?, last_error = NULL, updated_at = ?\nWHERE project_id = ? AND id = ? AND state = 'leased' AND lease_owner = ?\nRETURNING id",
  order: ["now","confirmUntil","now","project_id","id","owner"],
  marks: [[37,38],[54,55],[89,90],[110,111],[121,122],[162,163]],
  inputs: {"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"confirmUntil":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":true},"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"owner":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/mark_wake_sent.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<markWakeSent.Params, markWakeSent.Row, "maybeOne", "sqlite", markWakeSent.QueryError> & QueryColumns<markWakeSent.Row> & {
  readonly source: string;
  readonly "~standard": markWakeSent.StandardQuery;
};
export declare namespace markWakeSent {
  type Params = { now: number; confirmUntil?: number | null; project_id: string; id: string; owner: string };
  type Row = { id: string };
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }] } }
}

/**
 * ```sql
 * SELECT * FROM wake_delivery
 * WHERE project_id = :project_id AND state = 'pending' AND next_attempt_at <= :now AND attempts < :maxAttempts
 * ORDER BY next_attempt_at, created_at, id
 * LIMIT 1
 * ```
 */
export const nextDueWake = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "SELECT * FROM wake_delivery\nWHERE project_id = :project_id AND state = 'pending' AND next_attempt_at <= :now AND attempts < :maxAttempts\nORDER BY next_attempt_at, created_at, id\nLIMIT 1\n",
  params: ["project_id","now","maxAttempts"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT * FROM wake_delivery\nWHERE project_id = ? AND state = 'pending' AND next_attempt_at <= ? AND attempts < ?\nORDER BY next_attempt_at, created_at, id\nLIMIT 1",
  order: ["project_id","now","maxAttempts"],
  marks: [[47,48],[94,95],[111,112]],
  inputs: {"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"maxAttempts":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false}},
  columns: [["id","text"],["project_id","text"],["thread_slug","text"],["session_id","text"],["fence_id","text"],["hint_key","text"],["message","text"],["reason","text"],["state","text"],["attempts","int"],["next_attempt_at","int"],["lease_owner","text"],["lease_until","int"],["last_error","text"],["created_at","int"],["updated_at","int"],["delivered_at","int"],["terminal_at","int"],["sent_at","int"]],
  row: (v) => ({ "id": v[0], "project_id": v[1], "thread_slug": v[2], "session_id": v[3], "fence_id": v[4], "hint_key": v[5], "message": v[6], "reason": v[7], "state": v[8], "attempts": v[9], "next_attempt_at": v[10], "lease_owner": v[11], "lease_until": v[12], "last_error": v[13], "created_at": v[14], "updated_at": v[15], "delivered_at": v[16], "terminal_at": v[17], "sent_at": v[18] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  outer: {"order":true,"limit":true},
  source: "queries/wake/next_due_wake.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<nextDueWake.Params, nextDueWake.Row, "maybeOne", "sqlite", nextDueWake.QueryError> & QueryColumns<nextDueWake.Row> & {
  readonly source: string;
  readonly "~standard": nextDueWake.StandardQuery;
};
export declare namespace nextDueWake {
  type Params = { project_id: string; now: number; maxAttempts: number };
  type Row = { id: string; project_id: string; thread_slug: string; session_id: string; fence_id: string; hint_key: string; message: string; reason: string; state: string; attempts: number; next_attempt_at: number; lease_owner: string | null; lease_until: number | null; last_error: string | null; created_at: number; updated_at: number; delivered_at: number | null; terminal_at: number | null; sent_at: number | null };
  type QueryError = import("reylo").SqliteQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "project_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "thread_slug"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "session_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "fence_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "hint_key"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "message"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "reason"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "state"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "attempts"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "next_attempt_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "lease_owner"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "lease_until"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "last_error"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "created_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "updated_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "delivered_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "terminal_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "sent_at"; decode(value: string | number | bigint | Uint8Array): number }] } }
}

/**
 * ```sql
 * SELECT * FROM wake_delivery
 * WHERE project_id = :project_id AND thread_slug = :slug AND session_id = :sessionId AND state = 'pending'
 * ORDER BY created_at, id
 * ```
 */
export const pendingWakesFor = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "SELECT * FROM wake_delivery\nWHERE project_id = :project_id AND thread_slug = :slug AND session_id = :sessionId AND state = 'pending'\nORDER BY created_at, id\n",
  params: ["project_id","slug","sessionId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT * FROM wake_delivery\nWHERE project_id = ? AND thread_slug = ? AND session_id = ? AND state = 'pending'\nORDER BY created_at, id",
  order: ["project_id","slug","sessionId"],
  marks: [[47,48],[67,68],[86,87]],
  inputs: {"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"slug":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"sessionId":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"],["project_id","text"],["thread_slug","text"],["session_id","text"],["fence_id","text"],["hint_key","text"],["message","text"],["reason","text"],["state","text"],["attempts","int"],["next_attempt_at","int"],["lease_owner","text"],["lease_until","int"],["last_error","text"],["created_at","int"],["updated_at","int"],["delivered_at","int"],["terminal_at","int"],["sent_at","int"]],
  row: (v) => ({ "id": v[0], "project_id": v[1], "thread_slug": v[2], "session_id": v[3], "fence_id": v[4], "hint_key": v[5], "message": v[6], "reason": v[7], "state": v[8], "attempts": v[9], "next_attempt_at": v[10], "lease_owner": v[11], "lease_until": v[12], "last_error": v[13], "created_at": v[14], "updated_at": v[15], "delivered_at": v[16], "terminal_at": v[17], "sent_at": v[18] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  outer: {"order":true},
  source: "queries/wake/pending_wakes_for.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<pendingWakesFor.Params, pendingWakesFor.Row, "many", "sqlite", pendingWakesFor.QueryError> & QueryColumns<pendingWakesFor.Row> & {
  readonly source: string;
  readonly "~standard": pendingWakesFor.StandardQuery;
};
export declare namespace pendingWakesFor {
  type Params = { project_id: string; slug: string; sessionId: string };
  type Row = { id: string; project_id: string; thread_slug: string; session_id: string; fence_id: string; hint_key: string; message: string; reason: string; state: string; attempts: number; next_attempt_at: number; lease_owner: string | null; lease_until: number | null; last_error: string | null; created_at: number; updated_at: number; delivered_at: number | null; terminal_at: number | null; sent_at: number | null };
  type QueryError = import("reylo").SqliteQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "project_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "thread_slug"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "session_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "fence_id"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "hint_key"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "message"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "reason"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "state"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "attempts"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "next_attempt_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "lease_owner"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "lease_until"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "last_error"; decode(value: string | number | bigint | Uint8Array): string }, { readonly name: "created_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "updated_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "delivered_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "terminal_at"; decode(value: string | number | bigint | Uint8Array): number }, { readonly name: "sent_at"; decode(value: string | number | bigint | Uint8Array): number }] } }
}

/**
 * ```sql
 * DELETE FROM wake_delivery WHERE project_id = :project_id AND id IN (
 *   SELECT id FROM wake_delivery
 *   WHERE project_id = :project_id AND state IN ('delivered', 'superseded', 'exhausted')
 *   ORDER BY terminal_at, created_at, id
 *   LIMIT :limit
 * )
 * ```
 */
export const pruneTerminalWakes = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "DELETE FROM wake_delivery WHERE project_id = :project_id AND id IN (\n  SELECT id FROM wake_delivery\n  WHERE project_id = :project_id AND state IN ('delivered', 'superseded', 'exhausted')\n  ORDER BY terminal_at, created_at, id\n  LIMIT :limit\n)\n",
  params: ["project_id","limit"],
  cardinality: "none",
  text: "DELETE FROM wake_delivery WHERE project_id = ? AND id IN (\n  SELECT id FROM wake_delivery\n  WHERE project_id = ? AND state IN ('delivered', 'superseded', 'exhausted')\n  ORDER BY terminal_at, created_at, id\n  LIMIT ?\n)",
  order: ["project_id","project_id","limit"],
  marks: [[45,46],[111,112],[214,215]],
  inputs: {"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false}},
  columns: [],
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/prune_terminal_wakes.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<pruneTerminalWakes.Params, pruneTerminalWakes.Row, "none", "sqlite", pruneTerminalWakes.QueryError> & QueryColumns<pruneTerminalWakes.Row> & {
  readonly source: string;
  readonly "~standard": pruneTerminalWakes.StandardQuery;
};
export declare namespace pruneTerminalWakes {
  type Params = { project_id: string; limit: number };
  type Row = never;
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE wake_delivery SET
 *   state = CASE WHEN attempts >= :maxAttempts THEN 'exhausted' ELSE 'pending' END,
 *   next_attempt_at = :retryAt,
 *   lease_owner = NULL,
 *   lease_until = NULL,
 *   last_error = :error,
 *   updated_at = :now,
 *   terminal_at = CASE WHEN attempts >= :maxAttempts THEN :now ELSE NULL END
 * WHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_until <= :now
 * RETURNING id
 * ```
 */
export const recoverExpiredWake = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "UPDATE wake_delivery SET\n  state = CASE WHEN attempts >= :maxAttempts THEN 'exhausted' ELSE 'pending' END,\n  next_attempt_at = :retryAt,\n  lease_owner = NULL,\n  lease_until = NULL,\n  last_error = :error,\n  updated_at = :now,\n  terminal_at = CASE WHEN attempts >= :maxAttempts THEN :now ELSE NULL END\nWHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_until <= :now\nRETURNING id\n",
  params: ["maxAttempts","retryAt","error","now","project_id","id"],
  cardinality: "maybeOne",
  text: "UPDATE wake_delivery SET\n  state = CASE WHEN attempts >= ? THEN 'exhausted' ELSE 'pending' END,\n  next_attempt_at = ?,\n  lease_owner = NULL,\n  lease_until = NULL,\n  last_error = ?,\n  updated_at = ?,\n  terminal_at = CASE WHEN attempts >= ? THEN ? ELSE NULL END\nWHERE project_id = ? AND id = ? AND state = 'leased' AND lease_until <= ?\nRETURNING id",
  order: ["maxAttempts","retryAt","error","now","maxAttempts","now","project_id","id","now"],
  marks: [[57,58],[116,117],[178,179],[196,197],[237,238],[244,245],[279,280],[290,291],[332,333]],
  inputs: {"maxAttempts":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"retryAt":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"error":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":true},"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/recover_expired_wake.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<recoverExpiredWake.Params, recoverExpiredWake.Row, "maybeOne", "sqlite", recoverExpiredWake.QueryError> & QueryColumns<recoverExpiredWake.Row> & {
  readonly source: string;
  readonly "~standard": recoverExpiredWake.StandardQuery;
};
export declare namespace recoverExpiredWake {
  type Params = { maxAttempts: number; retryAt: number; error?: string | null; now: number; project_id: string; id: string };
  type Row = { id: string };
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }] } }
}

/**
 * ```sql
 * UPDATE wake_delivery SET
 *   state = 'pending', attempts = MAX(attempts - 1, 0), lease_owner = NULL, lease_until = NULL,
 *   next_attempt_at = :retryAt, last_error = :error, updated_at = :now
 * WHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner AND sent_at IS NULL
 * RETURNING id
 * ```
 */
export const releaseWake = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "UPDATE wake_delivery SET\n  state = 'pending', attempts = MAX(attempts - 1, 0), lease_owner = NULL, lease_until = NULL,\n  next_attempt_at = :retryAt, last_error = :error, updated_at = :now\nWHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner AND sent_at IS NULL\nRETURNING id\n",
  params: ["retryAt","error","now","project_id","id","owner"],
  cardinality: "maybeOne",
  text: "UPDATE wake_delivery SET\n  state = 'pending', attempts = MAX(attempts - 1, 0), lease_owner = NULL, lease_until = NULL,\n  next_attempt_at = ?, last_error = ?, updated_at = ?\nWHERE project_id = ? AND id = ? AND state = 'leased' AND lease_owner = ? AND sent_at IS NULL\nRETURNING id",
  order: ["retryAt","error","now","project_id","id","owner"],
  marks: [[139,140],[155,156],[171,172],[192,193],[203,204],[244,245]],
  inputs: {"retryAt":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"error":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":true},"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"owner":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/release_wake.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<releaseWake.Params, releaseWake.Row, "maybeOne", "sqlite", releaseWake.QueryError> & QueryColumns<releaseWake.Row> & {
  readonly source: string;
  readonly "~standard": releaseWake.StandardQuery;
};
export declare namespace releaseWake {
  type Params = { retryAt: number; error?: string | null; now: number; project_id: string; id: string; owner: string };
  type Row = { id: string };
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }] } }
}

/**
 * ```sql
 * UPDATE wake_delivery SET
 *   state = 'pending', attempts = 0, next_attempt_at = :now, updated_at = :now,
 *   last_error = NULL, terminal_at = NULL
 * WHERE project_id = :project_id AND id = :id AND state = 'exhausted'
 *   AND sent_at IS NULL AND delivered_at IS NULL AND last_error = :error
 * RETURNING id
 * ```
 */
export const reopenRefusedWake = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "UPDATE wake_delivery SET\n  state = 'pending', attempts = 0, next_attempt_at = :now, updated_at = :now,\n  last_error = NULL, terminal_at = NULL\nWHERE project_id = :project_id AND id = :id AND state = 'exhausted'\n  AND sent_at IS NULL AND delivered_at IS NULL AND last_error = :error\nRETURNING id\n",
  params: ["now","project_id","id","error"],
  cardinality: "maybeOne",
  text: "UPDATE wake_delivery SET\n  state = 'pending', attempts = 0, next_attempt_at = ?, updated_at = ?,\n  last_error = NULL, terminal_at = NULL\nWHERE project_id = ? AND id = ? AND state = 'exhausted'\n  AND sent_at IS NULL AND delivered_at IS NULL AND last_error = ?\nRETURNING id",
  order: ["now","now","project_id","id","error"],
  marks: [[78,79],[94,95],[156,157],[167,168],[257,258]],
  inputs: {"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"error":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/reopen_refused_wake.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<reopenRefusedWake.Params, reopenRefusedWake.Row, "maybeOne", "sqlite", reopenRefusedWake.QueryError> & QueryColumns<reopenRefusedWake.Row> & {
  readonly source: string;
  readonly "~standard": reopenRefusedWake.StandardQuery;
};
export declare namespace reopenRefusedWake {
  type Params = { now: number; project_id: string; id: string; error: string };
  type Row = { id: string };
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }] } }
}

/**
 * ```sql
 * UPDATE wake_delivery SET
 *   state = 'superseded', lease_owner = NULL, lease_until = NULL, last_error = :reason,
 *   terminal_at = :now, updated_at = :now
 * WHERE project_id = :project_id AND id = :id AND state IN ('pending', 'leased')
 * RETURNING id
 * ```
 */
export const supersedeWake = /* @__PURE__ */ reylo.defineSqliteQuery({
  sql: "UPDATE wake_delivery SET\n  state = 'superseded', lease_owner = NULL, lease_until = NULL, last_error = :reason,\n  terminal_at = :now, updated_at = :now\nWHERE project_id = :project_id AND id = :id AND state IN ('pending', 'leased')\nRETURNING id\n",
  params: ["reason","now","project_id","id"],
  cardinality: "maybeOne",
  text: "UPDATE wake_delivery SET\n  state = 'superseded', lease_owner = NULL, lease_until = NULL, last_error = ?,\n  terminal_at = ?, updated_at = ?\nWHERE project_id = ? AND id = ? AND state IN ('pending', 'leased')\nRETURNING id",
  order: ["reason","now","now","project_id","id"],
  marks: [[102,103],[121,122],[137,138],[158,159],[169,170]],
  inputs: {"reason":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":true},"now":{"type":{"kind":"integer","bits":64},"kind":"int","nullable":false},"project_id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false},"id":{"type":{"kind":"string","encoding":"UTF-8","ill_formed":true},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "queries/wake/supersede_wake.sql",
  sqlcommenter: true,
  drivers: [reylo.durableObjectDriver, reylo.syncSqliteDriver, reylo.d1Driver],
}) as Query<supersedeWake.Params, supersedeWake.Row, "maybeOne", "sqlite", supersedeWake.QueryError> & QueryColumns<supersedeWake.Row> & {
  readonly source: string;
  readonly "~standard": supersedeWake.StandardQuery;
};
export declare namespace supersedeWake {
  type Params = { reason?: string | null; now: number; project_id: string; id: string };
  type Row = { id: string };
  type QueryError = import("reylo").SqliteQueryError<{
    "SQLITE_CONSTRAINT": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["project_id", "thread_slug", "session_id", "fence_id"] | readonly ["reason"] | readonly ["rowid"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_NOTNULL": { columns: readonly ["attempts"] | readonly ["created_at"] | readonly ["fence_id"] | readonly ["hint_key"] | readonly ["id"] | readonly ["message"] | readonly ["next_attempt_at"] | readonly ["project_id"] | readonly ["reason"] | readonly ["session_id"] | readonly ["state"] | readonly ["thread_slug"] | readonly ["updated_at"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_PRIMARYKEY": { columns: readonly ["id"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_ROWID": { columns: readonly ["rowid"]; table: "wake_delivery" };
    "SQLITE_CONSTRAINT_UNIQUE": { columns: readonly ["project_id", "thread_slug", "session_id", "fence_id"]; table: "wake_delivery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string | number | bigint | Uint8Array): string }] } }
}

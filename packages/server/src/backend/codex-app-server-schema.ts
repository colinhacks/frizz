import { InteractionStoreError } from "../interaction-store.ts"
import type Database from "../sqlite.ts"

const BRIDGE_DB_SCHEMA_VERSION = 1

/** The bridge's tables, in the order the unified-database importer copies them (frizz-db.ts). */
export const CODEX_APP_SERVER_TABLES = ["codex_app_server_meta", "codex_app_server_session", "codex_app_server_delivery"] as const

/**
 * The bridge's schema, written COMPLETE and idempotent (2026-08-27). Every table carries `project_id`
 * and one file holds every project — see project-scope.ts. The additive ALTER stack that used to
 * follow the CREATEs (daemon_generation, auto-resume, sandbox, the `fray_session_id` rename) is gone
 * from here: a database this code creates is born with every column, and a legacy per-project file
 * gets those migrations from legacy-project-db.ts immediately before its rows are imported.
 *
 * The version marker is checked BEFORE any authority table is created, so a file written by a future
 * schema is refused untouched. The required-columns assertion at the end is what catches a table that
 * already existed with the wrong shape — CREATE TABLE IF NOT EXISTS silently keeps whatever is there.
 */
export function ensureCodexAppServerSchema(db: Database): void {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS codex_app_server_schema (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        version   INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO codex_app_server_schema (singleton, version)
        VALUES (1, ${BRIDGE_DB_SCHEMA_VERSION});
    `)
  } catch {
    throw new InteractionStoreError("schema-version", "Codex app-server bridge schema marker is invalid")
  }
  const schemaVersion = db.prepare<[], { version: number }>(
    "SELECT version FROM codex_app_server_schema WHERE singleton = 1",
  ).get()?.version
  if (schemaVersion !== BRIDGE_DB_SCHEMA_VERSION) {
    throw new InteractionStoreError("schema-version", `unsupported Codex app-server bridge schema ${String(schemaVersion)}`)
  }
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS codex_app_server_meta (
        project_id            TEXT PRIMARY KEY NOT NULL,
        connection_epoch      INTEGER NOT NULL CHECK (connection_epoch >= 0),
        capability_revision   INTEGER NOT NULL CHECK (capability_revision >= 0),
        protocol_fingerprint  TEXT NOT NULL,
        daemon_generation     TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS codex_app_server_session (
        frizz_session_id      TEXT PRIMARY KEY NOT NULL,
        project_id            TEXT NOT NULL,
        thread_slug           TEXT NOT NULL,
        codex_thread_id       TEXT NOT NULL,
        codex_session_id      TEXT NOT NULL,
        session_epoch         INTEGER NOT NULL CHECK (session_epoch >= 1),
        capability_revision   INTEGER NOT NULL CHECK (capability_revision >= 1),
        connection_epoch      INTEGER NOT NULL CHECK (connection_epoch >= 1),
        current_turn_id       TEXT,
        cwd                   TEXT NOT NULL,
        ephemeral             INTEGER NOT NULL CHECK (ephemeral IN (0, 1)),
        state                 TEXT NOT NULL CHECK (state IN ('active', 'detached')),
        created_at            TEXT NOT NULL,
        updated_at            TEXT NOT NULL,
        auto_resumed_turn_id  TEXT,
        auto_resume_count     INTEGER NOT NULL DEFAULT 0,
        sandbox               TEXT,
        intended_sandbox      TEXT,
        UNIQUE (project_id, thread_slug),
        UNIQUE (project_id, codex_thread_id)
      );
      CREATE INDEX IF NOT EXISTS codex_app_server_session_thread
        ON codex_app_server_session (project_id, codex_thread_id, state);

      CREATE TABLE IF NOT EXISTS codex_app_server_delivery (
        delivery_id           TEXT PRIMARY KEY NOT NULL,
        project_id            TEXT NOT NULL,
        thread_slug           TEXT NOT NULL,
        turn_id               TEXT NOT NULL,
        mode                  TEXT NOT NULL CHECK (mode IN ('steer', 'start')),
        created_at            TEXT NOT NULL
      );
    `)
  } catch {
    throw new InteractionStoreError("schema-version", "Codex app-server bridge schema could not be created safely")
  }
  const columns = (table: (typeof CODEX_APP_SERVER_TABLES)[number]) => new Set(
    db.prepare<[], { name: string }>(`PRAGMA table_info(${table})`).all().map((column) => column.name),
  )
  const requiredMeta = ["project_id", "connection_epoch", "capability_revision", "protocol_fingerprint", "daemon_generation"]
  const requiredSession = [
    "frizz_session_id", "project_id", "thread_slug", "codex_thread_id", "codex_session_id", "session_epoch",
    "capability_revision", "connection_epoch", "current_turn_id", "cwd", "ephemeral", "state",
    "created_at", "updated_at", "auto_resumed_turn_id", "auto_resume_count", "sandbox", "intended_sandbox",
  ]
  const requiredDelivery = ["delivery_id", "project_id", "thread_slug", "turn_id", "mode", "created_at"]
  if (requiredMeta.some((column) => !columns("codex_app_server_meta").has(column)) ||
    requiredSession.some((column) => !columns("codex_app_server_session").has(column)) ||
    requiredDelivery.some((column) => !columns("codex_app_server_delivery").has(column))) {
    throw new InteractionStoreError("schema-version", "Codex app-server bridge schema is missing required columns")
  }
}

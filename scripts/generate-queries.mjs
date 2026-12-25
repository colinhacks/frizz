#!/usr/bin/env node
// Writes packages/server/src/queries.ts from the statements in packages/server/queries, typed by Reylo
// against the tables a fresh Frizz database has. Run it after changing a statement or a table:
//
//   nub scripts/generate-queries.mjs            write the file
//   nub scripts/generate-queries.mjs --check    exit 1 if the file is out of date
//
// Only this script needs Node 24, which is Reylo's floor. What it writes runs on every Node that Frizz does.
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createStorage } from "../packages/server/src/storage.ts"

const server = join(dirname(fileURLToPath(import.meta.url)), "../packages/server")
const target = join(server, "src/queries.ts")
const check = process.argv.slice(2).join(" ") === "--check"
if (process.argv.length > 2 && !check) throw new Error("Usage: generate-queries.mjs [--check]")

// The check's copy stays inside the package too: Reylo picks the SQLite drivers to include from the
// package it writes into. Its cache directory there is git-ignored.
const out = check ? join(server, `reylo/.cache/queries-check-${process.pid}.ts`) : target
const scratch = mkdtempSync(join(tmpdir(), "frizz-queries-"))
try {
  mkdirSync(dirname(out), { recursive: true })
  const database = join(scratch, "ui.db")
  createStorage(database, "p").close()
  const args = ["generate:typescript", "queries/**/*.sql", "--url", `sqlite:${database}`, "--out", out]
  const cli = join(server, "node_modules/reylo/src/cli.js")
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { cwd: server, encoding: "utf8" })
  if (status !== 0) {
    console.error(`${stdout}${stderr}`.trim())
    process.exitCode = 1
  } else if (check && readFileSync(out, "utf8") !== readFileSync(target, "utf8")) {
    console.error("packages/server/src/queries.ts is out of date: run `nub scripts/generate-queries.mjs`")
    process.exitCode = 1
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
  if (check) rmSync(out, { force: true })
}

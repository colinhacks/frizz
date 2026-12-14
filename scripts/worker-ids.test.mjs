import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { driftSettings, workerIds, renderWorkerConfig } from "./lib/worker-ids.mjs"
import "./fixtures/worker-ids.mjs"

const ids = workerIds()

test("CI and a partial environment cannot fall back to a local account", () => {
  const local = new URL("data:,not-a-file")
  for (const env of [{ CI: "1" }, { GITHUB_ACTIONS: "true" }, { CLOUDFLARE_ACCOUNT_ID: ids.CLOUDFLARE_ACCOUNT_ID }]) {
    assert.throws(() => workerIds(env, local), /Missing or invalid Worker setting/)
  }
  for (const key of Object.keys(ids)) {
    assert.throws(() => workerIds({ ...ids, [key]: "" }), new RegExp(key))
    assert.throws(() => workerIds({ ...ids, [key]: ids[key] + '"\n' }), new RegExp(key))
  }
})

test("drift requires a single board label alongside the IDs, upload does not", () => {
  assert.equal(driftSettings().FRIZZ_WATCHED_CLAIM, "mapleworks")
  assert.deepEqual(workerIds(ids), ids)
  assert.ok(!("FRIZZ_WATCHED_CLAIM" in ids))
  for (const label of [undefined, "", "maple.example", "-maple", "a/board", "a".repeat(64)]) {
    assert.throws(() => driftSettings({ ...ids, FRIZZ_WATCHED_CLAIM: label }), /FRIZZ_WATCHED_CLAIM/)
  }
})

test("both workflows receive the same pins and only the registrar gets D1", () => {
  for (const name of ["deploy", "drift"]) {
    const workflow = readFileSync(new URL(`../.github/workflows/workers-${name}.yml`, import.meta.url), "utf8")
    for (const key of Object.keys(ids)) assert.ok(workflow.includes(key + ": ${{ secrets." + key + " }}"), key)
    assert.equal(workflow.includes("FRIZZ_WATCHED_CLAIM: ${{ secrets.FRIZZ_WATCHED_CLAIM }}"), name === "drift")
  }
  for (const worker of ["relay", "registrar"]) {
    const toml = renderWorkerConfig(worker, ids)
    assert.ok(toml.includes(`account_id = "${ids.CLOUDFLARE_ACCOUNT_ID}"`))
    assert.ok(toml.includes(`id = "${ids.FRIZZ_CLAIMS_NAMESPACE_ID}"`))
    assert.equal(toml.includes(`database_id = "${ids.FRIZZ_CLAIMS_DATABASE_ID}"`), worker === "registrar")
    assert.doesNotMatch(toml, /__[A-Z_]+__/)
  }
})

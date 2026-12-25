import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const script = fileURLToPath(new URL("./generate-queries.mjs", import.meta.url))
const skip = Number(process.versions.node.split(".")[0]) < 24 ? "Reylo's generator needs Node 24" : false

test("packages/server/src/queries.ts matches the statements and tables it is written from", { skip }, () => {
  const { status, stderr } = spawnSync(process.execPath, [...process.execArgv, script, "--check"], { encoding: "utf8" })
  assert.equal(status, 0, stderr)
})

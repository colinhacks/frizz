import { test } from "node:test"
import assert from "node:assert/strict"
import type { Query } from "reylo"
import { scopeDatabase } from "./project-scope.ts"
import getWake from "../queries/wake/get_wake.sql"
import insertWake from "../queries/wake/insert_wake.sql"
import listWakes from "../queries/wake/list_wakes.sql"
import { Database } from "./sqlite.ts"
import { ensureWakeDeliverySchema } from "./wake-store.ts"

const wake = { id: "w", slug: "t", sessionId: "s", fenceId: "f", hintKey: "k", message: "m", reason: "r", now: 1, notBefore: 1 }

test("run binds the scope's own project, whatever the caller passes, and counts only writes", () => {
  const db = new Database(":memory:")
  ensureWakeDeliverySchema(db)
  const a = scopeDatabase(db, "a")
  const b = scopeDatabase(db, "b")

  assert.deepEqual(a.run(insertWake, { ...wake, ...{ project_id: "b" } }), { id: "w" })
  assert.equal(a.run(getWake, { id: "w" })?.project_id, "a")
  assert.deepEqual(b.run(listWakes), [])
  assert.deepEqual([a.writes(), b.writes()], [1, 0])
})

test("run refuses a statement that does not name :project_id", () => {
  const db = new Database(":memory:")
  ensureWakeDeliverySchema(db)
  const unscoped = { ...getWake, params: ["id"] } as unknown as Query<{ id: string }, { id: string }, "maybeOne", "sqlite">
  // @ts-expect-error its parameters have no project_id, so it does not typecheck either
  assert.throws(() => scopeDatabase(db, "a").run(unscoped, { id: "w" }), /unscoped statement/)
})

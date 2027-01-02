// Prints the path, from packages/server, of a database holding the tables a fresh Frizz has: what Reylo
// types the .sql files against (../.reylo.yaml). One file per schema, so runs that overlap share it and
// none is ever rewritten. Run by plain node, never nub, whose preload would send it back here.
import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, renameSync } from "node:fs"
import { enableCompileCache, registerHooks } from "node:module"
import { join } from "node:path"

enableCompileCache() // every process that runs from source runs this once

// The stores that create the tables import .sql files. Creating a table runs none of those, so here they
// load as nothing.
registerHooks({
  load: (url, context, next) =>
    url.endsWith(".sql") ? { format: "module", source: "export default undefined", shortCircuit: true } : next(url, context),
})
const { Database } = await import("../src/sqlite.ts")
const { ensureFrizzSchema } = await import("../src/frizz-db.ts")

const db = new Database(":memory:")
ensureFrizzSchema(db)
const schema = JSON.stringify(db.prepare("SELECT sql FROM sqlite_master ORDER BY name").all())
const cache = "reylo/.cache"
const name = `schema-${createHash("sha256").update(schema).digest("hex").slice(0, 16)}.db`
const dir = join(import.meta.dirname, "..", cache)
const file = join(dir, name)
if (!existsSync(file)) {
  mkdirSync(dir, { recursive: true })
  const partial = `${file}.${randomUUID()}`
  db.prepare("VACUUM INTO ?").run(partial)
  renameSync(partial, file)
}
console.log(`${cache}/${name}`)

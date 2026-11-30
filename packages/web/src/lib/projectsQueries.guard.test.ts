import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// The project list and the rail counts are read through lib/projectsQueries.ts and nowhere else. Both
// keys are machine-wide, so every reader shares one cache entry, and a reader with its own query function
// decides what a fetch does whenever it happens to be the one that starts it: until 2026-11-30 eight
// readers each wrote their own, and colinhacks/frizz#97 added a step to five of them. A cache operation on
// the key (an invalidation, a seeded value) is not a reader, and fixtures and tests are their own shells.

const src = fileURLToPath(new URL("../", import.meta.url))
const sources = globSync("**/*.{ts,tsx}", { cwd: src })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx$/.test(file) && file !== "lib/projectsQueries.ts")
  .map((file) => [file, readFileSync(`${src}/${file}`, "utf8")] as const)
const isComment = (line: string) => /^\s*(?:\/\/|\/?\*|\{\/\*)/.test(line)

test("only lib/projectsQueries.ts asks the server for the project list or the rail counts", () => {
  // A call on an API object (`rpc.projectsList()`, `rpcFor(slug).projectsRailCounts()`), on one line of code.
  const callers = sources.filter(([, text]) => text.split("\n").some((line) => !isComment(line) && /[\w)\]]\.(?:projectsList|projectsRailCounts)\s*\(/.test(line))).map(([file]) => file)
  assert.deepEqual(callers, [], "read them through useProjectsList and useProjectCounts")
})

test("no query is declared on either key outside lib/projectsQueries.ts", () => {
  const queries = sources.flatMap(([file, text]) =>
    text.split("\n").flatMap((line, index) =>
      /queryKey:\s*\[\s*"(?:projectsList|projectsRailCounts)"/.test(line) && !isComment(line) && !/(?:invalidate|refetch|remove|cancel|reset)Queries|[sg]etQueryData/.test(line) ? [`${file}:${index + 1}`] : [],
    ),
  )
  assert.deepEqual(queries, [], "a useQuery on either key is a second query function for one cache entry")
})

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

// The processes a browser reaches: the server (index.ts) and the launcher in front of it
// (restart-supervisor.ts). A throw out of either one's raw listener ends that process for everyone
// (raw-listener.ts), so each listener they create goes through answerThrows, and each upgrade listener
// through dropOnThrow. An inline listener handed straight to `createServer` is the shape that let
// `GET /project/%E0` end the board.
const BROWSER_FACING = ["index.ts", "restart-supervisor.ts"]

test("every raw listener a browser reaches is guarded against a throw", () => {
  for (const file of BROWSER_FACING) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8")
    const bare = [
      // `(?!\s|…)` so the `\s*` before it cannot give back a space to slip past the lookahead.
      ...source.matchAll(/\b(?:createServer|createHttpServer)\(\s*(?!\s|answerThrows\()(?:async\s*)?\(/gu),
      ...source.matchAll(/\.on\(\s*"upgrade"\s*,\s*(?!\s|dropOnThrow\()/gu),
    ].map((m) => source.slice(0, m.index).split("\n").length)
    assert.deepEqual(bare, [], `${file}: an unguarded raw listener at line(s) ${bare.join(", ")}`)
  }
})

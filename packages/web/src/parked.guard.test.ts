// THE PARKED PAGE STAYS NEXT TO NOTHING. A long-hidden tab goes there to give a board's memory back
// (lib/parking.ts), so whatever the page loads is paid once per hidden tab, all day: one import of the store
// or of @frizz/shared would bring React's cache, valtio and every zod schema along, and the page would still
// look and work the same. So this walks what it imports and weighs what it ships.
import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { build } from "esbuild"

const src = fileURLToPath(new URL(".", import.meta.url))
const ALLOWED = ["lib/navigation.ts", "lib/notifications.ts", "lib/parkedTab.ts", "parked.ts"]

test("the parked page runs its own few modules and no package, in a few kilobytes", async () => {
  const out = await build({ entryPoints: [`${src}parked.ts`], bundle: true, minify: true, format: "esm", write: false, metafile: true, absWorkingDir: src, logLevel: "silent" })
  assert.deepEqual(Object.keys(out.metafile.inputs).sort(), ALLOWED, "each of these is loaded by every parked tab")
  const bytes = out.outputFiles[0]!.contents.byteLength
  assert.ok(bytes < 8_000, `the parked page's script is ${bytes} bytes`)
  const html = readFileSync(`${src}../parked.html`, "utf8")
  assert.equal(html.match(/<script[^>]*\bsrc=/g)?.length, 1, "one module, and nothing else fetched to run")
  assert.doesNotMatch(html, /\son\w+=/, "an inline handler does not run under the built page's script policy")
})

// The two halves of parking that no type connects: the page is what a server without it is told apart by, and
// its own script spells the key the board leaves the tab's address under.
test("the parked page and the board agree on the marker and the key", () => {
  const html = readFileSync(`${src}../parked.html`, "utf8")
  const parking = readFileSync(`${src}lib/parking.ts`, "utf8")
  const key = /PARKED_KEY = "([^"]+)"/.exec(readFileSync(`${src}lib/parkedTab.ts`, "utf8"))![1]!
  const moved = /MOVED_KEY = "([^"]+)"/.exec(readFileSync(`${src}lib/navigation.ts`, "utf8"))![1]!
  assert.match(html, /<html[^>]*\bdata-frizz-parked/)
  assert.match(parking, /includes\("data-frizz-parked"\)/)
  assert.ok(html.includes(`read("sessionStorage", "${key}")`))
  assert.ok(html.includes(`sessionStorage.setItem("${moved}"`), "the way back hands the notifications on")
})

// A second place that raises one is a second place that loses its clicks when the tab moves.
test("a desktop notification is raised in lib/notifications.ts and nowhere else", () => {
  const raising = globSync("**/*.{ts,tsx}", { cwd: src })
    .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx?$/.test(file))
    .filter((file) => readFileSync(`${src}${file}`, "utf8").split("\n").some((line) => !/^\s*(?:\/\/|\/?\*)/.test(line) && /\bnew Notification\(|\.showNotification\(/.test(line)))
  assert.deepEqual(raising, ["lib/notifications.ts"])
})

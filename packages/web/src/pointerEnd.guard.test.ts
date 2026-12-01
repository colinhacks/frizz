import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// A PRESS ENDS IN `pointerup` OR IN `pointercancel`, and code that waits for the end has to hear both. A
// touch the browser takes over for a scroll or its own text selection ends in `pointercancel` and never
// sends `pointerup`, so whatever waited on `pointerup` alone stayed mid-press: the transcript's Comment
// button stayed hidden after a long press until the next tap (colinhacks/frizz#95). Every other listener in
// the app already paired them. This holds the pair in every file, by count, so a second `pointerup`
// listener added beside a paired one is caught too.

const src = fileURLToPath(new URL("./", import.meta.url))
const production = globSync("**/*.{ts,tsx}", { cwd: src })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx$/.test(file))

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

test("every pointerup listener has a pointercancel listener beside it", () => {
  const unpaired: string[] = []
  for (const file of production) {
    const text = readFileSync(`${src}/${file}`, "utf8")
    const listeners = [
      [/addEventListener\("pointerup"/g, /addEventListener\("pointercancel"/g, `addEventListener("pointerup")`],
      [/\bonPointerUp\b/g, /\bonPointerCancel\b/g, "onPointerUp"],
    ] as const
    for (const [up, cancel, name] of listeners) {
      const ups = count(text, up)
      const cancels = count(text, cancel)
      if (ups > cancels) unpaired.push(`${file}: ${ups} × ${name}, ${cancels} for pointercancel`)
    }
  }
  assert.deepEqual(unpaired, [], "listen for pointercancel wherever pointerup ends a press")
})

test("the scan finds the listeners it is guarding", () => {
  // A scan that matched nothing would pass on any code.
  const all = production.map((file) => readFileSync(`${src}/${file}`, "utf8")).join("\n")
  assert.ok(count(all, /addEventListener\("pointerup"/g) >= 4)
  assert.ok(count(all, /\bonPointerUp\b/g) >= 3)
})

import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// "IS A FINGER THE WAY IN" CHANGES UNDER AN OPEN PAGE: a tablet docked to a keyboard and trackpad, or
// undocked. The stylesheet's `pointer-coarse:` sizes follow it at once, so a script that kept the answer
// it read earlier drew half the page for a finger and half for a mouse. TranscriptComments kept it as a
// module constant until 2026-12-01, so a docked iPad wrote comments in the phone's sheet and sized the
// Comment button for a finger while everything around it had gone to the mouse's sizes.
//
// So the answer is never stored. A handler reads `isTouchPrimary()` inline when it runs; a render takes
// `useTouchPrimary()`, which re-renders on the change (lib/touch.ts).

const src = fileURLToPath(new URL("../", import.meta.url))
const production = globSync("**/*.{ts,tsx}", { cwd: src })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx$/.test(file))

const STORED = /\b(?:const|let|var)\s+\w+\s*=\s*isTouchPrimary\(\)/g

test("the touch read is never stored, so nothing keeps an answer the page has moved past", () => {
  const stored: string[] = []
  for (const file of production) {
    const text = readFileSync(`${src}/${file}`, "utf8")
    for (const match of text.matchAll(STORED)) stored.push(`${file}: ${match[0]}`)
  }
  assert.deepEqual(stored, [], "read isTouchPrimary() inline in a handler, or useTouchPrimary() in a render")
})

test("the scan reads the files that read the touch query", () => {
  // A scan that matched no file would pass on any code.
  const readers = production.filter((file) => /\bisTouchPrimary\(\)|\buseTouchPrimary\(\)/.test(readFileSync(`${src}/${file}`, "utf8")))
  assert.ok(readers.length >= 3, `found ${readers.join(", ")}`)
  assert.ok(STORED.test("const COARSE = isTouchPrimary()"))
})

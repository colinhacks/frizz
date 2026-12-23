import assert from "node:assert/strict"
import { test } from "node:test"
import { lineReader } from "./line-reader.ts"

function reading(maxBytes?: number): { read: (chunk: Buffer | string) => void; lines: string[]; overflows: () => number } {
  const lines: string[] = []
  let overflows = 0
  return { read: lineReader((line) => lines.push(line), () => { overflows++ }, maxBytes), lines, overflows: () => overflows }
}

test("lines come out whole however the bytes arrive, characters split between two chunks included", () => {
  const text = "{\"a\":\"é\"}\n\n  {\"b\":\"🐝🐝\"}  \r\n{\"c\":3}\nleft over"
  const bytes = Buffer.from(text)
  for (const size of [1, 2, 3, 5, 7, bytes.length]) {
    const { read, lines } = reading()
    for (let at = 0; at < bytes.length; at += size) read(bytes.subarray(at, at + size))
    assert.deepEqual(lines, ["{\"a\":\"é\"}", "{\"b\":\"🐝🐝\"}", "{\"c\":3}"], `in chunks of ${size}`)
  }
})

test("a line past the limit is left out whole, told once, and the next one is read", () => {
  const { read, lines, overflows } = reading(10)
  for (const chunk of ["first\n01234", "56789ab", "cdef", "ghi\nnext\n", "0123456789\n", "0123456789a\nlast\n"]) read(chunk)
  assert.deepEqual(lines, ["first", "next", "0123456789", "last"])
  assert.equal(overflows(), 2)
})

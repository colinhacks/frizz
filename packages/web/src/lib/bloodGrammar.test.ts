import assert from "node:assert/strict"
import test from "node:test"
import { highlightToHtml } from "./syntaxHighlight.ts"

// The words the grammar colored as keywords, in order.
const keywords = (code: string) =>
  [...highlightToHtml(code, "blood").matchAll(/<span class="hljs-keyword">([^<]*)<\/span>/g)].map((m) => m[1])
const strings = (code: string) =>
  [...highlightToHtml(code, "blood").matchAll(/<span class="hljs-string">/g)].length

test("a function's clauses are keywords, and its name is a function", () => {
  const code = "pub fn Cart.save(mut c: Cart) -> u64 needs { std.sys.Fs } fails { Full } {"
  assert.deepEqual(keywords(code), ["pub", "fn", "mut", "needs", "fails"])
  assert.match(highlightToHtml(code, "blood"), /<span class="hljs-title function_">save<\/span>/)
})

// Most of Blood's keywords are also ordinary names, and position decides.
test("a contextual word is a keyword only where it acts as one", () => {
  assert.deepEqual(keywords("let (a, b) = all { load(), save() }"), ["let", "all"])
  assert.deepEqual(keywords("if n == all { return }"), ["if", "return"])
  assert.deepEqual(keywords("for scope in from.scope {"), ["for", "in"])
  assert.deepEqual(keywords("with_timeout(5) { race { a(), b() } }"), ["with_timeout", "race"])
  assert.deepEqual(keywords("defer close(move file)"), ["defer", "move"])
  assert.deepEqual(keywords("job.type is .Some(view)"), ["is"])
  assert.deepEqual(keywords("std.r#test.check(r#fn)"), [])
})

test("a range ends at its number, and a tuple's index is not one", () => {
  assert.match(highlightToHtml("0..10", "blood"), /<span class="hljs-number">0<\/span>\.\.<span class="hljs-number">10<\/span>/)
  assert.doesNotMatch(highlightToHtml("pair.0", "blood"), /hljs-number/)
})

test("code inside a string's hole is code, and the string closes after it", () => {
  assert.deepEqual(keywords('let s = "n: ${if ok { "yes" } else { "no" }}!"\nreturn s'), ["let", "if", "else", "return"])
  assert.equal(strings('r#"a "quoted" word"# + "plain"'), 2)
  assert.equal(strings('let s = """\n  one\n  """\nlet t = 1'), 1)
})

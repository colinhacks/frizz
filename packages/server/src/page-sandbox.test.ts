import assert from "node:assert/strict"
import { Readable } from "node:stream"
import { buffer } from "node:stream/consumers"
import { test } from "node:test"
import { pageEtag, pageLength, pageScript, pageScriptInserter, pageScriptOffset, withPageScript } from "./page-sandbox.ts"

const plain = pageScript()
const script = plain.bytes.toString()
const source = JSON.parse(script.slice("<script>(0, eval)(".length, -")</script>".length)) as string

test("the script goes in before the page's first, and after whatever decides how the page is read", () => {
  const opens = (opening: string, rest: string) =>
    assert.equal(withPageScript(Buffer.from(opening + rest), plain).toString(), opening + script + rest, opening.slice(0, 80))
  opens("<!doctype html>", "<div id=root></div><script>draw()</script>")
  opens("<!DOCTYPE html>\n<html lang=\"en\" data-a='>'>\n<head>", "\n<meta charset=utf-8>")
  opens("\ufeff<!doctype html>", "<p>a byte order mark is not text")
  opens("<!-- made by a worker > with care --><!--><!doctype html><!-- <head> --><html><head data-x>", "<title>é</title>")
  opens("<html>", "<body><header>not a head</header>")
  opens("<!doctype html>", "<header>not a head</header>")
  opens("", "<script>draw()</script><!doctype html>")
  opens("", "<!-- never closed <html><head>")
  assert.ok(!script.includes("\n"), "one line, so the page's own keep their numbers")
  assert.equal(script.lastIndexOf("<"), script.indexOf("</script>"), "one script, that nothing in it closes early")
})

test("a page streamed in any pieces is the page read whole, at the length its headers promise", async () => {
  for (const size of [0, 40, 70_000, 200_000]) {
    const page = Buffer.from(`<!doctype html><html><head>${"é".repeat(size)}</head>`)
    for (const piece of [7, 65_536, page.length]) {
      if (piece === 7 && size > 70_000) continue
      const pieces = Array.from({ length: Math.ceil(page.length / piece) }, (_, i) => page.subarray(i * piece, (i + 1) * piece))
      const sent = await buffer(Readable.from(pieces).pipe(pageScriptInserter(plain)))
      assert.ok(sent.equals(withPageScript(page, plain)), `${size} in ${piece}s`)
      assert.equal(sent.length, pageLength(page.length, plain))
    }
  }
  assert.equal(pageLength(0, plain), 0, "an empty file is served empty")
  assert.notEqual(pageEtag('W/"a-b"', plain), 'W/"a-b"')
  assert.match(pageEtag('W/"a-b"', plain), /^W\/"a-b-[\w-]{8}"$/)
})

/** The script in a window that refuses what a sandboxed one does, then the page's own code. */
function inPage(code: string, refuses = true): unknown {
  const own = { get: () => { if (refuses) throw new Error("SecurityError"); return "the browser's own" }, configurable: true }
  const document = Object.defineProperty({ currentScript: { remove() {} } }, "cookie", own)
  const window = Object.defineProperties({}, { localStorage: own, sessionStorage: own }) as Record<string, unknown>
  class Storage { get length() { throw new TypeError("Illegal invocation") } }
  new Function("window", "document", "Storage", source)(window, document, Storage)
  return new Function("document", "Storage", "localStorage", "sessionStorage", code)(document, Storage, window.localStorage, window.sessionStorage)
}

test("storage a sandboxed page is refused behaves as storage", () => {
  assert.deepEqual(inPage(`
    const empty = [localStorage.getItem("theme"), localStorage.length, localStorage.theme === undefined, localStorage.key(0)]
    localStorage.setItem("theme", "dark")
    localStorage.count = 3
    const held = [localStorage.theme, localStorage["count"], localStorage.length, localStorage.key(1), Object.keys(localStorage), { ...localStorage }, "theme" in localStorage, "none" in localStorage]
    delete localStorage.count
    localStorage.removeItem("none")
    const after = [localStorage.length, sessionStorage.length, localStorage instanceof Storage]
    localStorage.clear()
    return { empty, held, after, cleared: localStorage.length }
  `), {
    empty: [null, 0, true, null],
    held: ["dark", "3", 2, "count", ["theme", "count"], { theme: "dark", count: "3" }, true, false],
    after: [1, 0, true],
    cleared: 0,
  })
  // A key that is one of the methods' names is kept, and the method still answers.
  assert.deepEqual(inPage(`localStorage.setItem("getItem", "x"); return [localStorage.getItem("getItem"), localStorage.length]`), ["x", 1])
})

test("so does a cookie, and what the browser does allow is left alone", () => {
  assert.deepEqual(inPage(`
    const before = document.cookie
    document.cookie = "a=1=1; path=/"
    document.cookie = "b=2; Max-Age=60"
    const both = document.cookie
    document.cookie = "a=; expires=Thu, 01 Jan 1970 00:00:00 GMT"
    document.cookie = "c=3; max-age=0"
    return [before, both, document.cookie]
  `), ["", "a=1=1; b=2", "b=2"])
  assert.deepEqual(inPage("return [localStorage, sessionStorage, document.cookie]", false), Array(3).fill("the browser's own"))
})

test("a page with no icon of its own gets its project's, and one that has one keeps it", () => {
  const icon = "data:image/svg+xml,</script>"
  const sent = pageScript(icon)
  const added = sent.bytes.toString().slice(script.length)
  assert.ok(sent.bytes.toString().startsWith(script) && !added.includes("\n"))
  assert.equal(added.indexOf("</script>"), added.length - "</script>".length, "nothing in the icon closes it early")
  assert.notEqual(sent.tag, pageScript().tag, "a new icon is a new entity")
  assert.equal(pageLength(10, sent), 10 + sent.bytes.length)
  // What the script adds to a page that names these icons.
  const addedOn = (board: string, ...own: (string | null)[]) => {
    const page = new URL("/_frizz/acme/local-file?path=/tmp/page.html", board)
    const links: object[] = []
    const document = { currentScript: { remove() {} }, querySelectorAll: () => own.map((href) => ({ href: href === null ? "" : new URL(href, page).href })), createElement: () => ({}), head: { append: (link: object) => links.push(link) } }
    new Function("document", "location", "addEventListener", added.slice("<script>".length, -"</script>".length))(document, page, (_event: string, run: () => void) => run())
    return links
  }
  const addedTo = (...own: (string | null)[]) => addedOn("http://127.0.0.1:4400", ...own)
  const project = [{ rel: "icon", href: icon }]
  assert.deepEqual(addedTo(), project)
  for (const own of ["data:image/png,x", "https://example.com/icon.png", "data:,"]) assert.deepEqual(addedTo("/favicon.svg", own), [], own)
  // The sandbox loads none of these, so the page has as good as named none.
  const unloadable = ["/favicon.svg", "icon.png", "file:///tmp/icon.png", null]
  assert.deepEqual(addedTo(...unloadable, "//cdn.example.com/icon.svg"), project)
  // Over `https:` the board's own files still answer a sandboxed page nothing, and a CDN's address takes its scheme.
  assert.deepEqual(addedOn("https://board.example.com", ...unloadable, "https://board.example.com/icon.svg"), project)
  assert.deepEqual(addedOn("https://board.example.com", "//cdn.example.com/icon.svg"), [])
})

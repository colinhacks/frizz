import assert from "node:assert/strict"
import { test } from "node:test"
import { entryScriptOf, isStale } from "./staleBundle.ts"

test("the entry module is the shell's module script, not its classic scripts", () => {
  const shell = `<!doctype html><html><head>
    <script>window.boot = 1</script>
    <script type="module" crossorigin src="/assets/index-AAAA.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-BBBB.js">
  </head></html>`
  assert.equal(entryScriptOf(shell), "/assets/index-AAAA.js")
  assert.equal(entryScriptOf("<!doctype html><p>no scripts</p>"), null)
})

test("a page is a build behind only when both shells name an entry and they differ", () => {
  assert.equal(isStale("/assets/index-OLD.js", "/assets/index-NEW.js", null), true)
  assert.equal(isStale("/assets/index-NEW.js", "/assets/index-NEW.js", null), false)
  // The server could not be asked, or answered something that is not a shell.
  assert.equal(isStale("/assets/index-OLD.js", null, null), false)
  assert.equal(isStale(null, "/assets/index-NEW.js", null), false)
})

test("a page reloads once for each shell it is behind, so a reload that lands stale again stops", () => {
  assert.equal(isStale("/assets/index-OLD.js", "/assets/index-NEW.js", "/assets/index-NEW.js"), false)
  // A later build is a new reason to reload.
  assert.equal(isStale("/assets/index-NEW.js", "/assets/index-NEWER.js", "/assets/index-NEW.js"), true)
})

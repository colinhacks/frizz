import assert from "node:assert/strict"
import test from "node:test"
import { renderCodeBody } from "./codeBody.ts"
import { renderDiffFence } from "./codeDiff.ts"
import { renderDiff } from "./diff/index.ts"
import {
  renderHighlightedCode,
  resolveFenceLanguage,
  resolveFileLanguage,
  SUPPORTED_FENCE_LANGUAGES,
  type SupportedFenceLanguage,
} from "./syntaxHighlight.ts"

// A real line or two per language. The record is typed over the table, so a language added there has no
// passing test until it has code here.
const SAMPLES: Record<SupportedFenceLanguage, string> = {
  bash: 'for f in *.txt; do echo "$f"; done # list',
  blood: 'pub fn Cart.total(c: Cart) -> u64 needs { std.sys.Clock } { c.qty * 3 } // sum',
  c: '#include <stdio.h>\nint main(void) { return 0; } /* done */',
  cpp: 'template <typename T> class Box { public: T value = 1; }; // boxed',
  csharp: 'public async Task<int> CountAsync(string name) => await db.CountAsync($"{name}"); // rows',
  css: '.card { color: "red"; } /* tone */',
  diff: "-const a = 1\n+const a = 2",
  go: 'func Total(items []Item) (int, error) {\n\tdefer mu.Unlock() // held\n\treturn len(items), nil\n}',
  java: 'public final class Box { private int size = 1; } // boxed',
  javascript: "const total = items.length // count",
  json: '{ "retries": 3, "enabled": true }',
  markdown: "# Title\n\n- **one**",
  python: 'def total(items): return len(items)  # count',
  rust: "pub fn total(items: &[u32]) -> usize { items.len() } // count",
  sql: "SELECT name FROM users WHERE id = 1 -- one row",
  toml: '[server]\nport = 8080 # http',
  typescript: "const total: number = items.length // count",
  xml: '<a href="/x">hi</a>',
  yaml: "retries: 3 # tries",
}
const LANGUAGES = Object.keys(SUPPORTED_FENCE_LANGUAGES) as SupportedFenceLanguage[]
// diff/highlight.ts says why each of these is plain in an Edit card.
const PLAIN_IN_EDIT_CARDS = new Set<SupportedFenceLanguage>(["markdown", "diff"])

// THE CLASS: a language colored on one code surface and gray on another. Go was, for months.
test("every language, by every name it has, is colored on every code surface", () => {
  for (const language of LANGUAGES) {
    const code = SAMPLES[language]
    for (const name of SUPPORTED_FENCE_LANGUAGES[language]) {
      assert.equal(resolveFenceLanguage(name), language, `a \`\`\`${name} fence`)
      assert.equal(resolveFileLanguage(`src/file.${name}`), language, `a .${name} file`)
      assert.match(renderHighlightedCode(code, name), /<span class="hljs-/, `a \`\`\`${name} fence`)
      assert.match(renderCodeBody(`1\t${code.replace(/\n/g, "\n2\t")}`, resolveFileLanguage(`file.${name}`)), /<span class="hljs-/, `a Read card of a .${name} file`)
      if (language !== "diff") {
        const rows = code.split("\n").map((line) => `+${line}`).join("\n")
        assert.match(renderDiffFence(rows, { declared: name }).html, /<span class="hljs-/, `a ${name}-diff fence`)
      }
      const kinds = renderDiff("", code, `src/file.${name}`).hunks.flatMap((h) => h.lines).flatMap((l) => l.tokens).map((t) => t.kind)
      const colored = kinds.some((kind) => !["plain", "punct", "op"].includes(kind))
      assert.equal(colored, !PLAIN_IN_EDIT_CARDS.has(language), `an Edit card on a .${name} file`)
    }
  }
})

test("no name belongs to two languages", () => {
  const names = LANGUAGES.flatMap((language) => [...SUPPORTED_FENCE_LANGUAGES[language]] as string[])
  assert.deepEqual(names.filter((name, i) => names.indexOf(name) !== i), [])
})

test("a fence tagged text stays plain, whatever the code in it is", () => {
  for (const name of ["text", "txt", "plain", "plaintext", ""]) {
    for (const language of ["go", "csharp", "blood"] as const) assert.doesNotMatch(renderHighlightedCode(SAMPLES[language], name), /hljs-/, name)
  }
})

test("fence aliases resolve without guessing unknown languages", () => {
  assert.equal(resolveFenceLanguage("ts title=worker.ts"), "typescript")
  assert.equal(resolveFenceLanguage("JSX"), "javascript")
  assert.equal(resolveFenceLanguage("shell"), "bash")
  assert.equal(resolveFenceLanguage("rs"), "rust")
  assert.equal(resolveFenceLanguage("py"), "python")
  assert.equal(resolveFenceLanguage("yml"), "yaml")
  assert.equal(resolveFenceLanguage("totally-made-up"), "plaintext")
  assert.equal(resolveFenceLanguage(), "plaintext")
})

// A Read card highlights by the PATH in its header rather than a declared fence, so the two resolvers
// have to agree about what a `.ts` file is. They share one alias table for exactly that reason.
test("file paths resolve to the same grammars fences do", () => {
  assert.equal(resolveFileLanguage("/repo/packages/web/src/App.tsx"), "typescript")
  assert.equal(resolveFileLanguage("scripts/shot.mjs"), "javascript")
  assert.equal(resolveFileLanguage(".github/workflows/ci.yml"), "yaml")
  assert.equal(resolveFileLanguage("a/b/index.HTML"), "xml")
  assert.equal(resolveFileLanguage("styles.scss"), "css")
  assert.equal(resolveFileLanguage("README.md"), "markdown")
  assert.equal(resolveFileLanguage("C:\\repo\\main.py"), "python")
})

test("extensionless and unrecognized files stay plaintext rather than guess", () => {
  assert.equal(resolveFileLanguage("Dockerfile"), "bash")
  assert.equal(resolveFileLanguage("/home/me/.zshrc"), "bash")
  assert.equal(resolveFileLanguage("LICENSE"), "plaintext")
  assert.equal(resolveFileLanguage("build/output.bin"), "plaintext")
  assert.equal(resolveFileLanguage("src/main.unknown"), "plaintext")
  assert.equal(resolveFileLanguage(), "plaintext")
  assert.equal(resolveFileLanguage(""), "plaintext")
  assert.equal(resolveFileLanguage("/some/dir/"), "plaintext")
})

test("declared languages highlight multiline source and preserve whitespace", () => {
  const html = renderHighlightedCode("const answer: number = 42\n\tconsole.log(answer)\n", "ts")
  assert.match(html, /^<span class="md-code"><pre><code class="hljs language-typescript">/)
  assert.match(html, /hljs-keyword/)
  assert.match(html, /\n\t<span class="hljs-variable language_">console<\/span>/)
  assert.match(html, /\n<\/code><\/pre>/)
})

// `<pre>` preserves whitespace, so the copy button may not be separated from the code by so much as a
// newline — one would print as a blank first line in every fenced block in the app.
test("every fenced block carries a copy button, and no stray whitespace inside the pre", () => {
  const html = renderHighlightedCode("echo hi\n", "bash")
  assert.match(html, /<\/code><\/pre><button type="button" class="md-code-copy" title="Copy code"><\/button><\/span>\n$/)
  assert.equal(html.match(/<pre>([\s\S]*)<\/pre>/)?.[1].startsWith("<code"), true)
})

test("unknown and missing languages are escaped plaintext, never executable markup", () => {
  const malicious = `</code><img src=x onerror="globalThis.pwned = true">&'`
  for (const language of [undefined, "text", "brainfuck-but-not-enabled"]) {
    const html = renderHighlightedCode(malicious, language)
    assert.match(html, /class="hljs language-plaintext"/)
    assert.ok(!html.includes("<img"))
    assert.ok(html.includes("&lt;/code&gt;&lt;img src=x onerror=&quot;"))
    assert.ok(html.includes("&amp;&#39;"))
  }
})

test("a lightbox fence keeps its name on the block, escaped as plain text", () => {
  const html = renderHighlightedCode("/tmp/a <b>.png  Before\n", " Lightbox ")
  assert.match(html, /<code class="hljs language-lightbox">\/tmp\/a &lt;b&gt;\.png  Before\n<\/code>/)
  // Only the bare name: an info string with more words is an ordinary unknown language.
  assert.match(renderHighlightedCode("x\n", "lightbox extra"), /class="hljs language-plaintext"/)
})

test("a mermaid fence keeps its name on the block too, whatever its case, and only as the whole info string", () => {
  const html = renderHighlightedCode("flowchart LR\n  A --> B\n", " Mermaid ")
  assert.match(html, /<code class="hljs language-mermaid">flowchart LR\n  A --&gt; B\n<\/code>/)
  assert.match(renderHighlightedCode("x\n", "mermaid title=flow"), /class="hljs language-plaintext"/)
  assert.match(renderHighlightedCode("x\n", "mermaidjs"), /class="hljs language-plaintext"/)
})

test("long lines remain intact for the stylesheet to wrap", () => {
  const longToken = "x".repeat(1_024)
  const html = renderHighlightedCode(longToken, "plaintext")
  assert.equal(html.match(/<code[^>]*>([\s\S]*)<\/code>/)?.[1], `${longToken}\n`)
})

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import ts from "typescript"

// AMERICAN ENGLISH, HELD AS A RATCHET. The comments and docs here mix British and American spellings
// (2026-11-30, in packages/web/src + packages/server/src: ~230 "colour" to 1,000+ "color", 127 "centred"
// to 54 "centered"). Most of that text is written by agents, and an agent that reads British forms writes
// them, so the drift feeds itself. A sweep would conflict with every agent landing on `main` at once, so
// this guard holds the line instead of moving it (AGENTS.md § "Spelling: American English"):
//
//   1. COPY IS HELD AT ZERO. A string literal or JSX text in shipped source, and every line of a doc page
//      (README, docs/, a skill), is something a person or a worker reads. No British spelling there.
//   2. EVERYTHING ELSE IS A RATCHET. Each file's count may not rise above american-spelling.baseline.json,
//      and a file missing from it must have none. Lowering a count needs nothing; regenerate the baseline
//      when you want the lower number held:
//
//        FRIZZ_SPELLING_BASELINE=write nub --test scripts/american-spelling.guard.test.mjs
//
// The scan reads the working tree (tracked files plus untracked ones git does not ignore), so a new file
// fails here before it is committed. A hit is a whole word: a name (`bgColour`, `CATALOGUE`, `--colour-x`,
// `codex-catalogue.mjs`) is not counted, because renaming one is a code change, not a
// spelling fix. A quoted word on its own IS counted: `{ label: "Colour" }` and `title="Behaviour"` are
// the commonest shape of menu, tab and column copy. A persisted or external value spelled British goes
// in ALLOW with its reason. "cancelled" / "cancelling" are not on the list at all:
// they are the product's own persisted status values, GitHub's run conclusion and node's test verdict,
// and American dictionaries accept them.

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SELF = "scripts/american-spelling.guard.test.mjs"
const BASELINE = "scripts/american-spelling.baseline.json"

// ── The words ──────────────────────────────────────────────────────────────────────────────────────

// Stems that take -ise/-isation in British and -ize/-ization in American. An explicit list, because
// "-ise" alone also ends promise, exercise, advertise and otherwise.
const IZE_STEMS = "organ|recogn|real|priorit|normal|initial|serial|deserial|summar|custom|optim|minim|maxim|util|final|categor|author|apolog|memor|synchron|visual|standard|special|stabil|sanit|capital|token|local|material|parameter|random|character|critic|general|central|item|modern|neutral|emphas|virtual|container|memo|civil|digit|legal|rational|equal|personal|harmon|symbol|trivial|global|canonical|ideal"
const BRITISH_FORMS = [
  "colour(?:s|ed|ing|ful|less)?",
  "centr(?:e|es|ed|ing)",
  "behaviour(?:s|al|ally)?",
  "(?:favour|honour|labour|neighbour|flavour|humour|rumour|harbour|armour|vapour|savour|endeavour|rigour|vigour|odour|candour|ardour|parlour|tumour|splendour|valour|clamour)(?:s|ed|ing|ite|ites|able|ably|hood|hoods|ful|less)?",
  `(?:${IZE_STEMS})is(?:e|es|ed|ing|er|ers|able|ation|ations)`,
  // Not "analyses": that is also the American plural of analysis.
  "(?:analy|paraly|cataly)s(?:e|ed|ing)",
  "(?:catalogu|analogu)(?:e|es|ed)",
  "(?:licen|defen|offen|preten)ces?",
  "grey(?:s|ed|ing|ish|er|est)?",
  "(?:label|model|travel|signal|level|channel|fuel|total|tunnel|funnel|marshal|dial|counsel|jewel|quarrel|shovel|spiral|duel|pedal|rival)(?:led|ling|ler|lers)",
  "(?:fulfil|enrol|instil|distil)(?:s|ment|ments)?",
  "judgements?",
  "artefacts?",
  "programmes?",
  "(?:met|lit|fib|theat|calib|sab|spect|meag|lust|somb)res?",
  "ageing",
  "focuss(?:ed|es|ing)",
  "benefitt(?:ed|ing)",
  "practis(?:e|ed|es|ing)",
  "manoeuvr(?:e|es|ed|ing)",
]
// A whole word: nothing word-like before it (a `-`, `.` or `/` makes it part of a name or a path), and
// after it neither a word character nor a `.`/`/` that continues one (`catalogue.ts`). A trailing hyphen
// stays a boundary, so prose compounds like "colour-coded" count.
const WORD = new RegExp(String.raw`(?<![\w$@./-])(?:${BRITISH_FORMS.join("|")})(?![\w$]|[./][\w$])`, "gi")

// Legitimate British spellings, each with its reason: a quotation, or a name someone else chose.
// `file` is repo-relative, `word` the exact form; each entry excuses every such hit in that file.
const ALLOW = [
  // (none yet: add { file, word, why } here, and keep the reason honest)
]

/** Every British word in `text`, skipping identifiers. */
export function britishWords(text) {
  const found = []
  for (const m of text.matchAll(WORD)) {
    const word = m[0]
    // UPPER or camel inside the word (CATALOGUE, ColourMode) is an identifier, not prose.
    if (word.slice(1) !== word.slice(1).toLowerCase()) continue
    found.push({ word, index: m.index })
  }
  return found
}

// ── What is copy ───────────────────────────────────────────────────────────────────────────────────

// Doc pages: every line is read by a person or a worker.
const COPY_DOCS = [/^README\.md$/, /^FRIZZ\.md$/, /^docs\/.*\.md$/, /^packages\/[^/]+\/README\.md$/, /^site\/docs\/.*\.html$/, /^cc-worker\/skills\/.*\.md$/, /^\.agents\/skills\/.*\.md$/]
// Shipped source, whose string literals and JSX text are copy: UI text, errors, CLI output, logs an
// operator reads, and everything the server and the worker plugin send to a worker. Not tests, fixtures,
// or the `_live_` / `_stress_` harnesses, whose strings are test data.
const COPY_SOURCE = /^(?:src|packages\/(?:web|server|shared|rpc|registrar|relay)\/src|cc-worker)\/.*\.(?:ts|tsx|mts|mjs)$/
const NOT_SHIPPED = /(?:\.test\.|\.e2e\.|-fixtures?\.|\.fixtures\/|\/fixtures\/|\/_live_|\/_stress_|-mockup-kit\.)/

// The plugin manifests: their descriptions are what a person installing the plugin reads. Named one by
// one, because the scan reads no other JSON (lockfiles, the baseline, fixtures).
const COPY_MANIFESTS = [".claude-plugin/marketplace.json", "cc-worker/.claude-plugin/plugin.json"]

const isCopyDoc = (file) => COPY_MANIFESTS.includes(file) || COPY_DOCS.some((pattern) => pattern.test(file))
const isCopySource = (file) => COPY_SOURCE.test(file) && !NOT_SHIPPED.test(file)

/** The British words in a source file's string literals and JSX text, by line. */
export function copyHits(file, text) {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : /\.m?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const hits = []
  const visit = (node) => {
    const literal = ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
    if (literal) {
      // A comment carried inside a literal is not copy: SQL `--` lines in a schema, a `/* */` in an
      // inlined stylesheet. It is blanked to spaces with its newlines kept, so every later hit keeps the
      // offset, and so the line, it has in the file.
      const blank = (span) => span.replace(/[^\n]/g, " ")
      const prose = node.getText(tree).replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|\s)--\s[^\n]*/g, blank)
      for (const { word, index } of britishWords(prose)) {
        const at = node.getStart(tree) + index
        hits.push({ word, line: tree.getLineAndCharacterOfPosition(at).line + 1 })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return hits
}

// ── The scan ───────────────────────────────────────────────────────────────────────────────────────

const SCANNED = /\.(?:ts|tsx|mts|mjs|js|css|md|html)$/
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((file) => (SCANNED.test(file) || COPY_MANIFESTS.includes(file)) && file !== SELF)
  .filter((file) => {
    // CLAUDE.md is a symlink to AGENTS.md; count the file once, under its own name. A deleted file
    // is still in the index until the deletion is staged.
    try {
      return fs.lstatSync(path.join(root, file)).isFile()
    } catch {
      return false
    }
  })
  .sort()

const allowed = (file, word) => ALLOW.some((entry) => entry.file === file && entry.word.toLowerCase() === word.toLowerCase())

function scan() {
  const counts = {}
  const copy = []
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), "utf8")
    const words = britishWords(text).filter(({ word }) => !allowed(file, word))
    if (words.length > 0) counts[file] = words.length
    if (isCopyDoc(file)) {
      for (const { word, index } of words) copy.push(`${file}:${text.slice(0, index).split("\n").length}  ${word}`)
    } else if (isCopySource(file)) {
      for (const { word, line } of copyHits(file, text)) if (!allowed(file, word)) copy.push(`${file}:${line}  ${word}`)
    }
  }
  return { counts, copy }
}

const { counts, copy } = scan()

if (process.env.FRIZZ_SPELLING_BASELINE === "write") {
  fs.writeFileSync(path.join(root, BASELINE), `${JSON.stringify(counts, null, 2)}\n`)
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0)
  console.log(`wrote ${BASELINE}: ${total} British spellings in ${Object.keys(counts).length} files`)
}

const baseline = JSON.parse(fs.readFileSync(path.join(root, BASELINE), "utf8"))

test("the scan sees the tree it is meant to guard", () => {
  assert.ok(files.length > 1000, `only ${files.length} files matched — the listing has stopped finding the tree`)
  for (const known of ["AGENTS.md", "README.md", "packages/web/src/styles.css", "packages/server/src/workerPrompt.ts", "cc-worker/lib/frizz-tools.mjs"]) {
    assert.ok(files.includes(known), `${known} must be scanned`)
  }
  assert.ok(files.some(isCopyDoc) && files.some(isCopySource), "no file was read as copy")
  for (const entry of ALLOW) assert.ok(entry.why, `the allowlist entry for ${entry.file} needs its reason`)
})

test("the matcher counts British prose and leaves names, values and American forms alone", () => {
  const words = (text) => britishWords(text).map(({ word }) => word)
  assert.deepEqual(words("the colour is centred; Behaviour was normalised and labelled, and its neighbours greyed out"), ["colour", "centred", "Behaviour", "normalised", "labelled", "neighbours", "greyed"])
  assert.deepEqual(words("a colour-coded row, the model catalogue."), ["colour", "catalogue"])
  // Identifiers, paths and properties.
  assert.deepEqual(words("const x = CATALOGUE; bgColour; --colour-x; scripts/pin-bump/codex-catalogue.mjs; md-task-centred; a.centre; colour_x"), [])
  // A lowercase name is indistinguishable from the word, so it counts toward the ratchet. Nobody has to
  // rename it; the count only keeps a new one from arriving.
  assert.deepEqual(words("const colourless = 1"), ["colourless"])
  // A quoted word alone is copy as often as it is a value (a label, a title), so it counts.
  assert.deepEqual(words(`{ label: "Colour" }; title='Behaviour'; state = \`centred\``), ["Colour", "Behaviour", "centred"])
  // The words this guard deliberately does not hold.
  assert.deepEqual(words(`status === "cancelled" || a cancelled turn, cancelling it`), [])
  // American spellings, and the English words that only look like a British suffix.
  assert.deepEqual(words("color center centered behavior normalize catalog gray labeled judgment dialog dialogue analyses emphasis promise exercise advertise otherwise license"), [])
})

test("a string literal or JSX text in shipped source is copy, and a comment is not", () => {
  const hits = (text) => copyHits("x.tsx", text).map(({ word, line }) => `${line}:${word}`)
  assert.deepEqual(hits(`// the colour\nconst a = <p title="Pick a colour">Centred</p>\nconst b = \`labelled \${x} sections\``), ["2:colour", "2:Centred", "3:labelled"])
  assert.deepEqual(hits(`const sql = \`CREATE TABLE t ( -- the behaviour it pins\n  id TEXT )\`; const css = \`a{ /* centre it */ }\`; const v = "cancelled"`), [])
  assert.deepEqual(hits(`const tabs = [{ label: "Colour" }, { label: "Spacing" }]\nconst t = <Tab title="Behaviour" />`), ["1:Colour", "2:Behaviour"])
})

test("a hit after a comment stripped from a literal keeps its own line", () => {
  // A four-line block ahead of the word used to shift the offset: the word on line 7 was reported on line 4.
  const text = "const css = `\n/* one\n   two\n   three\n   four */\na {}\n  the colour`"
  assert.deepEqual(copyHits("x.ts", text).map(({ word, line }) => `${line}:${word}`), ["7:colour"])
  const sql = "const s = `\n-- a note\n-- another\nSELECT 1 -- the behaviour\n, 'centre'`"
  assert.deepEqual(copyHits("x.ts", sql).map(({ word, line }) => `${line}:${word}`), ["5:centre"])
})

test("the plugin manifests are scanned as copy, and no other JSON is", () => {
  for (const manifest of COPY_MANIFESTS) {
    assert.ok(files.includes(manifest), `${manifest} must be scanned`)
    assert.ok(isCopyDoc(manifest), `${manifest} is copy`)
  }
  assert.deepEqual(files.filter((file) => file.endsWith(".json") && !COPY_MANIFESTS.includes(file)), [])
})

test("copy carries no British spelling", () => {
  assert.deepEqual(copy, [], "user-visible copy is American English (AGENTS.md § Spelling): fix the word, or add an ALLOW entry with its reason if it is a quotation or a third-party name")
})

test("no file has more British spellings than its baseline", () => {
  const rose = Object.entries(counts)
    .filter(([file, n]) => n > (baseline[file] ?? 0))
    .map(([file, n]) => `${file}: ${n} (baseline ${baseline[file] ?? 0}) — ${[...new Set(britishWords(fs.readFileSync(path.join(root, file), "utf8")).map(({ word }) => word.toLowerCase()))].join(", ")}`)
  assert.deepEqual(rose, [], "write new text in American English (AGENTS.md § Spelling). Existing British words may stay; only the count is held")
})

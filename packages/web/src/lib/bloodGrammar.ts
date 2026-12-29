import type { HLJSApi, Language, Mode } from "highlight.js"

// BLOOD (blood-lang.org, `.blood`) for highlight.js, which has no grammar for it.
//
// Blood's own editor grammars are TextMate and tree-sitter ones, and each needs an engine Frizz does not
// carry. The one highlight.js grammar on npm (`highlightjs-blood`, unofficial) was five days old on
// 2026-12-29. So this one is Frizz's, written from the language guide and the compiler's token list.
//
// MOST OF BLOOD'S KEYWORDS ARE ALSO ORDINARY NAMES. Only RESERVED never names anything. The rest are
// keywords by position (`all { a(), b() }` runs tasks; `if n == all` reads a variable), so each is held
// to what has to follow it, and a word after a dot is never one.

export const BLOOD_RESERVED = [
  "namespace", "priv", "fn", "struct", "enum", "const", "test", "requires", "ensures", "let", "mut", "move",
  "if", "else", "match", "loop", "for", "while", "continue", "break", "return", "recur", "region",
]
export const BLOOD_SCALARS = ["bool", "str", "u8", "u16", "u32", "u64", "i8", "i16", "i32", "i64", "f16", "f32", "f64"]

// A keyword only in front of `{ … }`, and only where that brace is its own: the head of an `if`, a `while`
// or a `match` ends at a brace too, and a name can come right before it.
const BLOCK_WORDS = "needs|fails|from|catch|provide|scope|fork|all|race_ok|race|quote|try|defer|errdefer"
const NOT_AN_OPERAND = String.raw`(?<!\b(?:if|while|match|in|is|mut|move)\s+!?|[=!<>]=\s*|[-+*/%<&|]\s*)`
// A keyword only in front of something on its line: a name, a literal, a pattern.
const PREFIX_WORDS = "pub|linear|shareable|extern|prop|service|layer|bundle|trait|impl|type|default|is|in|as|where|from|fails|view|dyn|assert|fail|try|defer|errdefer"
/** Every word that is a keyword in some positions and a name in others, for the Edit card's scanner. */
export const BLOOD_CONTEXTUAL = [...new Set(`${BLOCK_WORDS}|${PREFIX_WORDS}|with_timeout`.split("|"))]
const FOLLOWS_A_NAME = "(?:is|in|if|else|catch)\\b"

export function bloodGrammar(hljs: HLJSApi): Language {
  const keywords = {
    keyword: BLOOD_RESERVED,
    built_in: BLOOD_SCALARS, // not `type`: the palette then draws them as the Edit card does
    literal: ["true", "false"],
    "variable.language": ["self", "Self"],
  }
  const escape: Mode = { scope: "char.escape", match: /\\(?:x[\da-fA-F]{2}|u\{[^}\n]*\}|.)|\$\$/ }
  const hole: Mode = { scope: "subst", begin: /\$\{/, end: /\}/, keywords }
  const strings: Mode[] = [
    hljs.END_SAME_AS_BEGIN({ scope: "string", begin: /\br(#*)"/, end: /"(#*)/ }),
    { scope: "string", begin: /"""[ \t]*$/, end: /^[ \t]*"""/, contains: [escape, hole, { scope: "subst", match: /\$[A-Za-z_]\w*/ }] },
    { scope: "string", begin: /\b[bc]"/, end: /"/, contains: [escape] },
    { scope: "string", begin: /"/, end: /"/, contains: [escape, hole, { scope: "subst", match: /\$[A-Za-z_]\w*/ }] },
    { scope: "string", match: /'(?:\\(?:x[\da-fA-F]{2}|u\{[^}\n]*\}|.)|[^'\\\n])'/ },
  ]
  const code: Mode[] = [
    hljs.C_LINE_COMMENT_MODE,
    ...strings,
    { scope: "meta", begin: /@#?[A-Za-z_\d][\w.]*/, contains: [{ begin: /\(/, end: /\)/, contains: strings, endsParent: true }] },
    { scope: "number", match: /\b(?:0[xX][\da-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)(?:_?f(?:32|64)|[ui](?:8|16|32|64))?\b/, relevance: 0 },
    { begin: [/\bfn/, /\s+/, /(?:[\w#]+\.)*/, /(?:r#)?[A-Za-z_]\w*/], beginScope: { 1: "keyword", 4: "title.function" } },
    // A range's dots come before the member rules, or `0..10` and `0..if` read as members.
    { match: /\.\.[.=]?/ },
    { begin: [/\./, /(?:r#)?[a-z_]\w*(?=\()/], beginScope: { 2: "title.function" } },
    { match: /\.(?:(?:r#)?[a-z_]\w*|\d+)|\br#\w+/ },
    { scope: "keyword", match: new RegExp(`${NOT_AN_OPERAND}\\b(?:${BLOCK_WORDS})(?=\\s*\\{)`) },
    { scope: "keyword", match: new RegExp(`\\b(?:${PREFIX_WORDS})(?=[ \\t]+[\\w"'$.([@!-])(?![ \\t]+${FOLLOWS_A_NAME})`) },
    { scope: "keyword", match: /\b(?:with_timeout|assert|fail|try)(?=\()|\bscope(?=\s*\(\s*max_concurrency)|\bimpl(?=<)/ },
    { scope: "built_in", match: /\b(?:simd|buf)(?=<)/ },
    { scope: "title.class", match: /\b(?!Self\b)[A-Z]\w*/ },
    { scope: "title.function", match: new RegExp(`\\b(?!(?:${BLOOD_RESERVED.join("|")}|self)\\b)[a-z_]\\w*(?=\\()`) },
  ]
  // Braces nest inside a hole: `"${if ok { "yes" } else { "no" }}"` ends at its last one.
  hole.contains = [{ begin: /\{/, end: /\}/, keywords, contains: ["self", ...code] }, ...code]
  return { name: "Blood", disableAutodetect: true, keywords, contains: [hljs.SHEBANG(), ...code] }
}

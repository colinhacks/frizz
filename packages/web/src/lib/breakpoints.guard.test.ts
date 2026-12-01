import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { compile } from "tailwindcss"
import { COLUMNS_QUERY, PHONE_QUERY, SPLIT_QUERY, STACKED_QUERY, THEME_BREAKPOINTS, WIDE_QUERY } from "./breakpoints.ts"

// lib/breakpoints.ts is the app's one layout ladder, and styles.css's `@theme` is the same ladder for the
// classes. Nothing but this file makes the two agree, and nothing but this file stops a class from
// spelling a width of its own: until 2026-11-30 the stacked layout was `max-[800px]:` at 45 call sites,
// a drawer's narrow rule was a bare `800px` in ui/Sheet.tsx, and the split was one number in two files
// held together by a comment. If a scan below fails on your change, name the band (or add one to the
// ladder, in both places) rather than widening the scan.

const src = fileURLToPath(new URL("..", import.meta.url))
// Comments stripped: the ladder's header comment names declarations in prose, and a scan that read it would
// take a sentence for a value.
const stylesheets = ["styles.css", "theme.css"].map((file) => readFileSync(`${src}/${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""))

test("the stylesheet declares exactly the ladder lib/breakpoints.ts holds, at the same pixels", () => {
  const declared: Record<string, string> = {}
  for (const css of stylesheets) {
    for (const [, name, value] of css.matchAll(/--breakpoint-([\w-]+)\s*:\s*([^;]+);/g)) declared[name] = value.trim()
  }
  const expected = Object.fromEntries(Object.entries(THEME_BREAKPOINTS).map(([name, px]) => [name, `${px}px`]))
  assert.deepEqual(declared, expected, "each `--breakpoint-*` in @theme is a width in lib/breakpoints.ts THEME_BREAKPOINTS, and each of those is declared")
})

// The query a class compiles to, asked of Tailwind itself with the stylesheet's own declarations, so a
// change to the ladder or to how Tailwind spells a breakpoint reaches the TypeScript that must agree.
async function compiledQuery(candidate: string): Promise<string> {
  const declarations = [...stylesheets.join("\n").matchAll(/--breakpoint-[\w-]+\s*:\s*[^;]+;/g)].map(([line]) => line)
  const compiler = await compile(`@theme {\n${declarations.join("\n")}\n}\n@tailwind utilities;`)
  const query = /@media ([^{]+?)\s*\{/.exec(compiler.build([candidate]))?.[1]
  assert.ok(query, `Tailwind compiled no media query for ${candidate}`)
  return query
}

// Every query a `matchMedia` asks is the one its class compiles to, string for string: the stacked band
// opens a drawer as a modal (ui/Sheet), the split gates a file click beside the thread (StandaloneThreadPage,
// ThreadPane, lib/threadPane.ts), and the wide band stands the pane's rail (lib/threadPane.ts).
for (const [candidate, name, query] of [
  ["max-columns:hidden", "STACKED_QUERY", STACKED_QUERY],
  ["columns:block", "COLUMNS_QUERY", COLUMNS_QUERY],
  ["split:block", "SPLIT_QUERY", SPLIT_QUERY],
  ["wide:block", "WIDE_QUERY", WIDE_QUERY],
] as const) {
  test(`${name} is exactly the query \`${candidate.split(":")[0]}:\` compiles to`, async () => {
    assert.equal(await compiledQuery(candidate), query)
  })
}

// A query is written once, in lib/breakpoints.ts: a string elsewhere that opens with a width or height
// condition (`(min-width: …`, `(width < …`) is a band asked about by hand, which is how ui/Sheet's drawer
// came to disagree with the layout by a pixel. Tests, fixtures and mockups set their own viewports.
// The condition is caught wherever it sits in the query, not only first (`${PHONE_LANDSCAPE_QUERY},
// (max-width: 800px)` is the same bug), and only with a length after it, which a comparison in code
// (`if (width < 500)`) does not have.
const QUERY_LITERAL = /\(\s*(?:(?:min|max)-(?:width|height)\s*:|(?:width|height)\s*[<>]=?)\s*(?:\d*\.?\d+|\$\{[^}]+\})\s*(?:px|r?em)\s*\)/

test("no media query outside lib/breakpoints.ts spells a width of its own", () => {
  for (const caught of ["`(min-width: ${SPLIT_MIN_PX}px)`", '"(width < 800px)"', '"(width>=1200px)"', '"(max-height: 500px)"', "`${PHONE_LANDSCAPE_QUERY}, (max-width: 800px)`", '"(pointer: coarse) and (max-width: 40rem)"']) {
    assert.ok(QUERY_LITERAL.test(caught), `the pattern catches ${caught}`)
  }
  for (const spared of ['"(prefers-reduced-motion: reduce)"', "`(pointer: coarse)`", "if (width < 500) return", "({ width: 1, height: 1 })", "max-width: 720px"]) {
    assert.ok(!QUERY_LITERAL.test(spared), `the pattern leaves ${spared} alone`)
  }
  const offenders: string[] = []
  for (const file of globSync("**/*.{ts,tsx}", { cwd: src })) {
    if (file.endsWith("lib/breakpoints.ts") || /\.test\.tsx?$/.test(file) || /fixture|mockup|-kit\./.test(file)) continue
    readFileSync(`${src}/${file}`, "utf8").split("\n").forEach((line, i) => {
      if (!/^\s*(\/\/|\/\*|\*)/.test(line) && QUERY_LITERAL.test(line)) offenders.push(`${file}:${i + 1}`)
    })
  }
  assert.deepEqual(offenders, [], "these lines write a width into a media query; import the band's query from lib/breakpoints.ts")
})

// The stylesheet's own half: a hand-written `@media` that asks a width or height is the phone's query,
// which no `--breakpoint-*` can say (mobile.guard.test.ts counts its two blocks), or a band the ladder
// does not hold.
test("no stylesheet `@media` asks a width but the phone's", () => {
  const queries = stylesheets.flatMap((css) => [...css.matchAll(/@media\s+([^{]+?)\s*\{/g)].map(([, query]) => query))
  assert.deepEqual(queries.filter((query) => /width|height/.test(query) && query !== PHONE_QUERY), [], "a width belongs in @theme as a `--breakpoint-*`, used through its variant")
})

test("a drawer turns modal at the stacked band's own line, not a width of its own", () => {
  const sheet = readFileSync(`${src}/components/ui/Sheet.tsx`, "utf8")
  const built = /const NARROW_DRAWER_QUERY = (`[^`]*`)/.exec(sheet)?.[1]
  assert.equal(built, "`${STACKED_QUERY}, ${PHONE_LANDSCAPE_QUERY}`", "ui/Sheet.tsx builds NARROW_DRAWER_QUERY from STACKED_QUERY and the sideways phone")
})

// A viewport width written into a class: `max-[800px]:`, `min-[1200px]:`, or an arbitrary
// `[@media(…width…)]:`. A CONTAINER query is not one (`@max-[34rem]/wake:`, WakeDivider.tsx): it asks how
// wide its own box is, which is the point of it, so the `@` in front exempts it. Nor is a size
// (`max-w-[720px]`, `min-h-[440px]`).
const RAW_WIDTH = /(?<![@\w-])(?:max|min)-\[\s*\d*\.?\d+(?:px|rem|em)\s*\]:|\[@media[^\]]*width[^\]]*\]:/g

test("the raw-width pattern catches a width variant and leaves container queries and sizes alone", () => {
  // The negative control: a pattern that matched nothing would pass the scan below on any tree.
  for (const caught of ["max-[800px]:flex-col", "min-[1200px]:block", "max-[40rem]:hidden", "[@media(max-width:800px)]:hidden", "md:max-[900px]:flex-col"]) {
    assert.ok(caught.match(RAW_WIDTH), `${caught} is a raw width`)
  }
  for (const spared of ["@max-[34rem]/wake:hidden", "@min-[34rem]/wake:hidden", "max-w-[720px]", "min-h-[440px]", "max-h-[calc(100vh-68px)]", "max-columns:flex-col", "max-sm:hidden"]) {
    assert.equal(spared.match(RAW_WIDTH), null, `${spared} is not a raw width`)
  }
})

// Mockup galleries lay several variants side by side and wrap them when the window cannot hold the row.
// Those wraps are the gallery's own, sized to its tiles, and say nothing about the app's layout, so they
// keep their numbers. Each entry must still be in its file, so this list cannot outlive what it excuses.
const GALLERY_WRAPS: Record<string, readonly string[]> = {
  "callout-mockup-fixture.tsx": ["max-[1000px]:", "max-[1100px]:"],
  "queued-send-now-mockup-fixture.tsx": ["max-[900px]:"],
  "send-now-shortcut-mockup-fixture.tsx": ["max-[1000px]:"],
}

test("no class spells a viewport width: it names its band in the ladder", () => {
  const offenders: string[] = []
  const excused = new Map<string, Set<string>>()
  for (const file of globSync("**/*.{ts,tsx}", { cwd: src })) {
    if (file.endsWith("breakpoints.guard.test.ts")) continue
    const allowed = GALLERY_WRAPS[file] ?? []
    readFileSync(`${src}/${file}`, "utf8").split("\n").forEach((line, i) => {
      // A comment may name the old spelling (lib/breakpoints.ts's header does); a class never starts a line with one.
      if (/^\s*(\/\/|\/\*|\*)/.test(line)) return
      for (const [hit] of line.matchAll(RAW_WIDTH)) {
        if (allowed.includes(hit)) excused.set(file, (excused.get(file) ?? new Set()).add(hit))
        else offenders.push(`${file}:${i + 1} ${hit}`)
      }
    })
  }
  assert.deepEqual(offenders, [], "these classes spell a width; use the ladder's name for the band (lib/breakpoints.ts: `max-columns:`, `split:`, `phone:`, …)")
  for (const [file, wraps] of Object.entries(GALLERY_WRAPS)) {
    assert.deepEqual([...(excused.get(file) ?? [])].sort(), [...wraps].sort(), `${file} no longer spells all of ${wraps.join(", ")}; drop what is gone from GALLERY_WRAPS`)
  }
})

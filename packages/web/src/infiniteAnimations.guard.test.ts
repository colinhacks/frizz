import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { basename, join } from "node:path"
import { test } from "node:test"

// AN ANIMATION THAT NEVER ENDS ANIMATES TRANSFORM AND OPACITY, AND NOTHING ELSE.
//
// Those two are the compositor's: the browser hands the animation to its GPU thread once and the page does
// nothing more until it stops. Any other property (a stroke, a background, a width, a shadow, a color, a
// filter, a custom property) is the main thread's, a style pass and usually a repaint on every frame. For
// a one-shot entrance that is a few hundred milliseconds of work. For an animation that runs while the app
// sits there, it is a running cost for as long as it runs: until 2026-12-18 the rail's spinner
// (stroke-dashoffset), the working shimmer (background-position) and the home screen's badge ring (a
// registered angle) held a desktop pane over a running thread at 35% busy on a production build with the
// CPU slowed 4×, against 5% with them paused, and a phone's thread page at 13%. On the compositor: 10% and 3%.
//
// So this reads every stylesheet the app ships and every component, finds every animation that runs
// forever (`infinite` in an `animation` shorthand, an `animation-iteration-count: infinite`, a Tailwind
// arbitrary `animate-[…_infinite]`, a `--animate-*` theme entry, a WAAPI `iterations: Infinity`), and
// fails on one whose keyframes touch anything but transform and opacity. runningAnimations.e2e.test.ts
// asks a real browser the same question about the marks that run today. Tailwind's own `animate-spin`
// (rotate) and `animate-pulse` (opacity) are defined by Tailwind, not here, and are both compositor-only.
//
// Fixtures, mockups, kits and tests are left out: nothing the app draws comes from them (app.css).

/** What the compositor runs. The individual transform properties are transforms. */
const COMPOSITED = new Set(["transform", "translate", "rotate", "scale", "opacity"])

/**
 * Infinite animations allowed to animate something else, each with the reason it must. Empty today; an
 * entry here is a cost every running page pays per frame, so it needs a reason that outweighs that.
 */
const ALLOWED: Record<string, string> = {}

const src = import.meta.dirname
const notApp = /fixture|mockup|-kit\.|\.test\./
const stylesheets = globSync("**/*.css", { cwd: src }).map((file) => ({ file, text: stripComments(readFileSync(join(src, file), "utf8")) }))
const sources = globSync("**/*.{ts,tsx}", { cwd: src })
  .filter((file) => !notApp.test(basename(file)))
  .map((file) => ({ file, text: readFileSync(join(src, file), "utf8") }))

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "")
}

/** Splits on commas that are not inside parentheses: `a 1s cubic-bezier(0, 0, 1, 1), b 2s` → two layers. */
function layers(value: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++
    else if (value[i] === ")") depth--
    else if (value[i] === "," && depth === 0) {
      out.push(value.slice(start, i))
      start = i + 1
    }
  }
  out.push(value.slice(start))
  return out.map((layer) => layer.trim()).filter(Boolean)
}

/** Every `@keyframes` in the app's stylesheets, by name, with the properties its frames set. */
function keyframes(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>()
  for (const { text } of stylesheets) {
    for (const match of text.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
      // The block runs to the brace that closes the one this match opened.
      let depth = 1
      let i = match.index + match[0].length
      for (; i < text.length && depth > 0; i++) depth += text[i] === "{" ? 1 : text[i] === "}" ? -1 : 0
      const body = text.slice(match.index + match[0].length, i - 1)
      const properties = new Set([...body.matchAll(/(?:^|[{;])\s*([-\w]+)\s*:/g)].map((m) => m[1]))
      // A frame's own timing function is a descriptor of that frame, not an animated property.
      properties.delete("animation-timing-function")
      found.set(match[1], properties)
    }
  }
  return found
}

/** A translation, whole: the `translate` property's value, or a function with its arguments, parentheses nested up to three deep. */
const TRANSLATION = /\btranslate\s*:[^;}]*|\btranslate(?:X|Y|3d)?\((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\)/g

/** The keyframes that move something by a percentage, which is a percentage of its own size. */
function percentMoves(): Set<string> {
  const names = new Set<string>()
  for (const { text } of stylesheets) {
    for (const [, name, body] of text.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)/g)) {
      if ([...body.matchAll(TRANSLATION)].some(([move]) => /[1-9]\d*%/.test(move))) names.add(name)
    }
  }
  return names
}

type Use = { where: string; name: string; stepped?: boolean }

/** Every animation that never ends, by the keyframes it names and where it is declared. */
function infiniteUses(names: Set<string>): Use[] {
  const uses: Use[] = []
  const fromLayer = (where: string, layer: string) => {
    const tokens = layer.split(/\s+/)
    if (!tokens.includes("infinite")) return
    const name = tokens.find((token) => names.has(token))
    uses.push({ where, name: name ?? `(no keyframes in "${layer}")`, stepped: layer.includes("steps(") })
  }
  for (const { file, text } of stylesheets) {
    for (const block of text.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      const [, selector, body] = block
      const where = `${file} ${selector.trim()}`
      for (const m of body.matchAll(/(?:^|;|\s)animation\s*:\s*([^;]+)/g)) for (const layer of layers(m[1])) fromLayer(where, layer)
      for (const m of body.matchAll(/--animate-[\w-]+\s*:\s*([^;]+)/g)) for (const layer of layers(m[1])) fromLayer(where, layer)
      if (/animation-iteration-count\s*:[^;]*infinite/.test(body)) {
        const named = body.match(/animation-name\s*:\s*([^;]+)/)?.[1]
        for (const name of named ? layers(named) : ["(animation-name set elsewhere)"]) uses.push({ where, name })
      }
    }
  }
  for (const { file, text } of sources) {
    // Inline styles (`animation: "…"`, `animationIterationCount: "infinite"`) and Tailwind arbitrary values.
    for (const m of text.matchAll(/\banimation\s*:\s*["'`]([^"'`]+)["'`]/g)) for (const layer of layers(m[1])) fromLayer(file, layer)
    for (const m of text.matchAll(/animate-\[([^\]]+)\]/g)) for (const layer of layers(m[1].replace(/_/g, " "))) fromLayer(file, layer)
    if (/animationIterationCount\s*:\s*["'`]?infinite/.test(text)) uses.push({ where: file, name: "(inline animationIterationCount: infinite)" })
    if (/iterations\s*:\s*Infinity/.test(text)) uses.push({ where: file, name: "(Web Animations iterations: Infinity)" })
  }
  return uses
}

test("every animation that runs forever animates only transform and opacity", () => {
  const frames = keyframes()
  assert.ok(frames.size > 20, `found only ${frames.size} @keyframes; the parser is wrong`)
  const uses = infiniteUses(new Set(frames.keys()))
  // The live dot, the skeleton's breath and the spinner's lap at least; finding none means the scan broke.
  assert.ok(uses.length >= 5, `found only ${uses.length} infinite animations; the scan is wrong`)
  const offenders = uses.flatMap(({ where, name }) => {
    if (name in ALLOWED) return []
    const properties = frames.get(name)
    if (!properties) return [`${where}: ${name}`]
    const slow = [...properties].filter((property) => !COMPOSITED.has(property))
    return slow.length ? [`${where}: ${name} animates ${slow.join(", ")}`] : []
  })
  assert.deepEqual(offenders, [], "an infinite animation the main thread must run every frame; animate transform or opacity instead")
})

// SAFARI ON IOS MAY KEEP THE OLD SIZE. It hands a smooth transform to its compositor as a distance in pixels, and
// when the element's size then changes, a distance given as a percentage can stay the old one's. The working
// shimmer slid a copy of its label by one percentage and the window round it by the opposite one; a new label
// refreshed only one of them, and the copy slid about over the text (2026-12-19; reproduced on iOS 27.2).
// Safari runs a stepped animation itself, reading the size as it goes, so a film strip is safe.
test("an animation that runs forever moves by a percentage of its size only in steps", () => {
  const moves = percentMoves()
  assert.ok(moves.has("frizz-box-spinner-lap"), "the spinner's strip moves by a percentage; the scan missed it")
  const offenders = infiniteUses(new Set(keyframes().keys())).filter(({ name, stepped }) => moves.has(name) && !stepped)
  assert.deepEqual(offenders.map(({ where, name }) => `${where}: ${name}`), [], "use steps(), or a distance that does not depend on the element's size")
})

test("the scan catches what it is for", () => {
  // The three this replaced, as they were, and a smooth slide by a percentage: each must be found and refused.
  const css = `
    .a { animation: lap 1.1s linear infinite; }
    @keyframes lap { from { stroke-dashoffset: 50; } to { stroke-dashoffset: 0; } }
    .b { animation: sweep 2.2s linear infinite; }
    @keyframes sweep { from { background-position: 200% 0; } to { background-position: -200% 0; } }
    .c { animation: fade 0.3s ease-out, turn 1s cubic-bezier(0, 0, 1, 1) infinite; }
    @keyframes fade { from { opacity: 0; } }
    @keyframes turn { to { --angle: 360deg; } }
    .d { animation: slide 1s linear infinite; }
    @keyframes slide { from { transform: translateX(0); } to { transform: translateX(120%); } }
    .e { animation: nudge 1s linear infinite; }
    @keyframes nudge { to { transform: translateX(12px) scale(150%); } }
    .f { animation: nested 1s linear infinite; }
    @keyframes nested { to { transform: translateX(calc(var(--gutter, 12px) + 50%)); } }
  `
  stylesheets.push({ file: "probe.css", text: css })
  try {
    const frames = keyframes()
    const uses = infiniteUses(new Set(frames.keys())).filter((use) => use.where.startsWith("probe.css"))
    assert.deepEqual(uses.map((use) => use.name).sort(), ["lap", "nested", "nudge", "slide", "sweep", "turn"], "the one-shot fade is not infinite")
    assert.deepEqual([...frames.get("turn")!], ["--angle"])
    assert.ok(percentMoves().has("slide") && !uses.find((use) => use.name === "slide")!.stepped, "a smooth slide by a percentage")
    assert.ok(percentMoves().has("nested"), "a percentage after a nested function")
    assert.ok(!percentMoves().has("nudge"), "a scale's percentage is not a distance")
  } finally {
    stylesheets.pop()
  }
})

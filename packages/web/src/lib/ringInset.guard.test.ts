import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { compile } from "tailwindcss"

// `ring-inset` DRAWS THE RING IN THE WRONG COLOR HERE. The theme names a color `inset` (`bg-inset`, the
// sunken fill), so Tailwind reads `ring-inset` twice: as the inset placement AND as the ring color
// `inset`, and the color rule lands after `ring-border`, `ring-accent/90` or `ring-focus-ink-60` in the
// stylesheet. Until 2026-12-02 that left fifteen rings drawn in the sunken fill: the frames of the
// project chip and a prompt's mention chips, the model grid's checked cell, and eleven keyboard focus
// rings, none of which anyone could see. `inset-ring` / `inset-ring-<color>` is Tailwind's own inset
// ring, with a color of its own, and is what to write instead.

const src = fileURLToPath(new URL("..", import.meta.url))
const stylesheets = ["styles.css", "theme.css"].map((file) => readFileSync(`${src}/${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""))

async function build(candidates: string[]): Promise<string> {
  const colors = [...stylesheets.join("\n").matchAll(/--color-[\w-]+\s*:\s*[^;]+;/g)].map(([line]) => line)
  const compiler = await compile(`@theme {\n${colors.join("\n")}\n}\n@tailwind utilities;`)
  return compiler.build(candidates)
}

test("the cause: `ring-inset` sets the ring's color to the theme's `inset`, and `inset-ring-*` keeps its own", async () => {
  const css = await build(["ring-inset", "inset-ring", "inset-ring-border"])
  assert.match(css, /\.ring-inset\s*\{[^}]*--tw-ring-color:\s*var\(--color-inset\)/, "if this no longer holds, the theme lost its `inset` color and the scan below can go")
  assert.match(css, /\.inset-ring-border\s*\{[^}]*--tw-inset-ring-color:\s*var\(--color-border\)/)
})

test("no class writes `ring-inset`; an inset ring is `inset-ring inset-ring-<color>`", () => {
  const offenders: string[] = []
  for (const file of globSync("**/*.{ts,tsx}", { cwd: src })) {
    if (/\.test\.tsx?$/.test(file)) continue
    readFileSync(`${src}/${file}`, "utf8").split("\n").forEach((line, i) => {
      if (!/^\s*(\/\/|\/\*|\*)/.test(line) && /(^|[\s"'`:])ring-inset(?=[\s"'`]|$)/.test(line)) offenders.push(`${file}:${i + 1}`)
    })
  }
  assert.deepEqual(offenders, [], "these lines write `ring-inset`, which paints the ring in the `inset` fill")
})

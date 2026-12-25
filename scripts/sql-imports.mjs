// Reylo's loader for .sql imports, preloaded by every `nub` in this repo (nub.jsonc).
//
// A nub.jsonc reaches every checkout below it, the worktrees under .frizz/worktrees/ included, and a
// preload that is not installed stops nub from running anything at all there. So a checkout without
// Reylo runs without it, and only an actual .sql import fails.
import { readFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { fileURLToPath } from "node:url"

// Many Node releases crash on a CommonJS package that requires a builtin, ws for one, once a second load
// hook, such as Reylo's, runs beside nub's. Registered first, so it runs beneath Reylo's.
registerHooks({
  load(url, context, nextLoad) {
    let result
    try {
      result = nextLoad(url, context)
    } catch (error) {
      // With an --import of its own, nub before 0.11 hands Node no source for a CommonJS file.
      if (error?.code !== "ERR_INVALID_RETURN_PROPERTY_VALUE" || context.format === "module" || !url.startsWith("file:")) throw error
      return { format: "commonjs-sync", source: readFileSync(fileURLToPath(url)), shortCircuit: true }
    }
    // The format nub itself gives these files takes a path through Node (22.18, 23.11 and 24.8 among
    // them) that works.
    return result.format === "commonjs" && result.source != null ? { ...result, format: "commonjs-sync" } : result
  },
})

try {
  await import("reylo/register")
} catch (error) {
  if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error
}

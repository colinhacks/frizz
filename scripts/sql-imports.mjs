// Reylo's loader for .sql imports, preloaded by every `nub` in this repo (nub.jsonc).
//
// A nub.jsonc reaches every checkout below it, the worktrees under .frizz/worktrees/ included, and a
// preload that is not installed stops nub from running anything at all there. So a checkout without
// Reylo runs without it, and only an actual .sql import fails.
import { registerHooks } from "node:module"

try {
  await import("reylo/register")
} catch (error) {
  if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error
}

// Many Node releases (22.18, 23.11 and 24.8 among them) crash on a CommonJS package that requires a
// builtin, ws for one, once a second load hook, such as Reylo's, runs beside nub's. The format nub
// itself gives these files takes a path through Node that works.
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context)
    return result.format === "commonjs" && result.source != null ? { ...result, format: "commonjs-sync" } : result
  },
})

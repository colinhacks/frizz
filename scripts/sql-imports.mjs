// Reylo's loader for .sql imports, preloaded by every `nub` in this repo (nub.jsonc).
//
// A nub.jsonc reaches every checkout below it, the worktrees under .frizz/worktrees/ included, and a
// preload that is not installed stops nub from running anything at all there. So a checkout without
// Reylo runs without it, and only an actual .sql import fails.
try {
  await import("reylo/register")
} catch (error) {
  if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error
}

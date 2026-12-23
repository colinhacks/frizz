// Unset: Claude Code's own window. The row names no number, because the size is Claude Code's to pick per
// model and per account, and the person's /autocompact size when they have set one.
export const AUTO_COMPACT_WINDOW_DEFAULT = "default"
export const AUTO_COMPACT_WINDOW_OPTIONS = [
  { value: AUTO_COMPACT_WINDOW_DEFAULT, label: "Claude Code default" },
  { value: "200000", label: "200k" },
  { value: "350000", label: "350k" },
  { value: "500000", label: "500k" },
  { value: "750000", label: "750k" },
  { value: "1000000", label: "1M (maximum)" },
]

export const CONTEXT_WINDOW_HELP = {
  claude: "Compaction window for new Claude threads in this project. The default is Claude Code's own size, or the one you set with /autocompact. Applies on dispatch or after the worker exits, not to a running worker.",
  codex: "Context window for new Codex threads in this project. Each model caps the value at its own maximum. Applies on dispatch or a cold resume, not to a running worker.",
}

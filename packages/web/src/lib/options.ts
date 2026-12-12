import { ACP_MODEL_PREFIX, ANTIGRAVITY_MODEL_PREFIX, CODEX_MODELS_FALLBACK, OPENCODE_MODEL_PREFIX, PermissionMode, type Backend, type ClaudeModel, type CodexModel } from "@frizz/shared"
export { CODEX_MODELS_FALLBACK } from "@frizz/shared"
import type { SelectOption, SelectGroup } from "../components/ui/Select.tsx"

// Shared option sets for the permission / model / effort selects, used by both the New-thread
// composer row and the settings dialog so the two never drift.

const PERMISSION_MODES = PermissionMode.options

// Short trigger labels; the full one-liner rides along as the option's hover title.
const PERMISSION_SHORT: Record<(typeof PERMISSION_MODES)[number], string> = {
  auto: "Auto",
  default: "Default",
  acceptEdits: "Accept edits",
  plan: "Plan",
  bypassPermissions: "Bypass",
}

export const PERMISSION_MODE_LABELS: Record<(typeof PERMISSION_MODES)[number], string> = {
  auto: "auto — a classifier reviews each action and refuses the risky ones",
  default: "default — prompt for every permission",
  acceptEdits: "accept edits — file edits auto-approved",
  plan: "plan — read-only planning, approval before changes",
  bypassPermissions: "bypass — nothing is checked (dangerous)",
}

// "plan" is excluded: headless workers have no coherent plan-mode semantics (they plan by writing
// the plan into their thread + needs-human), and dispatch.ts coerces plan → auto at spawn anyway —
// offering a mode that gets silently rewritten would be dishonest UI. The label/color maps keep
// their plan entries (the type covers the full enum; an adopted foreign session could still read it).
export const PERMISSION_OPTIONS: SelectOption[] = PERMISSION_MODES.filter((m) => m !== "plan").map((m) => ({
  value: m,
  label: PERMISSION_SHORT[m],
  title: PERMISSION_MODE_LABELS[m],
}))

// The permission modes Settings offers as the launch mode for NEW Claude workers. Deliberately just
// two: `auto`, the shipped default since 2026-11-06, and `bypassPermissions` (claude's
// --dangerously-skip-permissions, the default from 0.7.2 until then).
// The restrictive modes are absent for the same reason dispatch's floor rejects them — an unattended
// headless worker cannot answer a prompt, so `default`/`acceptEdits`/`plan` stall the thread on a modal
// nobody is watching. Bypass is strictly MORE permissive than auto, so it is the one deviation that
// cannot softlock. Mirrors server-side workerDispatchPermission; keep the two in step.
// Built from the SAME label/title maps as PERMISSION_OPTIONS above rather than a second hand-written
// copy — one source of truth for what each mode is called, so the settings row and any other permission
// surface can never drift apart on wording.
export const CLAUDE_DISPATCH_PERMISSION_OPTIONS: SelectOption[] = (["auto", "bypassPermissions"] as const).map((m) => ({
  value: m,
  label: PERMISSION_SHORT[m],
  title: PERMISSION_MODE_LABELS[m],
}))

/** What the mode new Claude threads start in means, in the new-thread box's words: the desktop selector's
 *  hover title and the phone's read-only line's tap panel (PhoneNewThreadFacts.tsx) read this one copy. */
export const CLAUDE_LAUNCH_PERMISSION_HELP: Record<"auto" | "bypassPermissions", string> = {
  auto: "New Claude threads in this project start in Auto: a classifier reviews each action, and what it won't decide becomes an approval card.",
  bypassPermissions: "New Claude threads in this project start in Bypass: nothing is checked.",
}

/** The phone's read-only line under the project name: the selector's own label, and the word Settings files it under. */
export const CLAUDE_LAUNCH_PERMISSION_LINE: Record<"auto" | "bypassPermissions", string> = {
  auto: `${PERMISSION_SHORT.auto} permissions`,
  bypassPermissions: `${PERMISSION_SHORT.bypassPermissions} permissions`,
}

// An OpenCode thread's four real modes (ARCHITECTURE.md § OpenCode backend). `auto` is not one: OpenCode
// has no classifier to give it meaning.
export const OPENCODE_PERMISSION_OPTIONS: SelectOption[] = [
  { value: "auto", label: "OpenCode settings", title: "Follows your OpenCode configuration (opencode.json), as OpenCode does on its own." },
  { value: "default", label: "Ask", title: "Asks before running a command, editing a file or using the web. Reads don't ask." },
  { value: "acceptEdits", label: "Accept edits", title: "Edits go through. Commands and the web still ask." },
  { value: "plan", label: "Plan", title: "Runs as OpenCode's plan agent, which doesn't edit." },
  { value: "bypassPermissions", label: "Bypass", title: "Nothing asks, except what your OpenCode configuration denies." },
]

// Claude Code-inspired permission accents for the dispatch form's mode readout. Bypass/full access
// intentionally uses the ordinary readout color rather than danger-red: someone who chose it does not
// need warning about it on every thread, while actual errors and destructive actions retain their
// dedicated warning styling.
export const PERMISSION_COLOR: Record<(typeof PERMISSION_MODES)[number], string> = {
  auto: "text-accent",
  default: "text-muted",
  acceptEdits: "text-permission-edit",
  plan: "text-permission-plan",
  bypassPermissions: "text-muted",
}

// ---- Model selector: two backend sections (Codex-support epic, Phase 3) ----
// Model is the FIRST control and DRIVES the backend: a Claude alias ⇒ backend "claude", a GPT/Codex
// id ⇒ backend "codex". "" = the CLI default (claude). The dependent permission/effort controls then
// present the chosen backend's axis (Claude permission-mode vs Codex sandbox; the codex effort set).

// Claude Code models — the `claude --model` aliases, with the bare family as the DEGRADED label. The
// label the operator should read is the EDITION the pinned runtime resolves the alias to ("Opus 5.5",
// "Fable 5.1"), which the server's claudeModels() RPC reads off the runtime itself; claudeModelOptions
// below overlays it (maintainer 2026-09-24: "if we have the full resolved version of the model … put
// that in the model and effort selector … We already do this for GPT"). The VALUE stays the alias:
// dispatching on `opus` is what tracks a new Opus when the pin moves.
export const CLAUDE_MODELS: SelectOption[] = [
  { value: "fable", label: "Fable" },
  { value: "opus", label: "Opus" },
  { value: "sonnet", label: "Sonnet" },
  { value: "haiku", label: "Haiku" },
]

// The Claude rows with the runtime-resolved edition labels overlaid; an alias the list does not name
// (loading, an older server, a probe that failed) keeps its family word.
export function claudeModelOptions(claudeModels: readonly ClaudeModel[] = []): SelectOption[] {
  return CLAUDE_MODELS.map((option) => {
    const resolved = claudeModels.find((model) => model.alias === option.value)
    return resolved ? { ...option, label: resolved.label, title: `${resolved.label} — ${resolved.resolvedModel ?? option.value}` } : option
  })
}

// Codex models + their PER-MODEL effort sets come from the server's codexModels() RPC. Loading and
// incompatible-cache states use the shared degraded catalogue from @frizz/shared; keeping that one
// fallback at the protocol boundary prevents the browser and server from disagreeing about whether a
// saved profile is dispatchable.
// The shared fallback's Codex slugs when no live RPC list is on hand. backendForModel unions these
// with whatever live list a caller passes.
const FALLBACK_CODEX_SLUGS = new Set(CODEX_MODELS_FALLBACK.map((m) => m.slug))

// An Antigravity thread's five modes (ARCHITECTURE.md § Antigravity backend), in `agy`'s own terms. New
// threads start in bypass: `agy` runs every command in a sandbox otherwise, which in `auto` cuts the worker
// off from Frizz with nothing to approve. Ask and Accept edits raise a card per command instead, and the
// sandbox lifts for the ones that are allowed.
export const ANTIGRAVITY_PERMISSION_OPTIONS: SelectOption[] = [
  { value: "bypassPermissions", label: "Bypass", title: "Nothing asks, and commands run outside Antigravity's sandbox. What new threads start in." },
  { value: "default", label: "Ask", title: "Asks before each command and file edit." },
  { value: "acceptEdits", label: "Accept edits", title: "Edits go through. Commands still ask." },
  { value: "auto", label: "Auto", title: "Antigravity decides what runs, inside its sandbox. The sandbox cuts the worker off from Frizz's own commands (timers, watches, done)." },
  { value: "plan", label: "Plan", title: "Runs in Antigravity's plan mode, which doesn't edit." },
]

// The backend a model id runs on — the model→backend derivation the whole picker keys off. An `acp:<id>`
// slug ⇒ "acp" (an ACP agent IS the model there); a slug in the codex catalogue ⇒ "codex"; anything
// else (a Claude alias, "", or an unknown) ⇒ "claude" (the default).
// `codexModels` is the live RPC list when available (so a brand-new codex slug resolves correctly the
// instant it appears in the cache); it falls back to the compiled-in slug set while the RPC is loading.
export function backendForModel(model: string | undefined, codexModels?: readonly CodexModel[]): Backend {
  if (!model) return "claude"
  if (model.startsWith(ACP_MODEL_PREFIX)) return "acp"
  if (model.startsWith(OPENCODE_MODEL_PREFIX)) return "opencode"
  if (model.startsWith(ANTIGRAVITY_MODEL_PREFIX)) return "antigravity"
  if (FALLBACK_CODEX_SLUGS.has(model)) return "codex"
  return codexModels?.some((m) => m.slug === model) ? "codex" : "claude"
}

// Build the Codex model SelectOptions from a live RPC list (or the degraded fallback while loading).
function codexModelOptions(codexModels: readonly CodexModel[]): SelectOption[] {
  const src = codexModels.length ? codexModels : CODEX_MODELS_FALLBACK
  return src.map((m) => ({ value: m.slug, label: m.displayName, title: `${m.displayName} — codex` }))
}

// The model dropdown groups (Claude Code + Codex), with the Codex section driven by the RPC list.
// `withDefault` prepends the ungrouped "Default" (claude CLI default) row used by Settings; the composer
// readout always shows a concrete model, so it omits it.
export function modelGroups(codexModels: readonly CodexModel[], opts: { withDefault: boolean }, claudeModels: readonly ClaudeModel[] = []): SelectGroup[] {
  const groups: SelectGroup[] = [
    { label: "Claude Code", options: claudeModelOptions(claudeModels) },
    { label: "Codex", options: codexModelOptions(codexModels) },
  ]
  return opts.withDefault ? [{ label: "", options: [{ value: "", label: "Default" }] }, ...groups] : groups
}

// The CodexModel a slug resolves to (from the live RPC list, falling back to the compiled-in mirror), or
// undefined for a non-codex / unknown model. Callers use it to gate the effort dropdown to that model's
// supported levels + default.
export function codexModelFor(model: string | undefined, codexModels: readonly CodexModel[]): CodexModel | undefined {
  if (!model) return undefined
  return codexModels.find((m) => m.slug === model) ?? CODEX_MODELS_FALLBACK.find((m) => m.slug === model)
}

// ---- Codex sandbox (the codex analog of Claude's permission mode) ----
// Codex has a `-s <sandbox>` axis, NOT Claude's permission modes. The server's codexSandbox() maps a
// PermissionMode → the -s value (plan→read-only, bypassPermissions→danger-full-access, else→
// workspace-write), so the Codex dropdown is a VIEW over the SAME stored permissionMode field: each
// option's value is the permissionMode that codexSandbox translates into that sandbox. This keeps one
// storage field across both backends and needs no server change.
export const CODEX_PERMISSION_OPTIONS: SelectOption[] = [
  { value: "plan", label: "Read-only", title: "read-only — codex cannot modify the workspace (-s read-only)" },
  { value: "default", label: "Workspace-write", title: "workspace-write — edit inside the repo, denied elsewhere (-s workspace-write)" },
  { value: "bypassPermissions", label: "Full access", title: "danger-full-access — unrestricted (-s danger-full-access)" },
]

// Map an arbitrary stored PermissionMode onto the codex-sandbox option value to DISPLAY (mirrors the
// server's codexSandbox switch), so switching a Claude thread's mode (auto/acceptEdits) to a Codex
// model still shows a coherent sandbox selection instead of an empty dropdown.
export function codexPermValue(mode: PermissionMode): PermissionMode {
  if (mode === "plan") return "plan"
  if (mode === "bypassPermissions") return "bypassPermissions"
  return "default"
}

// The inverse-facing helper for Claude: Claude's dropdown omits "plan" (dispatch coerces plan→auto),
// so a mode of "plan" (set while on a Codex model) DISPLAYS as "auto" when back on a Claude model.
export function claudePermValue(mode: PermissionMode): PermissionMode {
  return mode === "plan" ? "auto" : mode
}

// The CLAUDE effort ladder (the Claude-model effort dropdown). Codex efforts are NOT hardcoded — they
// come per-model from the cache (a codex model can go to max/ultra, another stops at xhigh).
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const

// "Ultracode" is the ladder's top rung on an xhigh-capable Claude model — where Claude Code's own
// `/effort [low|…|max|ultracode|auto]` puts it. It is not an --effort value: the server translates it
// into xhigh + the ultracode session setting (server/backend/claude-effort.ts), which is what gives it
// standing dynamic-workflow orchestration on top of xhigh reasoning. Haiku is not xhigh-capable and
// Claude ignores the setting there, so the rung is withheld rather than offered as a no-op.
export const ULTRACODE = "ultracode"
const ULTRACODE_MODELS = new Set(["fable", "opus", "sonnet"])

/** The Claude effort ladder for one model alias — the mirror of the server's claudeEffortsFor. */
export function claudeEfforts(model: string | undefined): string[] {
  return model && ULTRACODE_MODELS.has(model) ? [...EFFORTS, ULTRACODE] : [...EFFORTS]
}

// The full effort ordering, low→high — used to clamp a stored effort into a codex model's supported set,
// and to order the profile grid's columns. "ultracode" sorts last to match how Claude Code's own
// /effort lists it; it RUNS at xhigh but carries orchestration on top, so it is the ladder's ceiling.
const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max", "ultra", "ultracode", "persistent"]

/**
 * THE word a person reads for an effort level, on every surface: the picker's cells and selects, the
 * model chip ("Opus 5.5 › High"), a thread's header and actions sheet, a sub-agent's profile, the
 * pending-profile hint and the dispatch errors. The VALUE stays lowercase everywhere it is stored, sent
 * or parsed; only what is drawn goes through here. "" is a model's own default level, which is what an
 * OpenCode model runs on until a level is picked.
 */
export function effortLabel(effort: string): string {
  if (effort === "") return "Default"
  // Every level, on both ladders and any future one, is its own slug in sentence case: "xhigh" reads
  // "Xhigh", which the picker's petite caps draw XHIGH (maintainer 2026-12-01: "i like XHIGH (no
  // hyphen)"). It read "X-high" in the grid and "x-high" on the phone until then.
  return effort.charAt(0).toUpperCase() + effort.slice(1)
}

// The effort SelectOptions for a specific CLAUDE model — the mirror of codexEffortOptions below, so
// both backends gate the dropdown on the SELECTED model rather than on a single flat ladder. Only the
// ultracode rung actually varies per Claude model today (see claudeEfforts). `withDefault` prepends the
// "Default" row used by Settings; the composer omits it and always shows a concrete level.
export function claudeEffortOptions(model: string | undefined, opts: { withDefault: boolean }): SelectOption[] {
  const optionList = claudeEfforts(model).map((e) => ({ value: e, label: effortLabel(e) }))
  return opts.withDefault ? [{ value: "", label: effortLabel("") }, ...optionList] : optionList
}

// Coerce a stored Claude effort into what the SELECTED Claude model supports — the claude-side twin of
// codexEffortForModel, so switching the model never leaves the select rendering a blank value. Only
// ultracode can be unsupported, and it degrades to xhigh: the level it actually runs at, minus the
// orchestration the smaller model cannot carry. "" (use the default) passes through untouched.
export function claudeEffortForModel(model: string | undefined, effort: string): string {
  if (!effort) return effort
  return effort === ULTRACODE && !claudeEfforts(model).includes(ULTRACODE) ? "xhigh" : effort
}

// The effort SelectOptions for a specific codex model — exactly its cache `efforts` (so a 5.6 model shows
// max/ultra and a 5.5 model stops at xhigh). `withDefault` prepends the "Default" row (settings), which
// resolves to the model's default_reasoning_level server-side; the composer omits it (always concrete).
export function codexEffortOptions(model: CodexModel | undefined, opts: { withDefault: boolean }): SelectOption[] {
  const efforts = model?.efforts ?? []
  const optionList = efforts.map((e) => ({ value: e, label: effortLabel(e) }))
  return opts.withDefault ? [{ value: "", label: effortLabel("") }, ...optionList] : optionList
}

// Coerce a stored effort into what the SELECTED codex model actually supports, so the dropdown always
// shows a valid option (Radix renders blank otherwise) and the dispatch carries a real value. Replaces
// the old blanket max→xhigh clamp, which WRONGLY downgraded a 5.6 model that supports max/ultra. "" is
// "use the model default" (kept as-is for the settings placeholder). A supported value passes through; an
// unsupported one clamps DOWN the ordered ladder to the highest supported level at or below it (so max →
// xhigh only for a model that stops at xhigh), else the model's default effort.
export function codexEffortForModel(model: CodexModel | undefined, effort: string): string {
  if (!model || !effort) return effort
  if (model.efforts.includes(effort)) return effort
  const idx = EFFORT_ORDER.indexOf(effort)
  const atOrBelow = model.efforts.filter((e) => {
    const i = EFFORT_ORDER.indexOf(e)
    return i !== -1 && idx !== -1 && i <= idx
  })
  if (atOrBelow.length) return atOrBelow.reduce((a, b) => (EFFORT_ORDER.indexOf(b) > EFFORT_ORDER.indexOf(a) ? b : a))
  return model.defaultEffort
}

// The permission/effort option sets + display-mapper for a backend — one place the two surfaces share
// so Settings and the composer never drift on what each backend offers.
export function permOptionsFor(backend: Backend): SelectOption[] {
  return backend === "codex" ? CODEX_PERMISSION_OPTIONS : PERMISSION_OPTIONS
}
export function permValueFor(backend: Backend, mode: PermissionMode): PermissionMode {
  return backend === "codex" ? codexPermValue(mode) : claudePermValue(mode)
}

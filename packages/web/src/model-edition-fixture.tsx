import { createRoot } from "react-dom/client"
import { useMemo, useState } from "react"
import { CODEX_MODELS_FALLBACK, type AcpAgent, type AcpAgentModels, type AntigravityModels, type ClaudeModel, type CodexModel, type OpencodeModel, type OpencodeModels } from "@frizz/shared"
import { ProfileGridSelector, type ProfileGridUpgrade } from "./components/ProfileGridSelector.tsx"
import { dispatchProfileGroups } from "./lib/dispatchPreferences.ts"
import { notInstalledAgents } from "./lib/notInstalledAgents.ts"
import "./styles.css"

// The Claude EDITION surfaces, in every state, for screenshots and the optical passes:
//
//   ?view=dispatch  — the new-thread picker: the model column sets each version one step dimmer.
//   ?view=thread    — a running thread's picker: the readout names the edition its worker RUNS, and the
//                     open menu carries the upgrade row. `?state=` picks it: available (the button),
//                     blocked (the button disabled by a running turn), staged (no live worker — the next
//                     turn starts on the new edition by itself), current (no row at all).
//   ?opencode=large — OpenCode with the 80-model list measured on a real machine (two providers that list
//                     many of the same names), fetched LAZILY: nothing until the group asks, then 400ms of
//                     loading, as `useOpencodeModels` behaves. The phone sheet's folded OpenCode row, its
//                     provider headings and its pinned effort footer are judged on it.
//   ?acp=2          — two installed ACP agents beside the rest, each a folded dropdown group on the phone.
//   ?missing=1      — a machine with none of the optional agents: Antigravity and OpenCode grayed in their
//                     own places with install links, and the ACP catalog's other agents under the dispatch
//                     menu's foot row (lib/notInstalledAgents.ts).
//   ?theme=light|dark. Sans always: the app pins `data-font="sans"` and a fixture that leaves it unset
//   renders the mono default nobody sees.

const params = new URLSearchParams(location.search)
document.documentElement.dataset.font = "sans"
const theme = params.get("theme") === "light" ? "light" : "dark"
document.documentElement.dataset.theme = theme
document.documentElement.style.colorScheme = theme
const view = params.get("view") === "dispatch" ? "dispatch" : "thread"
const state = params.get("state") ?? "available"

// The 2.1.281 catalogue, as the claudeModels RPC answers it.
const claudeModels: ClaudeModel[] = [
  { alias: "fable", label: "Fable 5.1", resolvedModel: "claude-fable-5-1", edition: "5.1" },
  { alias: "opus", label: "Opus 5.5", resolvedModel: "claude-opus-5-5", edition: "5.5" },
  { alias: "sonnet", label: "Sonnet 5", resolvedModel: "claude-sonnet-5", edition: "5" },
  { alias: "haiku", label: "Haiku 4.5", resolvedModel: "claude-haiku-4-5-20251001", edition: "4.5" },
]
const codexModels: CodexModel[] = params.get("codex") === "full"
  ? CODEX_MODELS_FALLBACK
  : [
      { slug: "gpt-6-astra", displayName: "GPT-6 Astra", defaultEffort: "medium", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"] },
      { slug: "gpt-6-sol", displayName: "GPT-6 Sol", defaultEffort: "medium", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"] },
    ]

const opencodeMode = params.get("opencode")
const opencodeNative = opencodeMode === "native" || opencodeMode === "large"
const acpCount = Number(params.get("acp") ?? 0)
const missing = params.get("missing") === "1"
const acpAgents: AcpAgent[] = [
  ...(opencodeNative ? [{ id: "opencode", label: "OpenCode", command: "opencode", available: true, native: true }] : []),
  ...(missing && !opencodeNative ? [{ id: "opencode", label: "OpenCode", command: "opencode", available: false, homepage: "https://opencode.ai" }] : []),
  ...[
    { id: "cursor", label: "Cursor", command: "cursor-agent", available: true },
    { id: "gemini", label: "Gemini CLI", command: "gemini", available: true },
  ].slice(0, acpCount),
]

// The server's ACP catalog as a machine with none of it installed answers (server/backend/acp-agents.ts).
const notInstalled = missing
  ? notInstalledAgents([
      { id: "gemini", label: "Gemini CLI", command: "gemini", homepage: "https://geminicli.com" },
      { id: "copilot", label: "GitHub Copilot CLI", command: "copilot", homepage: "https://github.com/github/copilot-cli" },
      { id: "kilo", label: "Kilo", command: "kilo", homepage: "https://kilo.ai/" },
      { id: "qwen", label: "Qwen Code", command: "qwen", homepage: "https://qwenlm.github.io/qwen-code-docs/en/users/overview" },
      { id: "kimi", label: "Kimi CLI", command: "kimi", homepage: "https://moonshotai.github.io/kimi-cli/" },
      { id: "grok", label: "Grok Build", command: "grok", homepage: "https://docs.grok.com/build/overview#install" },
      { id: "pi", label: "pi", command: "pi-acp", homepage: "https://github.com/svkozak/pi-acp" },
    ].map((agent) => ({ ...agent, available: false })))
  : []

// The ids `opencode models` printed on the machine the phone sheet was measured on (2026-12-01): 50 from
// the `opencode` provider and 30 from `opencode-go`, many of them the same model under both.
const OPENCODE_LARGE: Record<string, string[]> = {
  opencode: [
    "beam-free", "big-pickle", "claude-fable-5-1", "claude-fable-5-2", "claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5",
    "deepseek-v4-pro", "deepseek-v4.1-flash", "deepseek-v4.1-flash-free", "flint-40b-free", "gemini-3.5-flash-lite", "gemini-3.8-flash",
    "gemini-4-argon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-neon", "glm-5.3", "glm-5.3-flash", "gpt-5.3-codex",
    "gpt-5.3-codex-spark", "gpt-5.4-mini", "gpt-5.4-nano", "gpt-5.5", "gpt-5.5-pro", "gpt-5.6-terra", "gpt-6-astra", "gpt-6-luna",
    "gpt-6.1-sol", "gpt-6.2-astra", "gpt-6.2-sol", "grok-4.7", "grok-build-0.1", "hy4-flash-free", "iceman-free", "kimi-k2.7-code",
    "kimi-k3", "kimi-k3.1-pro", "mimo-v2.6-flash-free", "minimax-m3", "mistral-large-4", "muse-ember-1.0", "muse-spark-1.3",
    "muse-wonder-1.0", "nemotron-3.5-lightning-free", "nemotron-3.5-super-vl-free", "qwen3.6-plus", "qwen3.8-flash",
    "seaglass-alpha-free", "tidepool-alpha-free",
  ],
  "opencode-go": [
    "beam-free", "claude-haiku-5-5", "deepseek-v4-pro", "deepseek-v4.1-flash", "gemini-4-argon", "glm-5.3", "glm-5.3-flash",
    "gpt-5.6-luna", "gpt-6-luna", "grok-4.7", "hy3", "hy4", "hy4-flash", "hy4-preview", "iceman-contributor-free", "kimi-k2.7-code",
    "kimi-k3", "kimi-k3.1-pro", "longcat-2.5", "mimo-v2.6-flash", "mimo-v2.6-pro", "minimax-m3", "minimax-m3.1-flash",
    "muse-spark-1.2-contributor", "muse-spark-1.3-contributor", "qwen3.7-plus", "qwen3.8-flash", "qwen3.8-max", "qwen4-max", "step-5",
  ],
}
// "gpt-6-luna" → "GPT-6 Luna", "claude-opus-5-5" → "Claude Opus 5.5": OpenCode's own display names.
function opencodeName(id: string): string {
  const claude = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(id)
  if (claude) return `Claude ${claude[1]![0]!.toUpperCase()}${claude[1]!.slice(1)} ${claude[2]}.${claude[3]}`
  const gpt = /^gpt-([\d.]+)-?(.*)$/.exec(id)
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2].split("-").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ")}` : ""}`
  return id.split("-").map((w) => (/^[a-z]/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w)).join(" ")
}
const opencodeLarge: OpencodeModels = {
  available: true,
  defaultModel: "opencode:opencode-go/step-5",
  models: Object.entries(OPENCODE_LARGE).flatMap(([providerID, ids]) => ids.map((id, index): OpencodeModel => ({
    providerID,
    id,
    name: opencodeName(id),
    // Each model's own levels, which line up with nothing else: the menu shows what it is given.
    variants: index % 3 === 0 ? [] : index % 3 === 1 ? ["low", "medium", "high"] : ["minimal", "low", "medium", "high", "xhigh", "max"],
  }))),
}
const opencodeModels: OpencodeModels | undefined = opencodeMode === "native"
  ? {
      available: true,
      defaultModel: "opencode:opencode/big-pickle",
      models: [{ providerID: "opencode", id: "big-pickle", name: "Big Pickle", variants: [] }],
    }
  : undefined
const acpModels: Record<string, AcpAgentModels> = {
  cursor: { agentId: "cursor", current: "gpt-5.5", probedAt: "", models: [{ id: "gpt-5.5", name: "OpenAI/GPT-5.5" }, { id: "sonnet-5", name: "Anthropic/Sonnet 5" }] },
  gemini: { agentId: "gemini", current: "gemini-4-neon", probedAt: "", models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon" }, { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" }] },
}

const antigravityMode = params.get("antigravity")
const antigravityModels: AntigravityModels | undefined = antigravityMode === "ultra"
  ? {
      available: true,
      version: "1.6.1",
      defaultModel: "gemini-4-neon",
      tier: "Google AI Ultra",
      models: [
        // agy 1.6.1 names these four without a version (1.5.16 said "Gemini 4 Neon"). Flash, below, keeps the
        // older spelling, so both are drawn here.
        { id: "gemini-4-neon", name: "Gemini Neon", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
        { id: "gemini-4-carbon", name: "Gemini Carbon", efforts: ["low", "medium", "high"], defaultEffort: "high" },
        { id: "gemini-helium", name: "Gemini Helium", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
        // No defaultEffort: agy reported no current level for it, so "" (its own default) names no step.
        { id: "gemini-4-hydrogen", name: "Gemini Hydrogen", efforts: ["low", "medium", "high", "xhigh"] },
        { id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)", efforts: [] },
        { id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)", efforts: [] },
        { id: "gemini-pro-orchestrator-argon", name: "Orchestrator (Argon)", efforts: [] },
        { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
        { id: "claude-opus-5-5", name: "Claude Opus 5.5", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
        { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
        { id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)", efforts: [] },
      ],
    }
  : antigravityMode === "signed-out"
    ? { available: true, models: [], error: "Antigravity is not signed in. Run `agy` in a terminal and sign in." }
    : undefined

const initialProfile = params.get("selected") === "gemini"
  ? { provider: "antigravity", model: "antigravity:gemini-4-neon", effort: "high" }
  : params.get("selected") === "other"
    ? { provider: "antigravity", model: "antigravity:claude-opus-5-5", effort: "medium" }
    : params.get("selected") === "orchestrator"
      ? { provider: "antigravity", model: "antigravity:gemini-pro-orchestrator-neon", effort: "" }
      : params.get("selected") === "unset-effort"
        ? { provider: "antigravity", model: "antigravity:gemini-4-hydrogen", effort: "" }
      : params.get("selected") === "default-effort"
        ? { provider: "antigravity", model: "antigravity:gemini-4-neon", effort: "" }
      : params.get("selected") === "opencode"
        ? { provider: "opencode", model: "opencode:opencode-go/gpt-6-luna", effort: "high" }
        : { provider: "claude", model: "opus", effort: "high" }

// `?signedOut=codex` (or `claude,codex`) marks those providers signed out, as useDispatchProfile does.
const signedOut = (params.get("signedOut") ?? "").split(",").filter(Boolean)

function Fixture() {
  const [profile, setProfile] = useState(initialProfile)
  // The lazy lists: asked for by the group, answered 400ms later, as the RPC hooks answer.
  const [opencodeAsked, setOpencodeAsked] = useState<"no" | "loading" | "done">("no")
  const [acpAsked, setAcpAsked] = useState<Record<string, "loading" | "done">>({})
  const allGroups = useMemo(() => dispatchProfileGroups(
    codexModels,
    acpAgents,
    claudeModels,
    undefined,
    opencodeMode === "large"
      ? {
          ...(opencodeAsked === "done" ? { models: opencodeLarge } : {}),
          loading: opencodeAsked === "loading",
          saved: profile.provider === "opencode" ? `${profile.model}${profile.effort ? `#${profile.effort}` : ""}` : undefined,
          onRequestOptions: () => {
            if (opencodeAsked !== "no") return
            setOpencodeAsked("loading")
            setTimeout(() => setOpencodeAsked("done"), 400)
          },
        }
      : opencodeModels ? { models: opencodeModels } : undefined,
    signedOut,
    {
      models: Object.fromEntries(Object.entries(acpAsked).filter(([, state]) => state === "done").map(([id]) => [id, acpModels[id]])),
      loading: Object.fromEntries(Object.entries(acpAsked).map(([id, state]) => [id, state === "loading"])),
      request: (id) => {
        if (acpAsked[id]) return
        setAcpAsked((prev) => ({ ...prev, [id]: "loading" }))
        setTimeout(() => setAcpAsked((prev) => ({ ...prev, [id]: "done" })), 400)
      },
    },
    antigravityModels ? { installed: true, answered: true, models: antigravityModels } : missing ? { installed: false, answered: true } : undefined,
  ), [opencodeAsked, acpAsked, profile])
  // A running thread's picker holds only its own backend's rows (useThreadComposerControls).
  const threadGroups = allGroups.filter((group) => group.id === (antigravityModels ? "antigravity" : "claude"))
  const [upgraded, setUpgraded] = useState(false)
  const upgrade: ProfileGridUpgrade | undefined = view === "thread" && state !== "current"
    ? {
        latest: "Opus 5.5",
        staged: state === "staged" || upgraded,
        blockedReason: state === "blocked" ? "Wait for the current turn to finish" : null,
        pending: false,
        onUpgrade: () => setUpgraded(true),
      }
    : undefined
  return (
    <main className="flex min-h-screen items-end justify-center bg-bg p-6 pb-10">
      <section data-fixture-composer="" data-fixture-profile={JSON.stringify(profile)} className="w-[min(560px,100%)] rounded-lg border border-border bg-panel p-3 shadow-xl">
        <p className="mb-8 text-[13px] text-muted">{view === "thread" ? "Reply to this thread…" : "Describe a new task…"}</p>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <ProfileGridSelector
            groups={view === "thread" ? threadGroups : allGroups}
            value={profile}
            onValueChange={setProfile}
            ariaLabel="Thread model and effort"
            menuAriaLabel="Choose Claude Code model and effort"
            compact
            side="top"
            className="min-w-0 max-w-[min(72%,20rem)] px-1.5 py-0.5"
            runningModelLabel={view === "thread" && state !== "current" && !upgraded ? "Opus 5" : undefined}
            upgrade={upgrade}
            agentSettings={view === "dispatch"}
            notInstalled={view === "dispatch" ? notInstalled : undefined}
          />
        </div>
      </section>
    </main>
  )
}

createRoot(document.getElementById("root")!).render(<Fixture />)

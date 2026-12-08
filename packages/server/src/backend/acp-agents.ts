import { realpathSync } from "node:fs"
import { findOnPath } from "../find-on-path.ts"
import { ACP_MODEL_PREFIX, acpAgentIdFromModel, acpModelSlug } from "@frizz/shared"

// Which ACP agents Frizz knows how to launch, and which of them this machine actually has.
//
// ACP agents are PATH-resolved, never provisioned (plans/acp-backend.md, decision 5): the operator
// installs and logs into `opencode`, `gemini`, `copilot` … with the vendor's own installer and CLI, and
// Frizz only needs to know the executable and the argument that puts it into ACP mode. The registry at
// github.com/agentclientprotocol/registry is the source for those launch shapes; the ones here are the
// agents with measurable usage in 2026 (see plans/acp-backend.md) plus the ones that share a binary
// family with them. Anything else rides `settings.acpAgents`, the same shape, and wins on id collision.
// A name on PATH is all this can check, so a name another popular tool holds stays out: Block's goose agent
// takes a `settings.acpAgents` entry, because Homebrew's `goose` is a database migration tool.

export interface AcpAgentSpec {
  /** Stable id, used as the thread's `acp_agent` column and the composer's `acp:<id>` model slug. */
  id: string
  label: string
  /** Executable name (looked up on PATH) or an absolute path. */
  command: string
  args: string[]
  /** The vendor's install page. The model menu offers a missing agent only when it has one. Mostly the ACP
   *  registry entry's `website`, except where that pointed elsewhere on 2026-12-09: Copilot's to Copilot in
   *  general, and Grok's refused anything but a browser. Cursor has none: its CLI page reads "Cursor is now
   *  Grok Build" and installs xAI's CLI, so the menu stops offering it while a `cursor-agent` already
   *  installed keeps working. */
  homepage?: string
  /** Another agent whose installer puts this command on PATH as a second name for its own executable. Where
   *  both resolve to one file, the listing counts it once, as that agent. */
  aliasOf?: string
}

export const ACP_AGENT_CATALOGUE: readonly AcpAgentSpec[] = [
  { id: "opencode", label: "OpenCode", command: "opencode", args: ["acp"], homepage: "https://opencode.ai" },
  // xAI's unified Grok installer (the one Cursor's CLI page now hands out) links `cursor-agent` to the same
  // agent-host as `grok` where nothing else holds the name, so one install would list two agents.
  { id: "cursor", label: "Cursor agent", command: "cursor-agent", args: ["acp"], aliasOf: "grok" },
  { id: "gemini", label: "Gemini CLI", command: "gemini", args: ["--acp"], homepage: "https://geminicli.com" },
  { id: "copilot", label: "GitHub Copilot CLI", command: "copilot", args: ["--acp"], homepage: "https://github.com/github/copilot-cli" },
  { id: "kilo", label: "Kilo", command: "kilo", args: ["acp"], homepage: "https://kilo.ai/" },
  { id: "qwen", label: "Qwen Code", command: "qwen", args: ["--acp"], homepage: "https://qwenlm.github.io/qwen-code-docs/en/users/overview" },
  { id: "kimi", label: "Kimi CLI", command: "kimi", args: ["acp"], homepage: "https://moonshotai.github.io/kimi-cli/" },
  // `grok agent stdio` is ACP over stdio (registry: `npx @xai-official/grok agent stdio`); verified
  // live 2026-09-16 against grok 1.0.13 — it mounted the probe MCP server and called its tool.
  { id: "grok", label: "Grok Build", command: "grok", args: ["agent", "stdio"], homepage: "https://docs.grok.com/build/overview#install" },
  // pi has no native ACP mode; `pi-acp` is its registry wrapper and takes no arguments.
  { id: "pi", label: "pi", command: "pi-acp", args: [], homepage: "https://github.com/svkozak/pi-acp" },
]

/** What the operator writes under `settings.acpAgents`: the spec with `args` optional. */
export type AcpAgentInput = Omit<AcpAgentSpec, "args" | "homepage" | "aliasOf"> & { args?: readonly string[] }

export interface ResolvedAcpAgent extends AcpAgentSpec {
  /** The absolute executable, when it was found. */
  bin?: string
}

// The `acp:<id>` model-slug grammar lives in @frizz/shared so the composer and the dispatcher cannot drift.
export { ACP_MODEL_PREFIX, acpAgentIdFromModel, acpModelSlug }
export { findOnPath }

/** The catalogue merged with the operator's own entries (theirs win on id), in catalogue order. */
export function acpAgentSpecs(custom: readonly AcpAgentInput[] | undefined): AcpAgentSpec[] {
  const byId = new Map<string, AcpAgentSpec>()
  for (const spec of ACP_AGENT_CATALOGUE) byId.set(spec.id, spec)
  for (const spec of custom ?? []) if (spec.id && spec.command) byId.set(spec.id, { ...spec, args: [...(spec.args ?? [])] })
  return [...byId.values()]
}

/** Every known agent, with `bin` set for the ones present on this machine. An `aliasOf` command that is only
 *  the other agent's executable under a second name reads as not installed. Launching it still resolves
 *  (resolveAcpAgent), so a thread already running on it keeps working. */
export function listAcpAgents(custom: readonly AcpAgentInput[] | undefined, env: NodeJS.ProcessEnv = process.env): ResolvedAcpAgent[] {
  const listed: ResolvedAcpAgent[] = acpAgentSpecs(custom).map((spec) => {
    const bin = findOnPath(spec.command, env)
    return bin ? { ...spec, bin } : { ...spec }
  })
  return listed.map((agent) => {
    const other = agent.aliasOf ? listed.find((candidate) => candidate.id === agent.aliasOf) : undefined
    if (!agent.bin || !other?.bin || realPath(agent.bin) !== realPath(other.bin)) return agent
    const { bin: _alias, ...rest } = agent
    return rest
  })
}

function realPath(path: string): string {
  try { return realpathSync(path) } catch { return path }
}

export function resolveAcpAgent(id: string, custom: readonly AcpAgentInput[] | undefined, env: NodeJS.ProcessEnv = process.env): ResolvedAcpAgent | undefined {
  const spec = acpAgentSpecs(custom).find((s) => s.id === id)
  if (!spec) return undefined
  const bin = findOnPath(spec.command, env)
  return bin ? { ...spec, bin } : { ...spec }
}

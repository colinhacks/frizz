import {
  acpAgentIdFromModel,
  acpModelIdFromModel,
  acpModelSlug,
  ANTIGRAVITY_COMMAND,
  ANTIGRAVITY_INSTALL_URL,
  ANTIGRAVITY_MODEL_PREFIX,
  OPENCODE_MODEL_PREFIX,
  opencodeModelSlug,
  type AcpAgent,
  type Backend,
  type ClaudeModel,
  type CodexModel,
  type DispatchPreferences,
  type SetDispatchPreferenceInput,
} from "@frizz/shared"
import type { SelectGroup, SelectOption } from "../components/ui/Select.tsx"
import type { ProfileGridGroup, ProfileGridSelection } from "./profileGrid.ts"
import { opencodeProfileGroup, opencodeSelection, opencodeSlugOf } from "./opencodeProfile.ts"
import { acpProfileGroup, acpSelection, isAcpGroupId } from "./acpProfile.ts"
import { antigravityProfileGroup, antigravitySelection } from "./antigravityProfile.ts"
import { codexProfileGroupFromModels } from "./codexProfile.ts"
import type { AcpAgentModelLists } from "../hooks/useAcpAgentModels.ts"
import {
  CLAUDE_MODELS,
  claudeModelOptions,
  claudeEfforts,
  claudeEffortOptions,
  codexEffortOptions,
  effortLabel,
  modelGroups,
} from "./options.ts"

export interface ResolvedDispatchPreferences {
  backend: Backend
  // The slug dispatch sends: a Claude alias, a Codex slug, or `acp:<agent>[@<model>]`.
  model: string
  // The profile without what a menu dropdown holds: an ACP agent's bare slug (`acp:<agent>`), and OpenCode's
  // bare `opencode:`. The menu itself reads the whole slug (dispatchProfileValue).
  pickerModel: string
  effort: string
  codexModel?: CodexModel
  // ACP only: the agent id and the model chosen inside it (undefined = the agent's own default).
  acpAgentId?: string
  acpModelId?: string
  // OpenCode only: the whole stored slug, variant included. The menu reads it through `opencodeSelection`.
  opencodeModel?: string
  modelAvailable: boolean
  effortAvailable: boolean
  effortOptions: SelectOption[]
}

// What the model menu shows as chosen. OpenCode's variant is its effort there, though dispatch sends none,
// and an ACP agent's group is the agent itself (lib/acpProfile.ts).
export function dispatchProfileValue(resolved: ResolvedDispatchPreferences): ProfileGridSelection {
  if (resolved.backend === "opencode") return opencodeSelection(resolved.opencodeModel)
  if (resolved.backend === "antigravity") return antigravitySelection(resolved.model, resolved.effort)
  if (resolved.backend === "acp") return acpSelection(resolved.model)
  return { provider: resolved.backend, model: resolved.pickerModel, effort: resolved.effort }
}

// The preference write for a pick in the model menu. An ACP or OpenCode row carries no Frizz effort: an
// ACP agent has none, and OpenCode's variant rides in its model slug. An Antigravity row's thinking level
// is its effort, absent for the model's own default and on a model that takes none.
export function dispatchProfileUpdate(selection: ProfileGridSelection): SetDispatchPreferenceInput {
  if (selection.provider === "opencode") return { field: "profile", backend: "opencode", model: opencodeSlugOf(selection) }
  if (isAcpGroupId(selection.provider)) return { field: "profile", backend: "acp", model: selection.model }
  return {
    field: "profile",
    backend: selection.provider as Backend,
    model: selection.model,
    effort: (selection.effort || undefined) as Extract<SetDispatchPreferenceInput, { field: "profile" }>["effort"],
  }
}

export function applyDispatchPreferenceUpdate(
  current: DispatchPreferences,
  update: SetDispatchPreferenceInput,
): DispatchPreferences {
  if (update.field === "backend") return { ...current, backend: update.value }
  if (update.field === "profile") {
    return {
      ...current,
      backend: update.backend,
      [update.backend]: {
        ...current[update.backend],
        model: update.model,
        effort: update.effort,
      },
    }
  }
  return {
    ...current,
    ...(update.field === "model" ? { backend: update.backend } : {}),
    [update.backend]: { ...current[update.backend], [update.field]: update.value },
  }
}

// `claudeModels` is the runtime-resolved Claude catalogue (the claudeModels RPC): the Claude rows take
// their edition labels from it ("Opus 5.5"), exactly as the Codex rows take theirs from the codex cache.
export function dispatchProfileGroups(
  codexModels: readonly CodexModel[],
  acpAgents: readonly AcpAgent[] = [],
  claudeModels: readonly ClaudeModel[] = [],
  // The group a signed-out machine leads with (defaultAgentProfile). The rest keep their order.
  firstGroup?: string,
  // OpenCode's listed models and the saved slug, for its dropdown group (lib/opencodeProfile.ts).
  opencode?: Parameters<typeof opencodeProfileGroup>[0],
  // The groups whose account is known to be signed out here (useDispatchProfile), by id.
  signedOut: readonly string[] = [],
  // Each ACP agent's listed models (hooks/useAcpAgentModels.ts) and the saved slug, for its dropdown group.
  acp?: AcpAgentModelLists & { saved?: string },
  // Antigravity's listed models and the saved profile, for its group (lib/antigravityProfile.ts). `answered`
  // is whether the server has said if `agy` is installed: until it has, or when the read failed, the group is
  // left out rather than offered for install.
  antigravity?: Parameters<typeof antigravityProfileGroup>[0] & { installed: boolean; answered?: boolean },
): ProfileGridGroup[] {
  // Antigravity and OpenCode are always named, installed or not, each in its own place (maintainer
  // 2026-12-08: "at least antigravity and opencode should always show up … they're big"); missing, the group
  // is grayed with its install link (`install`). The ACP long tail gets a row only when it is on the server's
  // PATH: the catalogue lists eight, and a grid of "not installed" rows would bury the two the operator has.
  // Those the menu names under one "Other agents" row at its foot instead (lib/notInstalledAgents.ts). A
  // SAVED agent that has since gone missing surfaces through resolveDispatchPreferences's `modelAvailable`.
  //
  // An agent marked `native` runs on Frizz's own backend for it here, so it has that row instead.
  const opencodeNative = acpAgents.some((agent) => agent.native && agent.available)
  // Missing from PATH, OpenCode keeps its place. Present but below the native minimum, it is an ACP group
  // below (catalogue order puts it first there), so it has no slot here.
  const opencodeMissing = acpAgents.find((agent) => agent.id === "opencode" && !agent.available)
  const antigravityGroup = antigravity?.installed
    ? antigravityProfileGroup(antigravity)
    : antigravity?.answered
      ? missingAgentGroup("antigravity", "Antigravity", { command: ANTIGRAVITY_COMMAND, homepage: ANTIGRAVITY_INSTALL_URL })
      : undefined
  const opencodeGroup = opencodeNative
    ? opencodeProfileGroup(opencode ?? {})
    : opencodeMissing
      ? missingAgentGroup("opencode", opencodeMissing.label, { command: opencodeMissing.command, ...(opencodeMissing.homepage ? { homepage: opencodeMissing.homepage } : {}) })
      : undefined
  // Each agent is a group of its own under its own name, holding a model dropdown (lib/acpProfile.ts).
  const acpGroups = acpAgents.filter((agent) => agent.available && !agent.native).map((agent) => acpProfileGroup({
    agent,
    models: acp?.models[agent.id],
    loading: acp?.loading[agent.id] ?? false,
    saved: acp?.saved,
    ...(acp ? { onRequestOptions: () => acp.request(agent.id) } : {}),
  }))
  const groups: ProfileGridGroup[] = [
    {
      id: "claude",
      label: "Claude Code",
      signedOut: signedOut.includes("claude") || undefined,
      options: claudeModelOptions(claudeModels).map((option) => ({
        model: option.value,
        label: option.label,
        edition: claudeModels.find((model) => model.alias === option.value)?.edition,
        defaultEffort: "high",
        // Per-model, exactly like the codex rows below: the ultracode rung exists only on the
        // xhigh-capable models, so Haiku's row leaves that grid cell empty.
        efforts: claudeEfforts(option.value),
      })),
    },
    codexProfileGroupFromModels({ models: codexModels, signedOut: signedOut.includes("codex") }),
    ...(antigravityGroup ? [antigravityGroup] : []),
    ...(opencodeGroup ? [opencodeGroup] : []),
    ...acpGroups,
  ]
  return firstGroup ? [...groups.filter((group) => group.id === firstGroup), ...groups.filter((group) => group.id !== firstGroup)] : groups
}

// An always-named agent this machine lacks: its name, grayed, and its install link in place of models.
function missingAgentGroup(id: string, label: string, install: NonNullable<ProfileGridGroup["install"]>): ProfileGridGroup {
  return { id, label, experimental: true, options: [], install }
}

export function resolveDispatchPreferences(
  preferences: DispatchPreferences,
  codexModels: readonly CodexModel[],
  acpAgents: readonly AcpAgent[] = [],
  // Whether `agy` is on the server's PATH (hooks/useAntigravityModels.ts), which is what makes a saved
  // Antigravity profile one a thread can start on.
  antigravityInstalled = false,
): ResolvedDispatchPreferences {
  // A profile saved when OpenCode ran over ACP becomes the native one once this machine can run that,
  // keeping the model it named. A thread already running over ACP stays there: this is only what the
  // next dispatch uses.
  const savedAcpAgent = preferences.backend === "acp" ? acpAgentIdFromModel(preferences.acp?.model) : undefined
  if (savedAcpAgent && acpAgents.some((agent) => agent.id === savedAcpAgent && agent.native)) {
    const inner = acpModelIdFromModel(preferences.acp?.model)
    const slash = inner?.indexOf("/") ?? -1
    const model = inner && slash > 0 ? opencodeModelSlug({ providerID: inner.slice(0, slash), id: inner.slice(slash + 1) }) : OPENCODE_MODEL_PREFIX
    return resolveDispatchPreferences({ ...preferences, backend: "opencode", opencode: { ...preferences.opencode, model } }, codexModels, acpAgents, antigravityInstalled)
  }
  const backend = preferences.backend
  // `acp` is optional on the record (older rows predate it), so an ACP backend with no saved profile
  // reads as an empty one and falls through to the first installed agent below.
  const profile = preferences[backend] ?? {}
  const firstAcpAgent = acpAgents.find((agent) => agent.available)
  const model = profile.model ?? (
    backend === "claude" ? "opus"
      : backend === "codex" ? codexModels[0]?.slug ?? ""
        : backend === "opencode" ? OPENCODE_MODEL_PREFIX
          : backend === "antigravity" ? ANTIGRAVITY_MODEL_PREFIX
            : firstAcpAgent ? acpModelSlug(firstAcpAgent.id) : ""
  )
  const codexModel = backend === "codex"
    ? codexModels.find((candidate) => candidate.slug === model)
    : undefined
  const acpAgentId = backend === "acp" ? acpAgentIdFromModel(model) : undefined
  const acpModelId = backend === "acp" ? acpModelIdFromModel(model) : undefined
  const pickerModel = backend === "acp" && acpAgentId ? acpModelSlug(acpAgentId) : backend === "opencode" ? OPENCODE_MODEL_PREFIX : model
  // An ACP profile is available when its AGENT is installed: the model inside it is the agent's to
  // honour or refuse (the bridge notes a refusal in the transcript), never a reason to block dispatch.
  const modelAvailable = backend === "claude"
    ? CLAUDE_MODELS.some((candidate) => candidate.value === model)
    : backend === "codex"
      ? codexModels.some((candidate) => candidate.slug === model)
      : backend === "opencode"
        ? acpAgents.some((candidate) => candidate.native === true && candidate.available)
        : backend === "antigravity"
          // The model inside it is the agent's to honour or refuse, as an ACP agent's is.
          ? antigravityInstalled
          : acpAgents.some((candidate) => candidate.available && candidate.id === acpAgentId)
  const opencodeModel = backend === "opencode" ? model : undefined
  const defaultEffort = backend === "claude" ? "high" : codexModel?.defaultEffort ?? ""
  // An ACP agent has no effort axis in Frizz — it runs on its own CLI's model and effort — so its
  // effort is "" and always "available": there is nothing to be unavailable.
  // Antigravity's effort is its thinking level, whose choices are each model's own and come from the agent
  // (lib/antigravityProfile.ts): "" is the model's default, and no fixed ladder can call a level unavailable.
  const effort = backend === "acp" || backend === "opencode" ? "" : backend === "antigravity" ? profile.effort ?? "" : profile.effort ?? defaultEffort
  const baseEfforts = backend === "claude"
    ? claudeEffortOptions(model, { withDefault: false })
    : backend === "codex"
      ? codexEffortOptions(codexModel, { withDefault: false })
      : []
  const effortAvailable = backend === "acp" || backend === "opencode" || backend === "antigravity" || baseEfforts.some((option) => option.value === effort)
  const effortOptions = effort && !effortAvailable
    ? [{ value: effort, label: `${effortLabel(effort)} (unavailable)`, title: "Saved reasoning level is not available for this model" }, ...baseEfforts]
    : baseEfforts
  return {
    backend,
    model,
    pickerModel,
    effort,
    codexModel,
    ...(acpAgentId ? { acpAgentId } : {}),
    ...(acpModelId ? { acpModelId } : {}),
    ...(opencodeModel ? { opencodeModel } : {}),
    modelAvailable,
    effortAvailable,
    effortOptions,
  }
}

export function dispatchModelGroups(
  codexModels: readonly CodexModel[],
  backend: Backend,
  selectedModel: string,
  claudeModels: readonly ClaudeModel[] = [],
): SelectGroup[] {
  const groups = modelGroups(codexModels, { withDefault: false }, claudeModels)
  if (!selectedModel || groups.some((group) => group.options.some((option) => option.value === selectedModel))) return groups
  const unavailable: SelectGroup = {
    label: backend === "codex" ? "Saved Codex model" : backend === "acp" ? "Saved ACP agent" : backend === "opencode" ? "Saved OpenCode model" : backend === "antigravity" ? "Saved Antigravity model" : "Saved Claude model",
    options: [{ value: selectedModel, label: `${selectedModel} (unavailable)`, title: "This saved model is no longer in the runtime catalog" }],
  }
  return [unavailable, ...groups]
}

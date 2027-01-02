import { useCallback, useMemo } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CODEX_MODELS_FALLBACK, defaultAgentProfile, opencodeAgentProfile, type AcpAgent, type DefaultAgentProfile, type ClaudeModel, type CodexModel, type SetDispatchPreferenceInput } from "@frizz/shared"
import { rpc, rpcFor } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { showToast } from "../store.ts"
import { scopedKey, useProjectScope } from "../lib/projectScope.tsx"
import { settingsQuery } from "./useSettingsAutosave.tsx"
import { useOpencodeModels } from "./useOpencodeModels.ts"
import { useAcpAgentModels, type AcpAgentModelLists } from "./useAcpAgentModels.ts"
import type { opencodeProfileGroup } from "../lib/opencodeProfile.ts"
import { useAntigravityInstalled, useAntigravityModels } from "./useAntigravityModels.ts"
import { notInstalledAgents, type NotInstalledAgent } from "../lib/notInstalledAgents.ts"
import type { antigravityProfileGroup } from "../lib/antigravityProfile.ts"
import {
  applyDispatchPreferenceUpdate,
  resolveDispatchPreferences,
  type ResolvedDispatchPreferences,
} from "../lib/dispatchPreferences.ts"

// THE durable new-thread profile (backend + model + effort), shared by every surface that starts a
// thread from the prompt box: the dispatch composer and the GitHub batch picker. Both read the same
// preference row and write it through the same scoped mutation, so a selection made in either is the
// profile the other dispatches with — there is no second, surface-local copy to drift.
export function useDispatchProfile(): {
  // Undefined until durable intent has landed and, for a saved Codex profile, the Codex catalog too:
  // before then its model reads as unavailable merely because the catalog is cold.
  resolved: ResolvedDispatchPreferences | undefined
  codexList: readonly CodexModel[]
  // The Claude aliases with the edition the pinned runtime resolves each to ("Opus 5.5") — labels
  // only. Empty while the runtime answers or on a server too old to ask, which is why readiness never
  // waits on it: the rows fall back to their family words, and the profile itself is keyed on the alias.
  claudeList: readonly ClaudeModel[]
  // The ACP agents the server knows, `available` for the ones on its PATH. Empty on a server too old
  // to answer, which is why neither readiness nor `loadError` waits on this query.
  acpList: readonly AcpAgent[]
  // Whether the person installed OpenCode (on the server's PATH), which is what the sign-in modal offers it on.
  opencodeInstalled: boolean
  // What "OpenCode" means here: the native backend when this OpenCode can run it, ACP below 2.0.27.
  opencodeProfile: DefaultAgentProfile
  // The model menu's leading group on a machine that can start nothing else (defaultAgentProfile).
  firstGroup: string | undefined
  // The providers the menu marks "Not signed in": a credential the server read as signed out, and no
  // launch prefix that could be supplying one it cannot see.
  signedOut: readonly string[]
  // What the model menu's OpenCode group is built from: the listed models, read only once OpenCode is
  // chosen or its list is opened (hooks/useOpencodeModels.ts), and the saved slug.
  opencode: Parameters<typeof opencodeProfileGroup>[0]
  // The same for each ACP agent's group: its listed models, read only once that agent is chosen or its
  // list is opened (hooks/useAcpAgentModels.ts), and the saved slug.
  acp: AcpAgentModelLists & { saved?: string }
  // The same for Antigravity's group, which the menu always names (grayed with its install link when `agy` is missing): its listed models,
  // read only once Antigravity is chosen or its list is opened (hooks/useAntigravityModels.ts), and the
  // saved profile.
  antigravity: Parameters<typeof antigravityProfileGroup>[0] & { installed: boolean; answered: boolean }
  // The ACP agents Frizz can run that are not on the server's PATH, which the model menu names at its foot.
  notInstalled: readonly NotInstalledAgent[]
  // Asks the server again what the menu lists, for a model menu that has just opened: which agents are on its
  // PATH, the Codex models, and the accounts a thread may start on. These reads stay cached while the prompt box
  // is mounted, which in a tab left open is for days, so a CLI installed since would stay "Not installed" and a
  // new model would never show.
  recheckMenu: () => void
  loadError: boolean
  saveProfile: (update: SetDispatchPreferenceInput) => void
} {
  const queryClient = useQueryClient()
  const preferences = useQuery({ queryKey: ["dispatchPreferencesGet"], queryFn: () => rpc.dispatchPreferencesGet() })
  // The codex model catalogue + per-model effort options, from the authoritative ~/.codex cache (never a
  // hand-maintained list).
  const codexModels = useQuery({ queryKey: ["codexModels"], queryFn: () => rpc.codexModels() })
  // The built-in list while that one loads. A prompt box on another provider is live meanwhile, so its menu
  // can be open when the answer lands, and an empty Codex group filling then moves every row above it.
  const codexList = codexModels.data ?? CODEX_MODELS_FALLBACK
  // These two are answered by a PROJECT (its runtime, its PATH), so on the Console they are asked of the
  // project the prompt box is pointed at (lib/projectScope.tsx).
  const project = useProjectScope()
  const api = rpcFor(project)
  const readAndAnswerHost = useReadAndAnswerHost()
  const claudeModels = useQuery({ queryKey: scopedKey(["claudeModels"], project), queryFn: () => api.claudeModels(), retry: false, enabled: !readAndAnswerHost })
  const claudeList = claudeModels.data ?? []
  const acpAgents = useQuery({ queryKey: scopedKey(["acpAgents"], project), queryFn: () => api.acpAgents() })
  const acpList = acpAgents.data ?? []

  // The same three facts the server read for the default profile, so the menu leads with what it opens on.
  const authStatus = useQuery({ queryKey: ["authStatus"], queryFn: () => rpc.authStatus(), staleTime: 30_000 })
  const settings = useQuery(settingsQuery(project))
  // An OpenCode the person installed. The copy Frizz fetches on the first thread (`provisioned`) puts OpenCode
  // in the menu like any other agent, but does not make it what a machine with no saved profile opens on.
  const opencodeInstalled = acpList.some((agent) => agent.id === "opencode" && agent.available && agent.provisioned !== true)
  const opencodeNative = acpList.some((agent) => agent.id === "opencode" && agent.available && agent.native === true)
  const opencodeProfile = opencodeAgentProfile(opencodeNative)
  const leading = defaultAgentProfile({
    claude: settings.data?.launchPrefix?.claude?.trim() ? "unknown" : authStatus.data?.claude,
    codex: settings.data?.launchPrefix?.codex?.trim() ? "unknown" : authStatus.data?.codex,
    opencodeInstalled,
    opencodeNative,
  })
  // An ACP agent's group is named by its slug (lib/acpProfile.ts), so OpenCode over ACP leads as `acp:opencode`.
  const firstGroup = leading?.backend === "acp" ? leading.model : leading?.backend

  const preference = useMutation({
    mutationFn: (update: SetDispatchPreferenceInput) => rpc.dispatchPreferenceSet(update),
    // TanStack serializes mutations sharing this scope. This prevents a fast pair of selections from
    // reaching SQLite out of order while optimistic query data keeps every mounted composer in sync.
    scope: { id: "dispatch-preferences" },
    onMutate: (update) => {
      const current = queryClient.getQueryData<Awaited<ReturnType<typeof rpc.dispatchPreferencesGet>>>(["dispatchPreferencesGet"])
      if (current) queryClient.setQueryData(["dispatchPreferencesGet"], applyDispatchPreferenceUpdate(current, update))
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: ["dispatchPreferencesGet"] })
      showToast(`Could not save new-thread preference: ${(error as Error).message.slice(0, 80)}`)
    },
  })

  // The ACP catalogue counts once it has SETTLED either way: a saved ACP profile must not read as
  // unavailable merely because the list is cold, and an older server that lacks the RPC must not block
  // the composer forever.
  //
  // A saved Antigravity profile waits the same way on whether `agy` is installed, and a saved Codex one on
  // the Codex models, which can wait on a Codex process. Only that profile does: the answer changes nothing
  // about any other.
  const antigravityInstalled = useAntigravityInstalled(project)
  const controlsReady = !!preferences.data && (acpAgents.isSuccess || acpAgents.isError)
    && (preferences.data.backend !== "codex" || !!codexModels.data)
    && (preferences.data.backend !== "antigravity" || antigravityInstalled.settled)
  const resolved = useMemo(
    () => controlsReady ? resolveDispatchPreferences(preferences.data!, codexList, acpList, antigravityInstalled.installed) : undefined,
    [controlsReady, preferences.data, codexList, acpList, antigravityInstalled.installed],
  )

  const opencodeModels = useOpencodeModels(project, resolved?.backend === "opencode")
  const opencode = useMemo(() => ({
    models: opencodeModels.models,
    loading: opencodeModels.loading,
    saved: resolved?.opencodeModel,
    onRequestOptions: opencodeModels.request,
  }), [opencodeModels.models, opencodeModels.loading, opencodeModels.request, resolved?.opencodeModel])

  const antigravityChosen = resolved?.backend === "antigravity"
  // Eager when `agy` is installed so the Gemini effort rows are ready as soon as the model menu opens,
  // matching `claudeModels` above; never runs on machines without `agy` or on read-and-answer hosts.
  const antigravityModels = useAntigravityModels(project, (antigravityInstalled.installed && !readAndAnswerHost) || antigravityChosen)
  const antigravitySavedModel = antigravityChosen ? resolved.model : undefined
  const antigravitySavedEffort = antigravityChosen ? resolved.effort : undefined
  const antigravity = useMemo(() => ({
    installed: antigravityInstalled.installed,
    answered: antigravityInstalled.answered,
    models: antigravityModels.models,
    loading: antigravityModels.loading,
    ...(antigravitySavedModel !== undefined ? { saved: { model: antigravitySavedModel, effort: antigravitySavedEffort } } : {}),
    onRequestOptions: antigravityModels.request,
  }), [antigravityInstalled.installed, antigravityInstalled.answered, antigravityModels.models, antigravityModels.loading, antigravityModels.request, antigravitySavedModel, antigravitySavedEffort])

  const acpAgentIds = useMemo(() => acpList.filter((agent) => agent.available && !agent.native).map((agent) => agent.id), [acpList])
  const acpModels = useAcpAgentModels(project, acpAgentIds, resolved?.backend === "acp" ? resolved.acpAgentId : undefined)
  const acpSaved = resolved?.backend === "acp" ? resolved.model : undefined
  const acp = useMemo(() => ({ ...acpModels, ...(acpSaved ? { saved: acpSaved } : {}) }), [acpModels, acpSaved])

  const claudeSignedOut = authStatus.data?.claude === "signed-out" && !settings.data?.launchPrefix?.claude?.trim()
  const codexSignedOut = authStatus.data?.codex === "signed-out" && !settings.data?.launchPrefix?.codex?.trim()
  const signedOut = useMemo(
    () => [...(claudeSignedOut ? ["claude"] : []), ...(codexSignedOut ? ["codex"] : [])],
    [claudeSignedOut, codexSignedOut],
  )

  const notInstalled = useMemo(() => notInstalledAgents(acpList), [acpList])
  const recheckMenu = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["codexModels"] })
    void queryClient.invalidateQueries({ queryKey: scopedKey(["acpAgents"], project) })
    void queryClient.invalidateQueries({ queryKey: scopedKey(["antigravityInstalled"], project) })
    void queryClient.invalidateQueries({ queryKey: scopedKey(["threadAccounts"], project) })
  }, [queryClient, project])

  return {
    resolved,
    codexList,
    claudeList,
    acpList,
    opencodeInstalled,
    opencodeProfile,
    firstGroup,
    signedOut,
    opencode,
    acp,
    antigravity,
    notInstalled,
    recheckMenu,
    loadError: preferences.isError || codexModels.isError,
    saveProfile: preference.mutate,
  }
}

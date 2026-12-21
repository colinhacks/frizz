import * as RadixDialog from "@radix-ui/react-dialog"
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react"
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type AccountBackend, type DispatchInput, type PermissionMode, type ProjectCard, type Settings } from "@frizz/shared"
import { rpc, rpcFor } from "../api/rpc.ts"
import { fetchDispatchSkills } from "../lib/skillSources.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { ReadAndAnswerNote } from "./ReadAndAnswerNote.tsx"
import { newThreadIntake, showToast, store } from "../store.ts"
import { Composer } from "./Composer.tsx"
import { GithubTrigger } from "./GithubTrigger.tsx"
import { NewThreadAgentMarks } from "./AgentMarks.tsx"
import { ProfileGridSelector } from "./ProfileGridSelector.tsx"
import { SETTINGS_WRITE_KEY, settingsQuery, useSettingsAutosave } from "../hooks/useSettingsAutosave.tsx"
import { LogoutConfirmModal, SignInModal } from "./SignInModal.tsx"
import { Select } from "./ui/Select.tsx"
import { PromptControlGroup } from "./ui/PromptControlGroup.tsx"
import { dispatchProfileGroups, dispatchProfileUpdate, dispatchProfileValue } from "../lib/dispatchPreferences.ts"
import { CLAUDE_DISPATCH_PERMISSION_OPTIONS, CLAUDE_LAUNCH_PERMISSION_HELP } from "../lib/options.ts"
import { useDispatchProfile } from "../hooks/useDispatchProfile.ts"
import { handleDialogEscape } from "../lib/selectOverlay.ts"
import { draftKey, draftStore, useDraftHasText, useProjectDir } from "../lib/drafts.ts"
import { agentCommand, agentSignInNote, parseAccountAlias } from "../lib/signIn.ts"
import { PROMPT_CONTROL_TYPOGRAPHY_CLASS } from "../lib/promptControlTypography.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { useBoard } from "../hooks.ts"
import { projectDisplayName } from "../lib/projectName.ts"
import { X } from "lucide-react"
import { isConsolePath } from "../lib/base-path.ts"
import { isProjectsPage } from "../lib/router.ts"
import { ProjectScope, scopedKey, useProjectScope } from "../lib/projectScope.tsx"
import { runtimeDownloadNote } from "../lib/signIn.ts"
import { beginDispatch, dispatchAnswered, dispatchedThreadId, dispatchFailed } from "../lib/pendingDispatch.ts"
import { openStartedThread, openStartedThreadOnProject, screenNow } from "../lib/openStartedThread.ts"
import { rememberDispatchedPrompt } from "../lib/dispatchedPrompt.ts"
import { bareSlug } from "../lib/threadKey.ts"
import { PhoneProjectList, PhoneProjectTitle, useConsoleDispatchTarget } from "./ConsoleProjectChip.tsx"
import { pickConsoleDispatchProject } from "../lib/consoleDispatchProject.ts"
import { useProjectsList } from "../lib/projectsQueries.ts"
import { useKeyboardInset } from "../lib/keyboardInset.ts"
import { Z_MODAL } from "../lib/layers.ts"
import { SheetPresence, releaseFocusFrom, useSheetPhase } from "../lib/sheetMotion.tsx"
import { useBackClosesLayer } from "../lib/backDismiss.ts"
import { handKeyboardTo } from "../lib/focusInTap.ts"

// One element for every desktop form, so it never invalidates the footer's memo below.
const NEW_THREAD_MARKS = <NewThreadAgentMarks />

// THE dispatch prompt box — composer + quiet selects row — shared by every surface that can start a
// thread: the queue's inline section and the anywhere-modal. There is no title field — the server
// derives a fallback and Claude names the session itself (ai-title), which the UI prefers for display.
//
// The form's STATE and its dispatch live in useDispatchForm, so the phone's full-screen new-thread page
// (PhoneNewThreadPage, below) runs the identical drafts, profile, sign-in gate, errors and pending
// preview — only the layout around them differs.
function useDispatchForm(onDispatched?: () => void, agentMarks?: ReactNode) {
  // The one durable new-thread profile, shared with the GitHub picker's own selector.
  const { resolved, codexList, claudeList, acpList, opencodeInstalled, opencodeProfile, firstGroup, signedOut, opencode, acp, antigravity, notInstalled, recheckInstalled, loadError: profileLoadError, saveProfile } = useDispatchProfile()
  // A settings write still in flight — a compaction window picked in the model picker a moment ago —
  // must land before a dispatch that would read it.
  const savingSettings = useIsMutating({ mutationKey: [...SETTINGS_WRITE_KEY] }) > 0
  // On the Console and the phone's Projects page the prompt box is pointed at a project by its picker, and
  // the dispatch goes to that project. Its draft is shared under `@console`: the words stay put while the
  // picker moves, and a draft started on either surface is the same draft on the other.
  const project = useProjectScope()
  const projectDir = useProjectDir()
  const onProjects = isProjectsPage()
  const promptKey = draftKey.dispatch(isConsolePath() || onProjects ? "@console" : projectDir)
  // Queue and modal are the same semantic new-thread composer.
  // The box reads and writes the words itself (Composer, `draftKey` without a `value`), so a keystroke
  // renders the box and not the form: this hook reads them where it acts on them, at submit.
  const setPrompt = useCallback((value: string) => draftStore.set(promptKey, value), [promptKey])
  const clearPrompt = useCallback(() => draftStore.clear(promptKey), [promptKey])
  const submittedDraftRef = useRef("")
  const [pendingDispatch, setPendingDispatch] = useState<string | null>(null)

  // Per-provider LOCAL credential presence, polled so the submit gate has a fresh value without a
  // round-trip on every keystroke. The gate blocks ONLY on a positive "signed-out" (fails open on
  // "unknown"/loading/error), so a stale or missing snapshot can never trap a logged-in user.
  const authStatus = useQuery({ queryKey: ["authStatus"], queryFn: () => rpc.authStatus(), staleTime: 30_000 })
  // The project's launch prefixes. A runtime that has one is not gated: the prefix may be what supplies
  // its credentials (a token proxy, `op run`), so "no local sign-in" says nothing — the server's
  // preflight makes the same exception (context.ts).
  const settings = useQuery(settingsQuery(project))
  // THE PERMISSION SELECTOR: the same per-project value as the gear's Permissions, so it is remembered the
  // way the model chip is, and the two can never disagree. It is not a choice for one thread, because the
  // dispatch RPC ignores a client-sent mode on purpose: honoured, it would let a worker reaching the RPC
  // over loopback start itself a bypass thread. It writes the cached copy rather than a draft seeded once,
  // so a pick in the gear a moment ago is in the object this writes back.
  const queryClient = useQueryClient()
  const isMobile = useIsMobile()
  const { state: settingsSaveState, queue: queueSettings } = useSettingsAutosave()
  const changePermission = useCallback((permissionMode: PermissionMode) => {
    const { queryKey } = settingsQuery(project)
    const current = queryClient.getQueryData<Settings>(queryKey)
    if (!current || current.permissionMode === permissionMode) return
    const next = { ...current, permissionMode }
    // Optimistic, like the thread composer's: a picker that snaps back for a round trip reads as a dropped click.
    queryClient.setQueryData(queryKey, next)
    queueSettings(next)
  }, [project, queryClient, queueSettings])
  useEffect(() => {
    if (settingsSaveState !== "error") return
    showToast("Permission change failed")
    void queryClient.invalidateQueries({ queryKey: settingsQuery(project).queryKey })
  }, [settingsSaveState, project, queryClient])
  // A stored mode outside the two reads as Auto, which is exactly what would be dispatched (workerDispatchPermission).
  const permissionMode: "auto" | "bypassPermissions" | null = settings.data ? (settings.data.permissionMode === "bypassPermissions" ? "bypassPermissions" : "auto") : null
  // When submit is gated, the built dispatch is stashed here and the sign-in modal opens for this
  // backend; a successful re-check runs the stashed dispatch unchanged.
  const [signInFor, setSignInFor] = useState<AccountBackend | null>(null)
  const [logoutFor, setLogoutFor] = useState<AccountBackend | null>(null)
  const gatedInputRef = useRef<DispatchInput | null>(null)

  // The `/` menu's source (fetchDispatchSkills above). A new function when the agent changes, which makes
  // the box ask again, and after each dispatch, so a box that stays on screen all day picks up a skill
  // written since its last list. Claude, Codex and OpenCode can answer without a session.
  const [dispatches, setDispatches] = useState(0)
  const skillsBackend = resolved?.backend === "claude" || resolved?.backend === "codex" || resolved?.backend === "opencode" ? resolved.backend : undefined
  const slashSuggest = useMemo(
    () => skillsBackend ? () => fetchDispatchSkills(project, skillsBackend) : undefined,
    // `dispatches` is a dependency on purpose: it is what retires the list a dispatch ago.
    [project, skillsBackend, dispatches],
  )

  // The thread a dispatch starts OPENS, where a click on its row would open it, as soon as the board
  // holds it (lib/openStartedThread). Until then the rail draws it as the Running row it is about to
  // become and a toast spins while the server waits out session startup. A human who picked another
  // thread meanwhile is left where they are, and the toast links the new one instead.
  const dispatch = useMutation({
    mutationFn: (input: DispatchInput) => rpcFor(project).dispatch(input),
    onMutate: (input) => {
      showToast("Starting thread…", { spinner: true, sticky: true })
      // Told to the rail too, which draws the thread as the Running row it is about to become
      // (lib/pendingDispatch). The board's ids are read as they stand at the click, not subscribed to.
      return {
        pendingKey: beginDispatch({ project, backend: input.backend ?? "claude", model: input.model ?? "" }, new Set((store.board?.threads ?? []).map((t) => t.id))),
        screen: screenNow(),
        fromProjects: isProjectsPage(),
        project,
      }
    },
    onSuccess: (res, input, context) => {
      if (context) dispatchAnswered(context.pendingKey, res.slug)
      const slug = bareSlug(res.slug)
      // The thread opens with these words as its first message and the Working row under them, before
      // the session has written them (lib/dispatchedPrompt). Dated now rather than at the click: a first
      // thread can wait minutes on its runtime's download, and the session writes its own copy after this.
      // Started from the Projects page, the thread opens on its own project's board (which keys prompts by
      // bare slug), not on the Console.
      rememberDispatchedPrompt(context?.fromProjects ? slug : dispatchedThreadId(project, res.slug), input.prompt, new Date().toISOString())
      // The board stream now owns the durable thread row. Drop our local bridge as soon as the
      // server acknowledges it, preventing an optimistic card + server card duplicate.
      setPendingDispatch(null)
      onDispatched?.()
      if (context?.fromProjects && context.project) {
        // Still on the Projects page: open the new thread on its project's board. Moved away meanwhile:
        // leave the screen where it is and link the started thread in a toast.
        if (openStartedThreadOnProject(context.project, slug)) store.toast = null
        else showToast("Thread started", { link: { label: "Open thread", slug, project: context.project } })
        return
      }
      // The thread opening is the confirmation, so the spinning toast simply goes.
      if (context && openStartedThread(dispatchedThreadId(project, res.slug), context.screen)) store.toast = null
      else showToast("Thread started", { link: { label: "Open thread", slug: res.slug } })
    },
    onError: (e, input, context) => {
      if (context) dispatchFailed(context.pendingKey)
      // A submit clears before the RPC starts. Restore only into a still-empty field so retry is
      // effortless without overwriting text typed during the failed request.
      if (!draftStore.get(promptKey)) setPrompt(submittedDraftRef.current || input.prompt)
      setPendingDispatch(null)
      // Server-side auth preflight rejection (the client gate can miss on a stale snapshot): open the
      // same sign-in modal with the dispatch stashed, instead of a dead-end failure toast. The server
      // created no thread state, and the draft was restored above.
      const auth = /^AUTH_REQUIRED:(claude|codex)$/.exec((e as Error).message)
      if (auth) {
        gatedInputRef.current = input
        setSignInFor(auth[1] as AccountBackend)
        showToast(`Signed out of ${auth[1] === "claude" ? "Claude" : "Codex"}`, { duration: 3000 })
        return
      }
      showToast(`Dispatch failed: ${(e as Error).message.slice(0, 80)}`)
    },
  })

  // A runtime waiting for its first thread comes down inside the dispatch call (runtime-deferral.ts), which
  // can take minutes: Claude Code or Codex left by the boot, or the OpenCode or Antigravity Frizz fetches
  // where the machine has none. Polled only while such a dispatch is out, and drawn over the same toast.
  const dispatchingBackend = dispatch.variables?.backend ?? "claude"
  const downloadingBackend = dispatch.isPending && (dispatchingBackend === "claude" || dispatchingBackend === "codex" || dispatchingBackend === "opencode" || dispatchingBackend === "antigravity") ? dispatchingBackend : undefined
  const downloads = useQuery({
    queryKey: scopedKey(["runtimeDownloads"], project),
    queryFn: () => rpcFor(project).runtimeDownloads(),
    enabled: downloadingBackend !== undefined,
    refetchInterval: 1000,
    gcTime: 0,
  })
  const downloadNote = downloadingBackend ? runtimeDownloadNote(downloadingBackend, downloads.data?.[downloadingBackend]) : undefined
  useEffect(() => {
    if (downloadNote) showToast(downloadNote, { spinner: true, sticky: true })
  }, [downloadNote])

  // Fire the dispatch and do the one-shot UI bookkeeping (optimistic toast + prompt clear). Called both
  // on a clean submit and after the sign-in gate is cleared, so the prompt is only cleared once the
  // thread is actually being started — a gated submit leaves the draft intact.
  function runDispatch(input: DispatchInput) {
    setDispatches((count) => count + 1)
    submittedDraftRef.current = draftStore.get(promptKey)
    clearPrompt()
    setPendingDispatch(input.prompt)
    dispatch.mutate(input)
  }

  function submit() {
    const prompt = draftStore.get(promptKey)
    if (!prompt.trim() || !resolved || savingSettings || (onProjects && !project)) return
    // `/login` and `/logout` are frizz-owned aliases for the typed provider account actions — they
    // invoke the sign-in / sign-out flow for the SELECTED backend and never become prompt text.
    const alias = parseAccountAlias(prompt)
    if (alias) {
      clearPrompt()
      if (resolved.backend === "acp") {
        showToast("An ACP agent signs in through its own CLI — Frizz holds no account for it")
        return
      }
      if (resolved.backend === "opencode" || resolved.backend === "antigravity") {
        // Either may be the copy Frizz fetched, which is on nobody's PATH, so the server names the command.
        const backend = resolved.backend
        void agentCommand(rpcFor(project), backend).then((command) => showToast(agentSignInNote(backend, command)))
        return
      }
      if (alias === "login") {
        gatedInputRef.current = null // nothing to dispatch after sign-in — this is a pure account action
        setSignInFor(resolved.backend)
      } else {
        setLogoutFor(resolved.backend)
      }
      return
    }
    if (!resolved.modelAvailable) {
      showToast("Saved model is unavailable — choose a model before starting the thread")
      return
    }
    if (!resolved.effortAvailable) {
      showToast("Saved reasoning level is unavailable for this model — choose another level")
      return
    }
    const input: DispatchInput = {
      prompt: prompt.trim(),
      // No permissionMode: the server stamps every created worker from Settings (workerDispatchPermission),
      // which is what the selector below and the gear's Permissions both write.
      model: resolved.model,
      backend: resolved.backend,
      // An ACP profile resolves to effort "" (no effort axis); the RPC's enum takes that as ABSENT.
      // Sending "" failed every ACP dispatch from the composer with "Invalid enum value" (2026-09-16).
      effort: (resolved.effort || undefined) as DispatchInput["effort"],
    }
    // Auth gate: block ONLY on a positive "signed-out" for this dispatch's backend. Loading/unknown/
    // authed all fall through (fail open) so a flaky or slow read never blocks a logged-in user. An ACP
    // agent has no account here at all — its own CLI reports a missing login on the first prompt.
    if (resolved.backend !== "acp" && resolved.backend !== "opencode" && resolved.backend !== "antigravity" && authStatus.data?.[resolved.backend] === "signed-out" && !settings.data?.launchPrefix?.[resolved.backend]?.trim()) {
      gatedInputRef.current = input
      setSignInFor(resolved.backend)
      return
    }
    runDispatch(input)
  }

  // The profile readout lives INSIDE the box, along its bottom edge — petite caps, very quiet.
  // Not a dropdown at rest: a plain value; hover materializes the border, click opens the menu.
  //
  // useMemo (measured in the render-perf profile): the footer used to be rebuilt inline on every
  // render, so each prompt KEYSTROKE re-rendered every picker tree — ~222 component renders per
  // keystroke. A keystroke only changes `prompt`; keeping the footer element's identity stable lets
  // React bail out of the whole control subtree, and the
  // element is rebuilt exactly when durable preference data or the model catalogue changes.
  const footer = useMemo(() => {
    if (!resolved) {
      return (
        <PromptControlGroup>
          <ProfileGridSelector
            groups={[]}
            value={undefined}
            onValueChange={() => {}}
            placeholder={profileLoadError ? "Profile unavailable" : "Profile loading…"}
            ariaLabel="Model and effort loading"
            disabled
          />
        </PromptControlGroup>
      )
    }
    const profileGroups = dispatchProfileGroups(codexList, acpList, claudeList, firstGroup, opencode, signedOut, acp, antigravity)
    const showPermission = permissionMode !== null && resolved.backend === "claude" && !isMobile
    return (
      // `gap-1.5` for the phone's tool row, where the model chip can wrap. On a desktop the strip is the one
      // line below, and the Console's project chip stands inline at the start of the text (LocalDispatchForm).
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {/* The dropdowns and the marks that answer to them hold ONE line, on which the model name truncates,
            so a long one in a 272px sidebar never strands them on a row of their own. A phone's tool row has
            no marks to keep, and its chips still wrap. */}
        <div className={agentMarks ? "flex min-w-0 max-w-full items-center gap-x-1.5" : "contents"}>
          <PromptControlGroup>
            <ProfileGridSelector
              groups={profileGroups}
              agentSettings
              notInstalled={notInstalled}
              onOpen={recheckInstalled}
              // OpenCode's model and level, and an ACP agent's model, are chosen inside the menu, from
              // dropdowns under their names (lib/opencodeProfile.ts, lib/acpProfile.ts).
              value={dispatchProfileValue(resolved)}
              onValueChange={(selection) => saveProfile(dispatchProfileUpdate(selection))}
              ariaLabel="Model and effort"
              // A phone has no selector beside the chip: its sheet names the mode beside the Claude heading.
              claudePermission={permissionMode ?? undefined}
              title={resolved.modelAvailable && resolved.effortAvailable
                ? "Model and reasoning effort"
                : "Saved model or reasoning effort unavailable — choose a supported pair"}
              className="max-w-[min(21rem,72vw)]"
            />
            {/* Claude only, and not on a phone, for the reasons the thread composer's picker gives
                (useThreadComposerControls): Codex's axis is a sandbox, and permissions stay on the desktop.
                Joined to the model, as it is there: two dropdowns with a mark between them read as two
                unrelated controls (maintainer 2026-11-06). It holds its width, so in a narrow sidebar the
                model name is what truncates. */}
            {showPermission && (
              <Select
                variant="readout"
                value={permissionMode}
                onValueChange={(mode) => changePermission(mode as PermissionMode)}
                options={CLAUDE_DISPATCH_PERMISSION_OPTIONS}
                ariaLabel="New thread permission mode"
                title={CLAUDE_LAUNCH_PERMISSION_HELP[permissionMode]}
                className="shrink-0"
              />
            )}
          </PromptControlGroup>
          {agentMarks}
        </div>
      </div>
    )
  }, [resolved, codexList, claudeList, acpList, firstGroup, signedOut, opencode, acp, antigravity, notInstalled, recheckInstalled, profileLoadError, saveProfile, agentMarks, permissionMode, isMobile, changePermission])

  const accountModals = (
    <>
      <SheetPresence>
        {signInFor && (
          <SignInModal
            backend={signInFor}
            onClose={() => setSignInFor(null)}
            onAuthed={() => {
              const input = gatedInputRef.current
              gatedInputRef.current = null
              setSignInFor(null)
              if (input) runDispatch(input)
            }}
            // Only a thread that has not started can change agent, so the thread composer's and the transcript's
            // copies of this modal leave this out. A gated Send goes through on OpenCode with the same words.
            onUseOpenCode={opencodeInstalled ? () => {
              const input = gatedInputRef.current
              gatedInputRef.current = null
              setSignInFor(null)
              const { backend, model } = opencodeProfile
              saveProfile({ field: "profile", backend, model, effort: undefined })
              if (input) runDispatch({ ...input, backend, model, effort: undefined })
            } : undefined}
          />
        )}
      </SheetPresence>
      <SheetPresence>{logoutFor && <LogoutConfirmModal backend={logoutFor} onClose={() => setLogoutFor(null)} />}</SheetPresence>
    </>
  )

  return {
    submit,
    busy: dispatch.isPending || savingSettings,
    footer,
    error: dispatch.isError ? (dispatch.error as Error).message : null,
    pendingDispatch,
    accountModals,
    slashSuggest,
    // The draft's key, which the box keeps its caret under as well (Composer `draftKey`): a box reopened
    // over a kept draft comes back with the selection it was left with, or the caret at the end.
    promptKey,
  }
}

type DispatchFormProps = Parameters<typeof LocalDispatchForm>[0]

// MEMOIZED: the form reads its own state, and the sidebar that mounts it re-renders on every delta to any
// thread. Until 2026-12-18 each of those re-rendered the whole prompt box, several times a second while
// threads ran.
export const DispatchForm = memo(function DispatchForm(props: DispatchFormProps) {
  const readAndAnswerHost = useReadAndAnswerHost()
  if (readAndAnswerHost) return <ReadAndAnswerNote host={readAndAnswerHost} />
  return <LocalDispatchForm {...props} />
})

function LocalDispatchForm({
  autoFocus,
  onDispatched,
  projectPicker,
  pendingCard = true,
}: {
  autoFocus?: boolean
  onDispatched?: () => void
  /** The Console's project chip, inline at the start of the text. The dispatch goes to the enclosing ProjectScope. */
  projectPicker?: ReactNode
  /** Draw the "Starting thread…" card under the box while the dispatch call runs. Off (`false`) where the
   *  surface shows the pending thread itself: a project's sidebar and the Console's draw it as a Running
   *  row (lib/pendingDispatch). `"float"` draws it OUT OF FLOW, hung under the form: for a form that is
   *  centred in its page, where a card in flow would lift everything above it by half its own height. */
  pendingCard?: boolean | "float"
}) {
  const form = useDispatchForm(onDispatched, NEW_THREAD_MARKS)
  return (
    <div className={`w-full flex flex-col gap-3 ${pendingCard === "float" ? "relative" : ""}`}>
      <Composer
        surface="newComposer"
        autoFocus={autoFocus}
        onSubmit={form.submit}
        placeholder="Describe the task…"
        slashSuggest={form.slashSuggest}
        draftKey={form.promptKey}
        minHeight={96}
        maxHeight={277}
        busy={form.busy}
        lead={projectPicker}
        footer={form.footer}
      />
      {form.error && (
        <span className="px-0.5 text-[11px] text-danger truncate">{form.error}</span>
      )}
      {pendingCard && form.pendingDispatch && (
        // `top-full mt-3` is the place the card takes in flow (the column's own 12px gap), so it reads
        // the same; an absolutely placed child of a flex column takes no gap and no height.
        <PendingDispatch prompt={form.pendingDispatch} className={pendingCard === "float" ? "absolute inset-x-0 top-full mt-3" : ""} />
      )}
      {form.accountModals}
    </div>
  )
}

function PendingDispatch({ prompt, className = "" }: { prompt: string; className?: string }) {
  return (
    <div data-pending-dispatch role="status" className={`rounded-lg border border-border bg-panel-2 px-3 py-2.5 ${className}`}>
      <div className="flex items-center gap-2 text-[11px] text-muted">
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
        <span>Starting thread…</span>
      </div>
      <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-[12px] leading-relaxed text-fg">{prompt}</p>
    </div>
  )
}

// THE PHONE'S NEW-THREAD PAGE (approved phone design, 2026-09-30, "New thread"). Full screen, because a
// new-thread screen never appears without the keyboard, and a card at the top of a blurred board left
// the prompt a third of the screen. × closes; "Start" in the header sends, disabled until there is text;
// the prompt fills the page at 17px; the tool row — attach, the model chip, the GitHub picker — rides
// on the keyboard. Start returns to the board when the server has the thread, as the dialog does. It draws
// no quota gauge: the maintainer rejected one between the chips (2026-12-01).
// The mode a Claude thread starts in is in the model sheet, beside the Claude heading (MobileModelSheet GroupMarks).
//
// The header's title is the project the thread will run in (PhoneProjectTitle). On All projects it is also
// the picker: its list drops into the band between the header and the keyboard, and the keyboard stays up.
// Until 2026-11-30 the picker was a chip in the tool row whose menu took focus, so a press dropped the
// keyboard and the page reflowed under a menu of 26px rows.
type ConsoleTarget = { project: ProjectCard | undefined; projects: ProjectCard[] }
/** What the page's dialog runs on Escape before closing the page: set while the project list is open. */
type EscapeFirst = RefObject<(() => void) | null>

function PhoneNewThreadPage(props: { onDispatched: () => void; consoleTarget?: ConsoleTarget; escapeFirst: EscapeFirst }) {
  const readAndAnswerHost = useReadAndAnswerHost()
  if (!readAndAnswerHost) return <LocalPhoneNewThreadPage {...props} />
  return (
    <div data-phone-new-thread className="flex flex-col items-start gap-3 p-[18px]">
      <ReadAndAnswerNote host={readAndAnswerHost} />
      <RadixDialog.Close asChild>
        <button type="button" data-phone-new-thread-close className="rounded-md border border-border px-3 py-1.5 text-[14px] text-fg outline-none">Close</button>
      </RadixDialog.Close>
    </div>
  )
}

function LocalPhoneNewThreadPage({ onDispatched, consoleTarget, escapeFirst }: { onDispatched: () => void; consoleTarget?: ConsoleTarget; escapeFirst: EscapeFirst }) {
  const form = useDispatchForm(onDispatched)
  const board = useBoard()
  // On the Console the board is every project's, so the title names the one the list points at. On a
  // project's page it is that project, its square from the registry the rail reads, and its name the
  // board's until the list answers (lib/projectName.ts): the repo's half, which this read until
  // colinhacks/frizz#125, changed under the reader the moment it did.
  const registry = useProjectsList({ enabled: !consoleTarget })
  const titleProject = consoleTarget ? consoleTarget.project : registry.data?.find((p) => p.slug === board?.projectSlug)
  const projectName = projectDisplayName(titleProject, board) ?? ""
  const [uploading, setUploading] = useState(false)
  // Whether there are words, not the words: Start re-renders the page when it arms, not on every keystroke.
  const canStart = useDraftHasText(form.promptKey) && !form.busy && !uploading && (!consoleTarget || consoleTarget.project !== undefined)
  const [listOpen, setListOpen] = useState(false)
  const closeList = useCallback(() => setListOpen(false), [])
  // Typing goes on into the prompt under the list, so a keystroke puts the list away.
  const promptKey = form.promptKey
  useEffect(() => {
    if (!listOpen) return
    const opened = draftStore.get(promptKey)
    return draftStore.subscribe(() => { if (draftStore.get(promptKey) !== opened) closeList() })
  }, [listOpen, promptKey, closeList])
  // Escape puts it away too, and leaves the page open (NewThreadDialog).
  useEffect(() => {
    if (!listOpen) return
    escapeFirst.current = closeList
    return () => {
      escapeFirst.current = null
    }
  }, [listOpen, escapeFirst, closeList])
  const pickable = consoleTarget !== undefined && consoleTarget.projects.length > 1
  // The list stops where the keyboard starts. The page's bottom is the layout viewport's, as useKeyboardInset needs.
  const pageRef = useRef<HTMLDivElement>(null)
  const keyboardInset = useKeyboardInset(pageRef, listOpen)
  return (
    // While the list is open the prompt keeps focus, to keep the keyboard up, and iOS paints a focused
    // field's caret in its own layer above the page: it blinked through the list over it. A transparent
    // caret hides it, and the caret comes back where it was when the list closes.
    <div ref={pageRef} data-phone-new-thread className={`flex h-full min-h-0 flex-col ${listOpen ? "[&_textarea]:caret-transparent" : ""}`}>
      <header className="flex min-h-[56px] shrink-0 items-center gap-0.5 border-b border-border py-1 pl-1 pr-2">
        <RadixDialog.Close asChild>
          <button
            type="button"
            aria-label="Close"
            data-phone-new-thread-close
            className="flex size-[44px] shrink-0 items-center justify-center rounded-full text-fg/90 active:bg-hover"
          >
            <X size={21} strokeWidth={2.1} />
          </button>
        </RadixDialog.Close>
        <RadixDialog.Title className="sr-only">{projectName ? `New thread in ${projectName}` : "New thread"}</RadixDialog.Title>
        {/* `pr-2`: a name long enough to truncate keeps its chevron 13px of ink clear of Start, not 5px. */}
        <div className="flex min-w-0 flex-1 pl-1 pr-2">
          {projectName ? (
            <PhoneProjectTitle
              project={titleProject}
              name={projectName}
              open={listOpen}
              onToggle={pickable ? () => setListOpen((open) => !open) : undefined}
            />
          ) : null}
        </div>
        <button
          type="button"
          data-phone-start
          // Keep the caret in the prompt: a failed start restores the draft into a field still focused.
          onMouseDown={(e) => e.preventDefault()}
          onClick={form.submit}
          disabled={!canStart}
          className="relative flex h-[36px] shrink-0 items-center rounded-full bg-fg px-4 text-[15px] font-semibold text-bg after:absolute after:inset-x-0 after:-inset-y-[4px] after:content-[''] disabled:opacity-35"
        >
          Start
        </button>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {listOpen && consoleTarget && (
          <PhoneProjectList project={consoleTarget.project} projects={consoleTarget.projects} onPick={pickConsoleDispatchProject} onClose={closeList} bottom={keyboardInset} />
        )}
        {form.error && <div className="shrink-0 px-[18px] pt-2 text-[13px] text-danger">{form.error}</div>}
        {form.pendingDispatch && <PendingDispatch prompt={form.pendingDispatch} className="mx-3 mt-3 shrink-0" />}
        <Composer
          surface="newComposer"
          // Not on mount: the page is still below the screen then. NewThreadDialog focuses the prompt once
          // the page has arrived, taking the keyboard the tap raised (lib/focusInTap.ts holdKeyboard).
          onSubmit={form.submit}
          placeholder="Describe the task…"
          slashSuggest={form.slashSuggest}
          draftKey={form.promptKey}
          minHeight={120}
          maxHeight={100_000}
          busy={form.busy}
          onUploadingChange={setUploading}
          fileIntake={newThreadIntake}
          phone={{
            layout: "page",
            // `[&>:first-child]:flex-initial`: the shared footer strip is `flex-1` for the desktop box, which
            // here would shove "Issue or PR" to the far edge instead of beside the model chip. The footer alone:
            // set on every child, it also undid the GitHub chip's `shrink-0`, so on a 375px
            // screen a Codex model's name squeezed "Issue or PR" onto two lines instead of truncating.
            tools: (
              <div className="flex min-w-0 items-center gap-2 [&>:first-child]:flex-initial">
                {form.footer}
                <GithubTrigger variant="phoneChip" />
              </div>
            ),
          }}
        />
      </div>
      {form.accountModals}
    </div>
  )
}

// The anywhere-modal behind the pill button: same form in a centered dialog. Esc closes (captured
// here BEFORE the composer's own Escape-blurs handler can swallow it).
//
// On the Console (⌘K → "New thread", and the phone's New thread button) the page names no project, so
// the form runs inside the scope of the project the chip names (ConsoleProjectChip.tsx) — without it the
// dispatch was refused and an attachment was uploaded to the LAUNCHING project first. The chip stands inline at
// the start of the text, as the sidebar's does; a phone's page names the project in its header, whose
// title opens the list (PhoneNewThreadPage).
export function NewThreadDialog({ onClose }: { onClose: () => void }) {
  const isMobile = useIsMobile()
  const onConsole = isConsolePath()
  const onProjects = isProjectsPage()
  const pickProject = onConsole || onProjects
  const target = useConsoleDispatchTarget(pickProject, { all: onProjects })
  const contentRef = useRef<HTMLDivElement>(null)
  // A PHONE'S PAGE SLIDES UP OVER THE BOARD AND BACK DOWN (lib/sheetMotion.tsx), as an iOS modal page
  // does; App.tsx holds it in <SheetPresence> while it leaves, whatever closed it: ×, Escape, or Start.
  // The prompt lets go of its focus as the exit starts, so the keyboard goes down WITH the page rather
  // than after it, over the board. The desktop's dialog does not move, and goes at once: it is the step
  // between ⌘K's Enter and typing, and a 180ms fade in measured 210ms more before it could be read (review of
  // colinhacks/frizz#234, painted frames). It still hands the focus back to its opener as it goes.
  const { phase, settled, onTransitionEnd } = useSheetPhase({ animated: isMobile })
  // BACK CLOSES A PHONE'S PAGE, and leaves the board under it (lib/backDismiss): with no entry of its own, a
  // swipe in from the left edge went Back past the board. The desktop's dialog takes none.
  useBackClosesLayer(isMobile, phase === "leaving", onClose)
  // A PHONE'S PROMPT IS FOCUSED ONCE THE PAGE HAS ARRIVED, never on mount. Focused while the page still sat
  // a screen below the viewport, iOS scrolled the view down to it, and the page came to rest with its
  // header and prompt off the top. The tap that opened it raised the keyboard on a stand-in at the top of
  // the screen (openNewThread), and the prompt takes it from there.
  useEffect(() => {
    if (!isMobile || !settled || phase === "leaving") return
    handKeyboardTo(contentRef.current?.querySelector<HTMLTextAreaElement>("textarea"))
    // Not keyed on `phase`: once per opening, and the exit going to "leaving" must not focus it again.
  }, [isMobile, settled])
  useEffect(() => {
    if (phase !== "leaving") return
    releaseFocusFrom(contentRef.current, isMobile ? null : openerRef.current)
  }, [phase])
  // A panel the phone's page draws inside itself (its project list) closes before the page does. Its
  // Escape comes through this dialog's handler and not a listener of its own, because Radix runs the
  // handler only while this dialog is the top layer: with the sign-in modal open over the page, the
  // Escape is the modal's (lib/layers.ts, rule 4).
  const escapeFirst = useRef<(() => void) | null>(null)
  // Frizz opens this dialog by writing store state, not through RadixDialog.Trigger. Capture the real
  // opener during the mount render so close can restore it explicitly.
  const openerRef = useRef<HTMLElement | null>(
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  )
  const form = isMobile ? (
    <PhoneNewThreadPage onDispatched={onClose} consoleTarget={pickProject ? { project: target.project, projects: target.projects } : undefined} escapeFirst={escapeFirst} />
  ) : (
    <>
      {/* No status row here, so the GitHub picker's door takes the title's line. */}
      <div className="mb-1 flex min-h-6 items-center justify-between gap-3">
        <RadixDialog.Title className="text-[14px] font-medium">New thread</RadixDialog.Title>
        <div className="flex shrink-0 items-center gap-3"><GithubTrigger /></div>
      </div>
      {/* No "Starting thread…" card: the dialog is centred, so the card arriving in flow grew it by 74px
          and lifted its title and prompt box 37px for the length of the dispatch call, and then the
          dialog closed (2026-10-13, the call answering at +461ms). Floated, it would hang off the
          panel's edge. The rail behind the scrim draws the thread as the Running row it becomes
          (lib/pendingDispatch), and the toast and the Send spinner say it is starting. */}
      <DispatchForm autoFocus onDispatched={onClose} projectPicker={target.chip} pendingCard={false} />
    </>
  )
  // The opener comes back in onCloseAutoFocus alone, which Radix runs as the dialog unmounts. An unmount
  // effect restored it too until 2026-12-02, without that handler's check: once a phone's page unmounted at
  // the end of its slide, it took the focus (and on iOS the keyboard) from a field tapped as the page left.
  return (
    <RadixDialog.Root open={phase !== "leaving"} onOpenChange={(open) => { if (!open) onClose() }}>
      {/* Drawn through a phone's exit, closed (lib/sheetMotion keepMovedFocus). */}
      <RadixDialog.Portal forceMount>
        {/* Frosted glass: heavy blur + saturation over a light black wash, so the board reads as a
            texture behind the dialog rather than going fully dark. */}
        {/* On a phone the page covers the board, so its scrim is only ever seen while the page moves: a plain
            dim, without the desktop's blur, which would cost a full-screen filter on every frame of the slide. */}
        <RadixDialog.Overlay
          data-sheet-phase={phase}
          className={isMobile
            ? `phone-page-scrim fixed inset-0 ${Z_MODAL} bg-scrim-40`
            : `fixed inset-0 ${Z_MODAL} bg-scrim-30 backdrop-blur-md backdrop-saturate-150`}
        />
        <RadixDialog.Content
          ref={contentRef}
          data-sheet-phase={phase}
          onTransitionEnd={onTransitionEnd}
          aria-modal="true"
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            const first = escapeFirst.current
            if (!first) return handleDialogEscape(event)
            event.preventDefault()
            event.stopPropagation()
            first()
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            // Not over a focus that went somewhere while a phone's page slid away (lib/sheetMotion).
            const active = document.activeElement
            if (active && active !== document.body) return
            const opener = openerRef.current
            if (opener?.isConnected) opener.focus({ preventScroll: true })
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            // The phone's page focuses its prompt once it has arrived (above).
            if (!isMobile) contentRef.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus({ preventScroll: true })
          }}
          // A PAGE ON A PHONE: full screen, under the device's top inset (PhoneNewThreadPage). Above the
          // phone breakpoint nothing changes.
          className={isMobile
            ? `phone-page fixed inset-0 ${Z_MODAL} flex flex-col bg-bg pt-[env(safe-area-inset-top)] outline-none`
            : `fixed left-1/2 top-1/2 ${Z_MODAL} w-[640px] max-w-[86vw] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-panel p-5 shadow-2xl shadow-shadow-ink/50 outline-none phone:top-[calc(env(safe-area-inset-top)+56px)] phone:w-[calc(100vw-24px)] phone:max-w-none phone:translate-y-0`}
        >
          {pickProject ? <ProjectScope project={target.project?.slug}>{form}</ProjectScope> : form}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[11px] uppercase tracking-wide text-muted">{label}</span>
      {children}
    </label>
  )
}

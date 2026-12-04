import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUp, ChevronLeft } from "lucide-react"
import { useState } from "react"
import type { DispatchInput, GitPushCommit, GitPushState, ProjectCard } from "@frizz/shared"
import { rpcFor } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { relativeAge } from "../lib/activityTime.ts"
import { isConsolePath } from "../lib/base-path.ts"
import { useConsoleProjectList } from "../lib/consoleProjects.ts"
import { ProjectScope, scopedKey, useProjectScope, useRpc } from "../lib/projectScope.tsx"
import { showToast } from "../store.ts"
import { useDispatchProfile } from "../hooks/useDispatchProfile.ts"
import { openStartedThread, screenNow } from "../lib/openStartedThread.ts"
import { dispatchedThreadId } from "../lib/pendingDispatch.ts"
import { ProjectSquare } from "./ProjectRail.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "./ui/Popover.tsx"

// THE PUSH BUTTON (server git-push.ts, 2026-12-04). A project whose instructions say "commit locally" leaves
// its threads' work unpushed, and pushing it took a terminal or a model turn. Two doors, one panel:
//
//  - the STATUS ROW CHIP (`main ↑4`), for the project's own checkout: unpushed commits belong to the
//    checkout, not to any thread, and the status row is the project's. It shows only while there is
//    something to push, so the row looks as it always did otherwise;
//  - the FOOT OF A REGISTERED WORKTREE'S Changes group on the thread rail, for branch-per-thread work.
//
// All projects draws the chip twice over (maintainer 2026-12-04: "I usually use the all projects view so I
// don't see this anywhere"): on each project's header in By project, inside that project's scope, and once
// in the status row for every project at once, since By status has no project headers and By project shows
// one only for a project with rows.
//
// Frizz pushes only where a plain `git push` would, as a fast-forward, and never merges. A branch that is
// behind its destination gets no push button: the panel offers a thread to merge and push instead. A
// read-and-answer remote session sees the panel without either button (remote-gate.ts `gitPush: "full"`).

const POLL_MS = 30_000

export function usePushState(root?: string) {
  const project = useProjectScope()
  const api = useRpc()
  return useQuery({
    queryKey: scopedKey(["gitPushState", root ?? ""], project),
    queryFn: () => api.gitPushState(root ? { root } : {}),
    enabled: project !== undefined || !isConsolePath(),
    staleTime: 10_000,
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  })
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

type ChipSize = "row" | "phone" | "compact"

const CHIP_SIZE: Record<ChipSize, string> = {
  row: "h-6 px-2 text-[12px]",
  phone: "mr-1 h-8 px-3 text-[13.5px]",
  // A By project header: its 19px line, so the chip adds no height to the header.
  compact: "h-[19px] px-1.5 text-[11.5px]",
}

const chipClass = (size: ChipSize) =>
  `inline-flex shrink-0 items-center gap-1 rounded-full border border-border-strong leading-none ${CHIP_SIZE[size]} text-fg/85 outline-none transition-colors hover:bg-hover focus-visible:ring-1 focus-visible:ring-border-strong data-[state=open]:bg-hover`

/**
 * The chip for the checkout this surface belongs to: a project's own on its board, or inside a
 * <ProjectScope>; on All projects with no scope, the chip for every project at once.
 */
export function GitPushChip({ size = "row" }: { size?: ChipSize } = {}) {
  const project = useProjectScope()
  if (project === undefined && isConsolePath()) return <AllProjectsPushChip size={size} />
  return <ProjectPushChip size={size} />
}

/** One project's chip: its branch and what it has not pushed. Nothing when nothing is. */
function ProjectPushChip({ size }: { size: ChipSize }) {
  const { data: state } = usePushState()
  const [open, setOpen] = useState(false)
  if (!state?.destination || state.ahead === 0) return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-git-push-chip=""
          title={`${plural(state.ahead, "commit")} not pushed to ${state.destination}`}
          aria-label={`${state.branch}: ${plural(state.ahead, "commit")} not pushed to ${state.destination}`}
          className={chipClass(size)}
        >
          <span className="max-w-[9rem] truncate">{state.branch}</span>
          <AheadBehind state={state} />
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-[22rem] max-w-[calc(100vw-24px)]">
        <PushPanel state={state} onPushed={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}

/**
 * Every open project's push state, read through each one's own RPC under the same cache key its own chip
 * uses, so a header chip and this one share one read. Polled half as often as a single project's: All
 * projects reads every project on the machine.
 */
function useAllPushStates(): { project: ProjectCard; state: GitPushState }[] {
  const { projects } = useConsoleProjectList()
  const results = useQueries({
    queries: projects.map((project) => ({
      queryKey: scopedKey(["gitPushState", ""], project.slug),
      queryFn: () => rpcFor(project.slug).gitPushState({}),
      staleTime: 10_000,
      refetchInterval: POLL_MS * 2,
      refetchOnWindowFocus: true,
    })),
  })
  return projects.flatMap((project, i) => {
    const state = results[i]?.data
    return state?.destination && state.ahead > 0 ? [{ project, state }] : []
  })
}

/** All projects' chip: the one project with something to push, or how many; its panel lists them. */
function AllProjectsPushChip({ size }: { size: ChipSize }) {
  const pending = useAllPushStates()
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState<string | null>(null)
  if (pending.length === 0) return null
  const only = pending.length === 1 ? pending[0] : undefined
  const picked = only ?? pending.find((p) => p.project.slug === chosen)
  const total = pending.reduce((sum, p) => sum + p.state.ahead, 0)
  const label = only ? `${only.project.name}: ${plural(only.state.ahead, "commit")} not pushed` : `${plural(pending.length, "project")} with commits not pushed`
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setChosen(null) }}>
      <PopoverTrigger asChild>
        <button type="button" data-git-push-chip="all" title={label} aria-label={label} className={chipClass(size)}>
          <span className="max-w-[9rem] truncate">{only ? only.project.name : plural(pending.length, "project")}</span>
          {only ? <AheadBehind state={only.state} /> : <span className="font-semibold tabular-nums">↑{total}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-[22rem] max-w-[calc(100vw-24px)]">
        {picked ? (
          <ProjectScope project={picked.project.slug}>
            {!only && (
              <button
                type="button"
                onClick={() => setChosen(null)}
                className="flex w-full items-center gap-1 border-b border-border px-2.5 py-1.5 text-left text-[12px] text-muted outline-none hover:text-fg focus-visible:text-fg"
              >
                <ChevronLeft size={14} aria-hidden="true" className="shrink-0" />
                All projects
              </button>
            )}
            <PushPanel state={picked.state} project={picked.project} onPushed={() => setOpen(false)} />
          </ProjectScope>
        ) : (
          <div data-git-push-projects="" className="flex flex-col py-1 text-[13px]">
            <div className="px-3.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Not pushed</div>
            {pending.map(({ project, state }) => (
              <button
                key={project.slug}
                type="button"
                onClick={() => setChosen(project.slug)}
                className="flex min-w-0 items-center gap-2 px-3.5 py-1.5 text-left outline-none hover:bg-hover focus-visible:bg-hover"
              >
                <ProjectSquare project={project} size={16} />
                <span className="min-w-0 flex-1 truncate font-medium text-fg/90">{project.name}</span>
                <span className="shrink-0 text-[12px] text-muted">{state.branch}</span>
                <span className="shrink-0 text-[12px] text-fg/85"><AheadBehind state={state} /></span>
              </button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

function AheadBehind({ state }: { state: GitPushState }) {
  return (
    <span className="inline-flex items-center gap-1 font-semibold tabular-nums">
      {state.ahead > 0 && <span>↑{state.ahead}</span>}
      {state.behind > 0 && <span className="text-attention">↓{state.behind}</span>}
    </span>
  )
}

/** A registered worktree's push state, at the head of its Changes group on the rail. */
export function WorktreePushFoot({ root, inset }: { root: string; inset: number }) {
  const { data: state } = usePushState(root)
  const [open, setOpen] = useState(false)
  if (!state?.branch) return null
  if (!state.destination) {
    return (
      <div data-git-push-foot="" title={state.reason} className="truncate pr-2 text-[12px] leading-5 text-muted-50" style={{ paddingLeft: inset }}>
        {state.branch} · not set to push anywhere
      </div>
    )
  }
  if (state.ahead === 0) return null
  return (
    <div data-git-push-foot="" className="flex min-w-0 items-center gap-2 py-0.5 pr-2 text-[12px] leading-5" style={{ paddingLeft: inset }}>
      <span className="min-w-0 flex-1 truncate text-muted" title={`${plural(state.ahead, "commit")} not on ${state.destination}`}>
        <span className="text-fg/85">{state.branch}</span> <AheadBehind state={state} /> → {state.destination}
      </span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="shrink-0 rounded-md border border-border-strong px-2 leading-5 text-fg/90 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-border-strong data-[state=open]:bg-hover"
          >
            {state.publish ? "Publish…" : "Push…"}
          </button>
        </PopoverTrigger>
        <PopoverContent side="bottom" align="end" className="w-[22rem] max-w-[calc(100vw-24px)]">
          <PushPanel state={state} onPushed={() => setOpen(false)} />
        </PopoverContent>
      </Popover>
    </div>
  )
}

/** What a push would send, and the button that sends it. Shared by both doors. */
export function PushPanel({ state, project: card, onPushed }: { state: GitPushState; project?: ProjectCard; onPushed: () => void }) {
  const api = useRpc()
  const queryClient = useQueryClient()
  const readOnlyHost = useReadAndAnswerHost()
  const destination = state.destination ?? ""
  // The failure of whichever action ran last, push or merge: a refused push can turn the panel into a merge
  // offer, and a merge that then fails must not be hidden behind the push's older error.
  const [error, setError] = useState<string | null>(null)
  const push = useMutation({
    mutationFn: () => api.gitPush({ root: state.root, head: state.head ?? "", destination }),
    onMutate: () => setError(null),
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
    onSuccess: (result) => {
      onPushed()
      showToast(`Pushed ${plural(result.pushed, "commit")} to ${result.destination}`)
    },
    // Every push-state read, not this project's alone: a scoped key ends in its project, so a prefix that
    // carried it would match nothing, and All projects' chip reads this project too.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["gitPushState"] }),
  })
  const diverged = state.behind > 0
  const action = diverged ? `${state.branch} and ${destination} have both moved` : `${state.publish ? "Publish" : "Push"} ${state.branch}`
  // On All projects the panel names whose branch it is: several projects push a `main`.
  const title = card ? `${card.name}: ${action}` : action
  const [lead, ...detail] = (error ?? "").split("\n\n")

  return (
    <div data-git-push-panel="" className="flex flex-col text-[13px]">
      <div className="border-b border-border px-3.5 pt-3 pb-2.5">
        <div className="flex items-center gap-1.5 font-semibold text-fg">
          <ArrowUp size={14} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 truncate">{title}</span>
        </div>
        <div className="mt-0.5 truncate text-[12px] text-muted">
          {diverged ? `${plural(state.ahead, "commit")} here, ${state.behind} on ${destination}` : (
            <>
              to <span className="font-semibold text-fg/90">{destination}</span>
              {state.publish && " (new branch)"}
              {state.githubRepo && <> · <a href={`https://github.com/${state.githubRepo}`} target="_blank" rel="noopener noreferrer" className="hover:underline">{state.githubRepo}</a></>}
            </>
          )}
        </div>
      </div>

      {/* No reserved gutter (styles.css reserves 7px on every vertical scroller so a bar never reflows text):
          it cut the section hairlines 7px short of the panel's edge, and this list only reflows when a push
          error appears under it. Keyed on the checkout, so moving to another project's list on All projects
          opens it at its top. */}
      <div key={state.root} className="max-h-[min(24rem,55vh)] overflow-y-auto [scrollbar-gutter:auto]!">
        {diverged && (
          <Section>
            <Callout tone="attention">
              The remote would refuse a push until {destination}'s {plural(state.behind, "commit")} {state.behind === 1 ? "is" : "are"} merged in. Frizz doesn't merge or rebase on its own.
            </Callout>
          </Section>
        )}
        {diverged && state.incoming.length > 0 && (
          <Section label={`On ${destination}, not here`}>
            <CommitList commits={state.incoming} total={state.behind} />
          </Section>
        )}
        <Section label={diverged ? `Here, not on ${destination}` : `${plural(state.ahead, "commit")} not on ${state.publish ? state.destination?.split("/")[0] : destination}`}>
          <CommitList commits={state.outgoing} total={state.ahead} />
        </Section>
        {state.uncommitted > 0 && !diverged && (
          <Section>
            <Callout>{plural(state.uncommitted, "uncommitted file")} stay{state.uncommitted === 1 ? "s" : ""} on this computer. Only commits are pushed.</Callout>
          </Section>
        )}
        {error && (
          <Section>
            <Callout tone="danger">
              {lead}
              {detail.length > 0 && (
                <details className="mt-1.5">
                  <summary className="cursor-pointer text-[12px] text-muted">What git said</summary>
                  <pre className="mt-1.5 max-h-40 overflow-auto rounded border border-border bg-bg p-2 font-mono text-[11.5px] leading-snug whitespace-pre-wrap">{detail.join("\n\n")}</pre>
                </details>
              )}
            </Callout>
          </Section>
        )}
      </div>

      <div className="flex items-center gap-2 border-t border-border bg-panel-2 px-3.5 py-2.5">
        <span className="min-w-0 flex-1 text-[12px] text-muted">
          {readOnlyHost ? `Pushing can only be done on ${readOnlyHost}.` : diverged ? null : state.publish ? "Creates the branch there. Never forces." : "Fast-forward only. Never forces."}
        </span>
        {!readOnlyHost && (diverged ? (
          <MergeButton state={state} onStarted={onPushed} onError={setError} />
        ) : (
          <PanelButton busy={push.isPending} onClick={() => push.mutate()}>
            {push.isPending ? "Pushing…" : `${state.publish ? "Publish" : "Push"} ${plural(state.ahead, "commit")}`}
          </PanelButton>
        ))}
      </div>
    </div>
  )
}

/**
 * Starts a thread to merge and push, with the new-thread profile the prompt box would use (backend, model
 * and effort, hooks/useDispatchProfile.ts), in the panel's own project, and opens it the way a dispatch
 * from the prompt box does: by the board's id for it, so All projects opens it in the right project.
 */
function MergeButton({ state, onStarted, onError }: { state: GitPushState; onStarted: () => void; onError: (message: string | null) => void }) {
  const api = useRpc()
  const project = useProjectScope()
  const { resolved } = useDispatchProfile()
  const merge = useMutation({
    mutationFn: (profile: NonNullable<typeof resolved>) => api.dispatch({
      title: `Merge ${state.destination} into ${state.branch} and push`,
      prompt: mergePrompt(state),
      model: profile.model,
      backend: profile.backend,
      effort: (profile.effort || undefined) as DispatchInput["effort"],
    }),
    onMutate: () => {
      onError(null)
      return { screen: screenNow() }
    },
    onSuccess: (result, _profile, context) => {
      onStarted()
      const id = dispatchedThreadId(project, result.slug)
      if (!context || !openStartedThread(id, context.screen)) showToast("Thread started", { link: { label: "Open thread", slug: id } })
    },
    onError: (e) => onError(e instanceof Error ? e.message : String(e)),
  })
  return (
    <PanelButton busy={merge.isPending || !resolved} onClick={() => resolved && merge.mutate(resolved)}>
      Ask a thread to merge and push
    </PanelButton>
  )
}

function mergePrompt(state: GitPushState): string {
  const sensitive = [...new Set(state.incoming.flatMap((c) => c.sensitive ?? []))]
  return [
    `In \`${state.root}\`, the branch \`${state.branch}\` and \`${state.destination}\` have both moved: ${plural(state.ahead, "commit")} here, ${plural(state.behind, "commit")} there.`,
    `Fetch, read what \`${state.destination}\` has that this branch doesn't, merge it into \`${state.branch}\` following this project's instructions, check the result builds, then push to \`${state.destination}\`. Never force-push.`,
    ...(sensitive.length ? [`The incoming commits change files that run as code once checked out: ${sensitive.map((p) => `\`${p}\``).join(", ")}. Read those changes and ask before merging if anything looks wrong.`] : []),
  ].join("\n\n")
}

function Section({ label, children }: { label?: string; children: React.ReactNode }) {
  return (
    <div className="border-b border-border px-3.5 py-2.5 last:border-b-0">
      {label && <div className="mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">{label}</div>}
      {children}
    </div>
  )
}

function Callout({ tone, children }: { tone?: "attention" | "danger"; children: React.ReactNode }) {
  const bg = tone === "attention" ? "bg-attention/12" : tone === "danger" ? "bg-callout-caution/12" : "bg-hover"
  return <div className={`rounded-md px-2.5 py-2 text-[12.5px] leading-snug text-fg/90 ${bg}`}>{children}</div>
}

function CommitList({ commits, total }: { commits: readonly GitPushCommit[]; total: number }) {
  const shown = commits.slice(0, 8)
  return (
    <ul className="flex flex-col">
      {shown.map((c) => (
        <li key={c.sha} className="grid grid-cols-[1fr_auto] gap-x-2 border-t border-dashed border-border py-1.5 first:border-t-0">
          <span className="min-w-0 truncate text-fg/90" title={c.subject}>{c.subject}</span>
          <span className="font-mono text-[11.5px] text-muted">{c.sha.slice(0, 9)}</span>
          <span className="col-span-2 truncate text-[12px] text-muted">
            {c.author} · {relativeAge(new Date(c.at).toISOString()) ?? ""}
            {c.sensitive?.length ? <span className="text-attention"> · changes {c.sensitive.slice(0, 2).join(", ")}{c.sensitive.length > 2 ? ` and ${c.sensitive.length - 2} more` : ""}</span> : null}
          </span>
        </li>
      ))}
      {total > shown.length && <li className="pt-1 text-[12px] text-muted">and {total - shown.length} more</li>}
    </ul>
  )
}

function PanelButton({ busy, onClick, children }: { busy: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      className="button-outline inline-flex h-7 shrink-0 items-center rounded-md bg-fg px-3 text-[12.5px] font-medium text-bg outline-none transition-all hover:opacity-90 active:scale-95 disabled:opacity-45 pointer-coarse:h-10 pointer-coarse:px-4 pointer-coarse:text-[14px]"
    >
      {children}
    </button>
  )
}

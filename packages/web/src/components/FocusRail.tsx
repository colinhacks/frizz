import { ExternalLink, File, FileDiff, FileMinus, FilePlus, FileText, Folder } from "lucide-react"
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useSnapshot } from "valtio"
import { isDirectSubAgent, type EditedFile, type ScratchFiles, type ThreadLinkView, type ThreadView, type WorktreeChangedFile, type WorktreeChanges } from "@frizz/shared"
import { useChildThreads, useHomeDir, useMissingChildThreads, useProjectDir, useTranscript, type TranscriptData } from "../hooks.ts"
import { shellWatched, threadOps } from "../lib/threadOps.ts"
import { childOpDismisser } from "../lib/dismissChildOp.ts"
import { editedFileTree, flattenEditedFileTree } from "../lib/editedFileTree.ts"
import { newestFileChangeKey } from "../lib/editedFilesRefresh.ts"
import { DrawnRefreshGate, onReturnToApp, refreshThreadFiles, refreshThreadFilesOnReturn } from "../lib/threadFilesRefresh.ts"
import { transcriptFedBySocket } from "../api/transcript-live.ts"
import { rpc } from "../api/rpc.ts"
import { openLocalPath } from "../lib/local-file-links.ts"
import { prewarmLocalFile } from "../lib/localFileHighlight.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { splitPath, tildePath } from "../lib/paths.ts"
import { prefs } from "../lib/prefs.ts"
import { PRIMER } from "../lib/primer.ts"
import { AgentRow, BgShellRow, ChildThreadRow, childThreadRowView, CommandWatchRow, GithubWatchRow, MissingChildThreadRow, ON_CAP, ROW_INSET, TimerRow, WaitGrid, WaitRow, type WaitGroup } from "./AwaitingBackgroundCard.tsx"
import { transcriptBackgroundShells } from "../lib/transcriptShells.ts"
import { useAsideRailRows } from "./AsideRail.tsx"

// THE FULLSCREEN PAGE'S OPERATIONAL RAIL — what is going on in this thread, listed beside the transcript
// (maintainer 2026-08-28): its sub-agents and background shells (live, or stale and saying so), the
// pull requests and timers it is watching, and the files its worker has edited.
//
// IT IS THE AWAITING CARD'S TABLE, one surface over. Every row here is the card's own row component —
// AgentRow, BgShellRow, GithubWatchRow, TimerRow, the same WaitRow for a file — in the card's own
// WaitGrid, so a watched PR reads here exactly as it reads on the card: the same checks glyph (a
// spinner while CI runs, green/red when it settles), the same count line, the same link to GitHub.
// The first cut of this rail drew its own rows with its own icons and threw the CI state away, and
// the maintainer met a PR he could not click beside a timer wearing a different clock (2026-08-28).
//
// The one row the card does not have is a FILE: the same shape (mark · name · status · chevron),
// opening the file in the page's viewer. The list arrives on the transcript page, derived by the
// server over the whole projection — the latest window the page renders rarely holds an Edit at all,
// because a worker edits mid-effort and verifies at the end (server/edited-files.ts).
//
// THE FILES ARE A TREE (maintainer 2026-09-03), not a list: a directory row above the files it
// holds, a small indent per level, and a chain of single-child directories folded into one row the
// way GitHub's tree draws `packages/web/src` (lib/editedFileTree.ts). The flat list showed basenames
// alone and twenty-two of them read as twenty-two names from nowhere. The file rows are still the
// card's own WaitRow, indented through its `indent`.
//
// IT REPLACES THE OPS STRIP UNDER THE PROMPT BOX while it is on screen (maintainer 2026-10-02), so it has to carry every row that strip did — or
// hiding the strip hides the row. Two had been the strip's alone: the files and links the worker SAVED
// for the human (`thread.links`, the same list the phone's ⋯ sheet calls "Files and links"), and a
// Codex thread's background execs, which reach the page through its transcript rather than the board's
// shell telemetry — both read off lib/threadOps, the one list the strip and the line of counts read too.
//
// It floats on the page background and is VERTICALLY CENTERED like the sidebar, rather than pinned to
// the top — the maintainer's call on the mockup's top-anchored version. The liveness readouts that
// mockup led with (activity line, profile chips, context meter) were dropped on the same review: the
// thread header already says what the worker is doing, and the composer's own footer carries the
// profile.

// The rail's width lives in lib/fullLayout.ts, where the board's pane reads it without loading the rail.
import { RAIL_WIDTH } from "../lib/fullLayout.ts"
export { RAIL_WIDTH }

// One level of the tree, in px. Tiny by request: at 12px type a level is well under an em, enough to
// read as nesting beside a 12px mark without walking a deep path off the rail's right edge.
const TREE_INDENT = 10

function DirRow({ name, depth }: { name: string; depth: number }) {
  return (
    <div
      data-file-dir={name}
      className="flex items-baseline pr-2 text-[12px] leading-5 text-muted-70"
      style={{ paddingLeft: ROW_INSET + depth * TREE_INDENT }}
    >
      <span className="flex shrink-0"><Folder size={12} className={`${ON_CAP} text-muted-45`} /></span>
      {/* ml-[5px], not the row's ml-1.5: lucide's folder inks 11 of its 12 box px, so 6px of box read
          as 7.33px of ink (ink-gaps, dsf 6) against the card rows' 6.5 — and the file rows below it
          are trimmed to the same 6.33 (see FileRow), so the tree's two glyph→name gaps agree. */}
      <span className="ml-[5px] min-w-0 truncate" title={name}>{name}</span>
    </div>
  )
}

// The trees and the saved rows are memoized like the card's rows (AwaitingBackgroundCard.tsx): the rail draws
// its groups on every board delta to the thread, and a tree's input is the transcript page's own list, or a
// row of the board's, which keeps its identity while it says the same.
const EditedFileTree = memo(function EditedFileTree({ files }: { files: readonly EditedFile[] }) {
  const projectDir = useProjectDir()
  const homeDir = useHomeDir()
  const rows = flattenEditedFileTree(editedFileTree(files, projectDir, homeDir))
  return (
    // One entry of the table, holding its own column of rows; a `gap-y-px` between them keeps the
    // rhythm WaitGrid draws between its own rows.
    <div data-edited-file-tree className="flex flex-col gap-y-px">
      {rows.map((node) =>
        node.kind === "dir"
          ? <DirRow key={`d:${node.path}`} name={node.name} depth={node.depth} />
          : <FileRow key={node.file.path} file={node.file} name={node.name} depth={node.depth} homeDir={homeDir} />,
      )}
    </div>
  )
})

// A registered checkout's changes (worktree-changes.ts on the server): the same tree, rooted at the
// checkout instead of the project, over git's rows instead of the transcript's. A deleted file is a row —
// a Changes list that hid deletions would misstate the diff — but one with nothing to open.
const ChangesTree = memo(function ChangesTree({ changes }: { changes: WorktreeChanges }) {
  const homeDir = useHomeDir()
  const rows = flattenEditedFileTree(editedFileTree(changes.files, changes.root, homeDir))
  const note = changes.error ?? (changes.files.length === 0 ? `No changes${changes.base ? ` from ${changes.base}` : ""} yet` : undefined)
  return (
    <div data-worktree-changes={changes.root} className="flex flex-col gap-y-px">
      {note && <div data-worktree-note className="pr-2 text-[12px] leading-5 text-muted-50" style={{ paddingLeft: ROW_INSET }}>{note}</div>}
      {rows.map((node) =>
        node.kind === "dir"
          ? <DirRow key={`d:${node.path}`} name={node.name} depth={node.depth} />
          : <FileRow key={node.file.path} file={node.file} name={node.name} depth={node.depth} homeDir={homeDir} status={node.file.status} />,
      )}
      {changes.truncated && <div className="pr-2 text-[12px] leading-5 text-muted-50" style={{ paddingLeft: ROW_INSET }}>Only the first {changes.files.length} are listed</div>}
    </div>
  )
})

// The thread's scratch directory (scratch-files.ts on the server), a root every thread has without asking:
// the same tree again, rooted at the folder, over a listing rather than a diff. So each row is a plain page
// with no diffstat, where a Changes row says added, modified or deleted.
const ScratchTree = memo(function ScratchTree({ scratch }: { scratch: ScratchFiles }) {
  const homeDir = useHomeDir()
  const rows = flattenEditedFileTree(editedFileTree(scratch.files, scratch.root, homeDir))
  return (
    <div data-scratch-files={scratch.root} className="flex flex-col gap-y-px">
      {rows.map((node) =>
        node.kind === "dir"
          ? <DirRow key={`d:${node.path}`} name={node.name} depth={node.depth} />
          : <FileRow key={node.file.path} file={node.file} name={node.name} depth={node.depth} homeDir={homeDir} status="listed" />,
      )}
      {scratch.truncated && <div className="pr-2 text-[12px] leading-5 text-muted-50" style={{ paddingLeft: ROW_INSET }}>Only the first {scratch.files.length} are listed</div>}
    </div>
  )
})

// The group's heading names the checkout by its folder, the way a worktree is spoken of; two that share a
// folder name keep the parent too, so the headings (which key the grid) stay distinct.
function changesHeads(changes: readonly WorktreeChanges[]): string[] {
  const tail = (root: string, n: number) => splitPath(root).slice(-n).join("/")
  return changes.map((c) => {
    const short = tail(c.root, 1)
    const clash = changes.some((other) => other !== c && tail(other.root, 1) === short)
    return `Changes in ${clash ? tail(c.root, 2) : short}`
  })
}

const FILE_MARK = { added: FilePlus, deleted: FileMinus, modified: FileDiff, listed: File } as const

function FileRow({ file, name, depth, homeDir, status }: {
  file: Pick<EditedFile, "path" | "added" | "removed">
  name: string
  depth: number
  homeDir: string | undefined
  /** Git's verdict, on a Changes row; an edited-files row has none and draws as modified. A scratch row is
   *  `listed`: in the folder, with nothing to compare it against. */
  status?: WorktreeChangedFile["status"] | "listed"
}) {
  const Mark = FILE_MARK[status ?? "modified"]
  const gone = status === "deleted"
  // EAGER READ ON HOVER (maintainer 2026-09-01): the pointer resting on a row is the earliest honest
  // signal that this file is the next one to open, and it buys the whole server round trip plus the
  // highlight pass before the click. The viewer then mounts against a warm cache and paints on the
  // first frame of its slide instead of a frame or two into it.
  const client = useQueryClient()
  // The status is the file's DIFFSTAT, GitHub-green and GitHub-red — the edit count and the
  // last-edited clock both came off on review (2026-08-31). A zero side stays quiet; a file with no counted lines (an
  // unreconstructed apply_patch) carries no status at all rather than a fabricated 0.
  //
  // "GitHub-green" is now literally GitHub's green (`lib/primer.ts`), which is what the comment
  // already claimed: it read `emerald-500`, which renders `#00bc7d` — a teal 32° off the `#3fb950`
  // the hovercard's own `+316` is drawn in, on a rail that sits beside it.
  return (
    <WaitRow
      testKind="file"
      testId={file.path}
      // -mr-[2px]: this glyph inks only 9 of its 12 box px (1.5px dead each side), so the row's ml-1.5
      // drew 8.33px of ink to the name where the card's rows draw ~6.5 (ink-gaps, dsf 6). The trim
      // lands it at 6.33, the same reading as the directory row above it. FilePlus and FileMinus draw the
      // same page outline, so the same trim holds for a Changes row's added and deleted marks and a scratch row's
      // plain page.
      mark={<Mark size={12} className={`${ON_CAP} -mr-[2px] text-muted-60`} />}
      // The basename is the name and the directory row above it says where; the full path is the
      // tooltip, its home written as `~` the way the tree writes it. A 340px rail truncates from the
      // end, and a repo path truncated from the end lost exactly the part that names the file.
      name={name}
      indent={depth * TREE_INDENT}
      onOpen={gone ? undefined : () => openLocalPath(file.path)}
      dragPath={gone ? undefined : file.path}
      onPrewarm={gone ? undefined : () => prewarmLocalFile(client, file.path)}
      title={gone ? `${tildePath(file.path, homeDir)} (deleted)` : tildePath(file.path, homeDir)}
      status={
        <>
          {(file.added ?? 0) > 0 && <span style={{ color: PRIMER.fgSuccess }}>+{file.added}</span>}
          {(file.added ?? 0) > 0 && (file.removed ?? 0) > 0 && " "}
          {(file.removed ?? 0) > 0 && <span style={{ color: PRIMER.fgDanger }}>−{file.removed}</span>}
        </>
      }
    />
  )
}

// A file or link the worker SAVED for the human (`frizzctl link`). The card's row shape again: the
// label it was saved under is the name, and the full target is the tooltip (a file's home written as
// `~`, as the edited-files tree writes it). A URL's status is its host, the one thing its label may not
// say; a FILE has none (maintainer 2026-10-08) — its
// basename restated the label and took the width the label needed to stop wrapping. Never the whole URL
// or path: the status track is shared by every row in the grid, so one long target there would squeeze
// every name above it (see WaitGrid's `fit-content(50%)`). A file opens in the page's viewer, a link in
// a new tab.
const SavedLinkRow = memo(function SavedLinkRow({ link }: { link: ThreadLinkView }) {
  const client = useQueryClient()
  const homeDir = useHomeDir()
  if (link.kind === "link") {
    return (
      <WaitRow
        testKind="link"
        testId={link.id}
        mark={<ExternalLink size={12} className={`${ON_CAP} text-muted-60`} />}
        name={link.label}
        href={link.target}
        title={link.target}
        status={urlHost(link.target)}
      />
    )
  }
  return (
    <WaitRow
      testKind="link"
      testId={link.id}
      // No ink trim, unlike FileRow's: that one matches the directory rows of its tree, and this one
      // matches the rows around it, whose names all start one 12px mark box in. Measured (ink-gaps,
      // dsf 6): mark→name 8.00px, the shell row's own 8.00; the URL row's 7.67.
      mark={<FileText size={12} className={`${ON_CAP} text-muted-60`} />}
      name={link.label}
      onOpen={() => openLocalPath(link.target)}
      dragPath={link.target}
      onPrewarm={() => prewarmLocalFile(client, link.target)}
      title={tildePath(link.target, homeDir)}
      status={null}
    />
  )
})

// None for a link with no host (`mailto:`, a System Settings pane): the row's title has the whole of it.
function urlHost(target: string): string | undefined {
  try {
    return new URL(target).host || undefined
  } catch {
    return undefined
  }
}

// How long the rail waits after a file-changing edge before it re-reads: a worker's edits come in bursts,
// and one read after the burst is the whole point.
const FILES_REFRESH_DEBOUNCE_MS = 1500

const readThreadFiles = (key: string) => rpc.threadFiles({ slug: key })

// Whether the rail is drawn, not merely mounted: below the split width the full-screen page's side pane is
// `hidden`, and an element under `display: none` has no client rects.
function railDrawn(rail: { current: HTMLElement | null }): boolean {
  return (rail.current?.getClientRects().length ?? 0) > 0
}

// The gate every rail read goes through (lib/threadFilesRefresh.ts DrawnRefreshGate): a rail mounted
// under a hidden pane owes its reads instead of making them, and pays once when it is drawn. A
// ResizeObserver sees the box go from nothing to something, which is what being drawn again is.
function useDrawnRefreshGate(slug: string, rail: { current: HTMLElement | null }): DrawnRefreshGate {
  const client = useQueryClient()
  const gate = useRef<DrawnRefreshGate | null>(null)
  gate.current ??= new DrawnRefreshGate(() => railDrawn(rail))
  useEffect(() => {
    const owner = gate.current!
    owner.reset()
    const el = rail.current
    if (!el || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => owner.settle(() => void refreshThreadFiles(client, slug, readThreadFiles)))
    observer.observe(el)
    return () => observer.disconnect()
  }, [client, slug, rail])
  return gate.current
}

// Reads the file groups alone (`threadFiles`) on the two edges lib/editedFilesRefresh.ts describes: a newer
// file-changing tool call, and the turn ending. Neither fires on mount, nor when the first page lands: that
// read is already fresh. It re-read the whole transcript page for them until 2026-12-04, the full window
// again on every edit, and on a phone, where the rail is mounted but never drawn, for nobody (audit
// finding 11). The messages need no read here: the socket pushes them, and a thread it does not push
// polls its page on its own.
function useEditedFilesRefresh(slug: string, loaded: boolean, changeKey: string | undefined, turnLive: boolean, gate: DrawnRefreshGate) {
  const client = useQueryClient()
  const seen = useRef({ slug, loaded, changeKey, turnLive })
  // The pending read lives in a ref, not in the edge effect's cleanup: that cleanup runs on EVERY dep
  // change, so a turn starting inside the debounce would cancel the read a write had just scheduled.
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [slug])
  useEffect(() => {
    const prev = seen.current
    seen.current = { slug, loaded, changeKey, turnLive }
    if (prev.slug !== slug || !prev.loaded) return
    const wrote = changeKey !== undefined && changeKey !== prev.changeKey
    const rested = prev.turnLive && !turnLive
    if (!wrote && !rested) return
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      gate.run(() => void refreshThreadFiles(client, slug, readThreadFiles))
    }, FILES_REFRESH_DEBOUNCE_MS)
  }, [client, slug, loaded, changeKey, turnLive, gate])
}

// On a return to the app, the file groups alone, while the socket keeps the messages current and the
// transcript's own focus read is skipped (lib/threadFilesRefresh.ts). Mounted with the rail: the groups
// are only read where something lists them, and only while it is drawn. The network coming back is the
// same return: the transcript's reconnect read is skipped on the same terms (hooks.ts), and a checkout
// can change while the phone is offline in the foreground, so the groups are read on it too (Pullfrog
// on #223, 7daf17a).
function useFilesRefreshOnReturn(slug: string, gate: DrawnRefreshGate) {
  const client = useQueryClient()
  useEffect(() => onReturnToApp(() => {
    gate.run(() => void refreshThreadFilesOnReturn(client, slug, { fedBySocket: transcriptFedBySocket, read: readThreadFiles }))
  }), [client, slug, gate])
}

// Toggle one registered checkout's fold without moving any sibling checkout on the same thread.
// When only one checkout is listed (or all checkouts end up in the same state), persist the choice to
// `railChangesCollapsed` so folding a large worktree holds across threads and reloads.
export function toggleChangesFold(
  roots: readonly string[],
  targetRoot: string,
  overrides: Readonly<Record<string, boolean>>,
  defaultCollapsed: boolean,
): { overrides: Record<string, boolean>; nextDefault: boolean | undefined } {
  const current = (root: string) => overrides[root] ?? defaultCollapsed
  const next = !current(targetRoot)
  if (roots.length <= 1) {
    const cleaned = { ...overrides }
    delete cleaned[targetRoot]
    return { overrides: cleaned, nextDefault: next }
  }
  const nextOverrides: Record<string, boolean> = {}
  for (const root of roots) nextOverrides[root] = root === targetRoot ? next : current(root)
  const allMatch = roots.every((root) => nextOverrides[root] === next)
  return { overrides: nextOverrides, nextDefault: allMatch ? next : undefined }
}

type FocusRailProps = {
  thread: ThreadView
  centred?: boolean
  /** Whether the rail is on screen. Under a hidden side pane (below the split width) it is its box alone, and
   *  owes the read of its files until it is drawn; see SidePane. */
  drawn?: boolean
}

// WHILE IT IS NOT DRAWN, IT READS NOTHING AND RENDERS FOR NOTHING (2026-12-18). Below the split width the side
// pane is `hidden`, and a phone's thread page mounts it all the same: the rail drew every row on every board
// delta to a running thread, and its box rendered again for each change to the transcript, with nothing of it
// on screen. Hidden, it is its box alone: no rows, no transcript, and a memo that lets every change to the
// thread pass but its id. The read of its file groups it would have made is owed instead
// (useDrawnRefreshGate), and paid once when it is drawn again, by the render of the side pane that draws it,
// which hands it the thread as it is then.
export const FocusRail = memo(FocusRailBox, (a: FocusRailProps, b: FocusRailProps) =>
  a.thread.id === b.thread.id && a.centred === b.centred && a.drawn === b.drawn && (b.drawn === false || a.thread === b.thread))

/** What the reader chose on the rail of one thread: the asides they opened, and each checkout's fold where it
 *  differs from the saved default (toggleChangesFold). */
export interface RailView {
  readonly slug: string
  readonly asidesOpen: ReadonlySet<string>
  readonly changesOverrides: Readonly<Record<string, boolean>>
}
export type RailViewUpdate = (change: (view: RailView) => Partial<Omit<RailView, "slug">>) => void
const freshRailView = (slug: string): RailView => ({ slug, asidesOpen: new Set(), changesOverrides: {} })

// THE READER'S CHOICES LIVE IN THE BOX, which stays mounted, not in the rows, which do not: a window narrowed
// below the split width and widened again unmounts the rows, and with them every answer the reader had open
// and every checkout they folded. Scoped to the thread: the full-screen page moves from one thread to the
// next without remounting the box, and another thread's rail opens as a fresh one.
function useRailView(slug: string): [RailView, RailViewUpdate] {
  const [held, setHeld] = useState<RailView>(() => freshRailView(slug))
  let view = held
  if (held.slug !== slug) {
    view = freshRailView(slug)
    setHeld(view)
  }
  const update = useCallback<RailViewUpdate>((change) => setHeld((was) => {
    const base = was.slug === slug ? was : freshRailView(slug)
    return { ...base, ...change(base) }
  }), [slug])
  return [view, update]
}

function FocusRailBox({ thread, centred = false, drawn = true }: FocusRailProps) {
  const [view, updateView] = useRailView(thread.id)
  const rail = useRef<HTMLElement | null>(null)
  const filesGate = useDrawnRefreshGate(thread.id, rail)
  // A hidden rail cannot see the edges that call for a read of the groups (a file written, a turn ending), so
  // it owes one for as long as it is hidden: a phone that never draws it reads nothing, and a window widened
  // past the split reads the groups once (FocusRail's comment above).
  const client = useQueryClient()
  useEffect(() => {
    if (!drawn) filesGate.run(() => void refreshThreadFiles(client, thread.id, readThreadFiles))
  }, [drawn, filesGate, client, thread.id])
  return (
    // `thread-rail` exists only on this page, so on the fullscreen door's view transition it has no
    // old counterpart and plays the enter animation in styles.css (slides in from the right).
    //
    // Keyed on the thread, so another thread's rail opens at its top: the full-screen page moves from one
    // thread to the next without remounting this (scrollViews.guard.test.ts).
    <aside key={thread.id} ref={rail} data-focus-rail aria-label="Thread activity" className="flex h-full shrink-0 flex-col overflow-y-auto px-4 [view-transition-name:thread-rail]" style={{ width: RAIL_WIDTH }}>
      {drawn && <FocusRailDrawn thread={thread} centred={centred} filesGate={filesGate} view={view} updateView={updateView} />}
    </aside>
  )
}

/** The drawn rail: its reads of the transcript and the file groups, and its rows. */
function FocusRailDrawn({ thread, centred, filesGate, view, updateView }: { thread: ThreadView; centred: boolean; filesGate: DrawnRefreshGate; view: RailView; updateView: RailViewUpdate }) {
  // Shared with ChatView's own subscription (same key), so this adds no request and no poll.
  const transcript = useTranscript(thread.id, { poll: false })
  const changeKey = useMemo(() => newestFileChangeKey(transcript.data?.messages ?? []), [transcript.data?.messages])
  useEditedFilesRefresh(thread.id, transcript.data !== undefined, changeKey, thread.runtime === "running" || thread.runtime === "spawning", filesGate)
  useFilesRefreshOnReturn(thread.id, filesGate)
  return <FocusRailRows thread={thread} transcript={transcript.data} centred={centred} view={view} updateView={updateView} />
}

const NO_FILES: readonly EditedFile[] = []
const NO_CHANGES: readonly WorktreeChanges[] = []

/** The rail's groups and rows: what is on screen, mounted only while the rail is (FocusRail `drawn`). */
function FocusRailRows({ thread, transcript, centred, view, updateView }: { thread: ThreadView; transcript: TranscriptData | undefined; centred: boolean; view: RailView; updateView: RailViewUpdate }) {
  const now = useNowMs()
  const files = transcript?.editedFiles ?? NO_FILES
  const changes = transcript?.worktreeChanges ?? NO_CHANGES
  const scratch = transcript?.scratch
  const changeHeads = changesHeads(changes)
  const homeDir = useHomeDir()
  // THE ROWS ARE lib/threadOps' — what the line of counts over the prompt box and its panels list, by the
  // same rules, because on /full this rail is that line's replacement (ff185621) and a row it drops is
  // shown nowhere. All but the human's to-dos, which beside this rail the line keeps drawing (ChatView
  // TODO_ONLY): they are the reader's work, not the agent's. The shells include the transcript's: a Codex background exec is transcript-native and
  // the board reports none for it (lib/transcriptShells). A STALE child — quiet past its
  // window — and a STALE shell — a process the OS confirmed gone — stay listed, and their rows say so
  // (AgentRow, BgShellRow). Each agent and shell row carries the strip's stop/clear ×, under its gate,
  // and a shell a watch names says so in its tooltip, as the strip's row does (shellWatched).
  const transcriptShells = useMemo(() => transcriptBackgroundShells(transcript?.messages ?? []), [transcript?.messages])
  // The thread's CHILD THREADS, the same list its rail rows and the counts over its prompt box draw.
  const childThreads = useChildThreads(thread.id)
  const missingChildren = useMissingChildThreads(thread.id)
  const { agents: unresolved, children, shells, prs, issues, runs, commands, timers } = threadOps(thread, transcriptShells, childThreads)
  const isWatched = shellWatched(thread)
  // ONE LEVEL of children: the rail's rows are the awaiting card's table (AgentRow), which draws no tree,
  // where the panel over a prompt box indents a child's own children under it (ChildOpRow `depth`). A
  // RESTED child is one whose own run ended while sub-agents it dispatched are still working (the server
  // emits it only while that fan-out runs, tailer anchorRoots), so it stands for its branch here.
  const agents = unresolved.filter(isDirectSubAgent)
  // The thread's side questions (AsideRail), on a thread that has them.
  const asideRows = useAsideRailRows(thread, now, view.asidesOpen, updateView)
  const { railFilesCollapsed, railChangesCollapsed, railScratchCollapsed } = useSnapshot(prefs)
  const changesOverrides = view.changesOverrides
  const changeRoots = changes.map((c) => c.root)
  const toggleChanges = (root: string) => {
    const result = toggleChangesFold(changeRoots, root, changesOverrides, railChangesCollapsed)
    updateView(() => ({ changesOverrides: result.overrides }))
    if (result.nextDefault !== undefined) prefs.railChangesCollapsed = result.nextDefault
  }
  // The card's order — most-alive first — then the files, which are not a wait at all. The file groups
  // are what FOLD (maintainer 2026-09-03): a worker that touched 22 files fills the rail with them, and
  // the wait rows above are what the reader came for. Each group folds independently (maintainer
  // 2026-12-01), backed by saved view preferences (lib/prefs.ts) so folds hold across reloads.
  const groups: WaitGroup[] = [
    // FIRST: the human's own questions, whose answer is what they are waiting to read (2026-12-04).
    { head: "Asides", rows: asideRows },
    { head: "Sub-agents", rows: agents.map((a) => <AgentRow key={a.id ?? a.label} agent={a} slug={thread.id} now={now} onDismiss={childOpDismisser(thread.id, a)} />) },
    // Beside the sub-agents they resemble, as the counts over a prompt box order them (lib/queueOpsCounts).
    { head: "Child threads", rows: [
      ...children.map((c) => <ChildThreadRow key={c.id} {...childThreadRowView(c)} now={now} />),
      ...Array.from({ length: missingChildren }, (_, i) => <MissingChildThreadRow key={`missing-${i}`} index={i} />),
    ] },
    { head: "Background shells", rows: shells.map((s) => <BgShellRow key={s.id ?? s.label} shell={s} slug={thread.id} now={now} onDismiss={childOpDismisser(thread.id, s, "SHELL")} watched={isWatched(s)} />) },
    { head: "Pull requests", rows: prs.map((w) => <GithubWatchRow key={w.id} watch={w} />) },
    { head: "Issues", rows: issues.map((w) => <GithubWatchRow key={w.id} watch={w} />) },
    { head: "Workflow runs", rows: runs.map((w) => <GithubWatchRow key={w.id} watch={w} />) },
    { head: "Monitors", rows: commands.map((w) => <CommandWatchRow key={w.id} watch={w} slug={thread.id} now={now} />) },
    { head: "Timers", rows: timers.map((w) => <TimerRow key={w.id} watch={w} slug={thread.id} now={now} />) },
    // Saved references, not waits, so they follow every live row. Ahead of the edited files, though:
    // the worker chose these for the human to keep at hand, and the tree can run to dozens of rows.
    { head: "Files and links", rows: (thread.links ?? []).map((l) => <SavedLinkRow key={l.id} link={l} />) },
    // One group per checkout the thread registered (frizzctl worktree), read off git. Each checkout
    // folds on its own so opening Scratch files or another checkout never expands a 500-file diff.
    ...changes.map((c, i) => ({
      head: changeHeads[i],
      id: `changes:${c.root}`,
      title: c.base ? `${tildePath(c.root, homeDir)}\nCompared with ${c.base}` : tildePath(c.root, homeDir),
      rows: [<ChangesTree key={c.root} changes={c} />],
      count: c.files.length,
      collapsed: changesOverrides[c.root] ?? railChangesCollapsed,
      onToggle: () => toggleChanges(c.root),
    })),
    {
      head: "Edited files",
      // One entry of the table, holding the whole tree (its own column, its own indents).
      rows: files.length > 0 ? [<EditedFileTree key="tree" files={files} />] : [],
      count: files.length,
      collapsed: railFilesCollapsed,
      onToggle: () => (prefs.railFilesCollapsed = !prefs.railFilesCollapsed),
    },
    // Last: the thread's own notes and evidence, after the work they are about. The server sends it only
    // while the folder holds a file, so a thread that never wrote one shows no group.
    {
      head: "Scratch files",
      title: scratch ? tildePath(scratch.root, homeDir) : undefined,
      rows: scratch ? [<ScratchTree key="scratch" scratch={scratch} />] : [],
      count: scratch?.files.length ?? 0,
      collapsed: railScratchCollapsed,
      onToggle: () => (prefs.railScratchCollapsed = !prefs.railScratchCollapsed),
    },
  ].filter((g) => g.rows.length > 0)
  return (
    // ANCHORED TO THE TOP whenever it lists anything, the rule the sidebar follows (maintainer
    // 2026-10-13, of it and the queue column; Sidebar.tsx). It was centred in the
    // window, and a centred column turns every height change into a move of everything in it: a
    // background shell starting under a running sub-agent moved the Sub-agents group up 26px, and the
    // shell finishing moved it back (layout sweep, 2026-10-14). Top-anchored, a group coming or going
    // moves only the groups below it.
    //
    // ON THE LINE THE TRANSCRIPT OPENS ON: the first heading's top is the thread header's bottom edge
    // (48px) plus the transcript's own 20px top padding (ChatView paddingStart), 68px, which is the
    // queue's rule of starting a column level with its neighbour's first content (Sidebar.tsx, 52px).
    // `pt-14` is 56px, and the table's own `mt-3` (WaitGrid) is the other 12. Measured at 1400x900:
    // heading top 68, header bottom 48. The rail is hidden below the `split` width, so 1200px and
    // narrower have no reading to take.
    //
    // The EMPTY state keeps its centring, as the queue's do: one line of quiet text in the middle of an
    // empty pane, with nothing beside it to shove. That centring is the child's `my-auto`, never
    // `justify-center` on the scroll container: centering the flex line clips whatever overflows it
    // ABOVE the scroll origin (maintainer 2026-09-02, a 22-file list opening flush at the window edge),
    // where auto margins collapse to zero when there is no room.
    //
    // `centred` is the one-thread pane's: there the maintainer wants the column centred in the
    // window again, lists included (2026-11-09), by the same auto
    // margins, so a list taller than the window still opens at its top.
    <div className={groups.length === 0 || centred ? "my-auto py-6" : "pb-6 pt-14"}>
      {groups.length === 0
        ? <div className="text-[11.5px] text-muted-50">Nothing running, watched or edited yet.</div>
        : <WaitGrid groups={groups} divider={false} />}
    </div>
  )
}

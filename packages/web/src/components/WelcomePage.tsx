// `/` WHEN THERE IS NO BOARD TO GO TO: a machine with no open project, or a launcher asking to add a folder.
//
// A bare `/` forwards to a board on every device (routes.tsx HomeRoute, lib/homeScope.ts), so this page is
// reached in only three cases, and draws for each:
//   · NO PROJECT YET — the welcome, and the one card that does something about it.
//   · THE LAUNCHER'S `?add=<dir>` — the same page under the typed-path dialog, open on that folder.
//   · EVERY PROJECT'S FOLDER IS MISSING — the welcome, and those projects, each to delete. A project with a
//     missing folder has no board to forward to, and the rest of the app leaves it out of every switcher.
//
// It replaced the home grid of project tiles on 2026-11-30. The grid had become the only desktop way to the
// Console and the only place to rename or delete a project or change its icon, neither of which a phone
// could reach. Those moved where the project is (ProjectActions.tsx), the Console became the rail's top
// button and the first row of the status row's project dropdown (ProjectCrumb.tsx), and the grid had
// nothing left that no other page did.
//
// A phone draws its Projects list instead (MobileProjectRows): an add row, and the projects with their
// long-press sheet, the list its board's Projects tab draws too.
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Settings as SettingsIcon } from "lucide-react"
import { useNavigate } from "react-router"
import { useSnapshot } from "valtio"
import type { ProjectCard } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { projectHref } from "../lib/base-path.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { store } from "../store.ts"
import { AddProjectDialog } from "./AddProjectDialog.tsx"
import { homeDirOf, MobileProjectRows, shortPath, useProjectCounts } from "./MobileProjectRows.tsx"
import { DeleteProjectDialog } from "./ProjectActions.tsx"
import { ProjectSquare, warmProjectPicker } from "./ProjectRail.tsx"
import { SettingsDrawer } from "./SettingsDrawer.tsx"

/**
 * The mark, at the size where it is legible AS a mark.
 *
 * Measured against the shipped favicon at 40 / 56 / 76 / 96: it is five fibers pulling loose from a
 * wrapped bundle, and below ~70px the strands collapse into a silhouette that reads as a HAND. 76 is
 * the first size where the bundle's wrap and the gaps between strands both survive.
 */
const MARK_PX = 76

const BUTTON = "button-outline shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-[12px] text-fg outline-none transition-colors hover:bg-panel-2 disabled:opacity-45"

export function WelcomePage({
  projects,
  error,
  proposed,
  onProposalDismissed,
}: {
  projects: readonly ProjectCard[]
  error: unknown
  /** A folder the launcher asked to add (`?add=`): the typed-path dialog opens on it. */
  proposed?: string
  /** The proposal's dialog closed without adding: `/` goes back to forwarding. */
  onProposalDismissed?: () => void
}) {
  // The typed-path dialog is the FALLBACK, not the front door: it opens only when the machine has no
  // picker, or the picker failed to open and said why — or when the launcher proposed a folder.
  const [fallback, setFallback] = useState<{ reason?: string } | null>(proposed !== undefined ? {} : null)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const pick = useMutation({
    mutationFn: () => rpc.projectPick({}),
    onSuccess: (result) => {
      if (result.kind === "cancelled") return
      if (result.kind === "unavailable") {
        setFallback({ reason: result.reason })
        return
      }
      void queryClient.invalidateQueries({ queryKey: ["projectsList"] })
      navigate(projectHref(result.project.slug))
    },
    // A picker that throws is still a machine without a working picker.
    onError: (cause) => setFallback({ reason: cause instanceof Error ? cause.message : String(cause) }),
  })
  const isMobile = useIsMobile()
  const home = homeDirOf(projects)
  const missing = projects.filter((p) => p.stale)
  const fallbackDialog = fallback ? (
    <AddProjectDialog
      reason={fallback.reason}
      proposed={fallback.reason === undefined ? proposed : undefined}
      onClose={() => setFallback(null)}
      onCancel={() => {
        setFallback(null)
        if (proposed !== undefined) onProposalDismissed?.()
      }}
    />
  ) : null

  if (isMobile) {
    return (
      <>
        <MobileProjectList projects={projects} home={home} />
        {fallbackDialog}
      </>
    )
  }

  return (
    // m-auto rather than justify-center: a centered flex column CLIPS its overflow at the top once the
    // content is taller than the viewport. Auto margins center while still letting the page scroll.
    <div data-welcome-page className="flex min-h-dvh w-full flex-col px-6 py-14">
      <div className="m-auto flex w-full flex-col items-center">
        <div className="mb-6 flex flex-col items-center gap-2.5 text-center">
          <img src="/favicon.svg" width={MARK_PX} height={MARK_PX} alt="" className="rounded-[17px]" />
          <h1 className="text-[19px] font-semibold tracking-[-0.01em] text-fg">
            {projects.length === 0 ? "Welcome to Frizz" : "Add a project"}
          </h1>
          <p className="max-w-[420px] text-[13px] leading-relaxed text-muted">
            A project is a folder on this machine. Frizz keeps one board of threads per project, and
            serves them all from here.
          </p>
        </div>
        {error ? <p className="mb-4 text-[13px] text-muted">Could not read the project registry: {String(error)}</p> : null}
        <div className="grid w-full max-w-[360px] grid-cols-1">
          <AddCard pending={pick.isPending} onClick={() => pick.mutate()} />
        </div>
        <p className="mt-6 text-[11.5px] text-muted-70">
          {/* `npx frizz`, and a folder: whoever is reading this ran `npx frizz`, so no `frizz` is on
              their PATH, and a project does not have to be a repository. */}
          Or run{" "}
          <code className="rounded border border-border bg-panel px-1.5 py-0.5 font-mono text-muted">npx frizz</code>{" "}
          inside a folder, and this page offers to add it.
        </p>
        {missing.length > 0 ? <MissingProjects projects={missing} home={home} /> : null}
      </div>
      {fallbackDialog}
    </div>
  )
}

/** The page's one affordance. Dashed and never filled, because it is an affordance, not a project. */
function AddCard({ pending, onClick }: { pending: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      data-welcome-add
      // The picker is built while the pointer is on its way to the click — see warmProjectPicker.
      onPointerEnter={warmProjectPicker}
      onFocus={warmProjectPicker}
      onClick={onClick}
      disabled={pending}
      className="flex min-h-[118px] flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border-strong bg-transparent px-3 py-2.5 text-muted outline-none transition-colors hover:border-accent hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
    >
      <span className="text-[17px] leading-none text-muted-70">+</span>
      <span className="text-[12.5px]">{pending ? "Choosing a folder…" : "Add a project"}</span>
      <span className="text-[11px] text-muted-70">Point Frizz at a folder on this machine</span>
    </button>
  )
}

/**
 * Projects whose folder is gone. Each has no board, so the one thing to do with it here is forget it;
 * putting the folder back brings it back by itself (`stale` is read off the disk).
 */
function MissingProjects({ projects, home }: { projects: readonly ProjectCard[]; home: string | undefined }) {
  const [deleting, setDeleting] = useState<ProjectCard | null>(null)
  return (
    <section data-welcome-missing className="mt-10 w-full max-w-[420px]">
      <h2 className="mb-2 text-[12px] font-medium text-muted">Folder is missing</h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {projects.map((project) => (
          <li key={project.id} data-welcome-missing-project={project.slug} className="flex items-center gap-2.5 rounded-md border border-border px-3 py-2">
            <span className="shrink-0 opacity-60 grayscale">
              <ProjectSquare project={project} size={24} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[12.5px] text-fg">{project.name}</span>
              <span className="truncate font-mono text-[11px] text-muted">{shortPath(project.path, home)}</span>
            </span>
            <button type="button" onClick={() => setDeleting(project)} className={`${BUTTON} text-danger`}>
              Delete…
            </button>
          </li>
        ))}
      </ul>
      {deleting ? <DeleteProjectDialog project={deleting} home={home} onClose={() => setDeleting(null)} /> : null}
    </section>
  )
}

/**
 * THE PHONE'S PROJECTS PAGE — a plain list, one row per project (phone design 2026-09-30, § 6), the rows
 * the board's Projects tab draws too (MobileProjectRows).
 *
 * A long-press on a row opens the project's sheet: its icon, its name, deleting it
 * (MobileProjectActionsSheet.tsx). Adding is the list's first row (MobileProjectRows MobileAddProjectRow),
 * which an empty machine shows alone.
 *
 * The gear opens Settings, which is mounted HERE on this page: the board's <App/> is what normally hosts
 * it, and <App/> does not render on `/`.
 */
function MobileProjectList({ projects, home }: { projects: readonly ProjectCard[]; home: string | undefined }) {
  const { showSettings } = useSnapshot(store)
  const counts = useProjectCounts()
  const readAndAnswerHost = useReadAndAnswerHost()
  return (
    <div data-mobile-projects-page className="min-h-dvh bg-bg">
      <header className="sticky top-0 z-10 border-b border-border/70 bg-bg pt-[env(safe-area-inset-top)]">
        <div className="flex h-[56px] items-center pl-[18px] pr-[5px]">
          <h1 className="m-0 min-w-0 flex-1 truncate text-[16.5px] font-semibold tracking-[-0.01em] text-fg">Projects</h1>
          <button
            aria-label="Settings"
            data-mobile-settings
            onClick={() => (store.showSettings = true)}
            className="flex size-[44px] shrink-0 items-center justify-center rounded-full text-fg/85 active:bg-hover-strong"
          >
            <SettingsIcon size={21} strokeWidth={1.9} />
          </button>
        </div>
      </header>
      <div className="pb-[env(safe-area-inset-bottom)]">
        <MobileProjectRows projects={projects} home={home} counts={counts.data} />
        {/* Under the add row, which is the answer; this only says what it adds. A read-and-answer session
            has no add row, so it is told where adding happens. */}
        {projects.length === 0 ? (
          <p data-mobile-projects-empty className="m-0 px-[18px] pt-4 text-[14px] leading-[20px] text-muted">
            {readAndAnswerHost
              ? `No projects yet. Add one on ${readAndAnswerHost}.`
              : "No projects yet. A project is a folder on the computer running Frizz, with a board of its own."}
          </p>
        ) : null}
      </div>
      {showSettings ? <SettingsDrawer /> : null}
    </div>
  )
}

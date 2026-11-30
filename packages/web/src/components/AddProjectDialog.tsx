import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { FolderRow } from "@frizz/shared"
import { Check, ChevronLeft, ChevronRight, Folder, FolderGit2, Loader2, Plus } from "lucide-react"
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react"
import { useNavigate } from "react-router"
import { rpc } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { projectHref } from "../lib/base-path.ts"
import { Dialog } from "./ui/Dialog.tsx"

/** What an "Add a project" control draws from (useAddProject). */
export interface AddProject {
  /** A native folder panel is open, waiting on its answer. The control is disabled meanwhile. */
  choosing: boolean
  /** The press. */
  start: () => void
  /** The pointer or the focus reached the control: build the panel ahead of the press (warmProjectPicker). */
  warm: () => void
  /** The add dialog while it is open, else null. Rendered beside the control. */
  dialog: ReactNode
}

/** A finger, not a mouse: a phone or a tablet, which is never the computer running Frizz. */
const TOUCH_QUERY = "(pointer: coarse)"
const touchScreen = () => typeof matchMedia === "function" && matchMedia(TOUCH_QUERY).matches

/**
 * HOW EVERY "ADD A PROJECT" ADDS ONE: the grid's tile and empty-machine card, the rail's dotted square, and
 * the phone lists' first row. One flow, because three copies of it had drifted by 2026-11-30: the rail and
 * the grid disabled their control while a panel was out and the phone's did not, and none of them stopped
 * offering an add the server refuses.
 *
 * Null under read and answer, so a control drawn from it is not drawn at all: the server refuses that
 * session `projectPick` and `projectAdd` (remote-gate.ts), and the rail and the grid used to open this
 * dialog over the refusal, then refuse the folder typed into it too.
 *
 * A MOUSE ASKS FOR THE NATIVE PICKER FIRST, because only the server knows whether it opens on the screen in
 * front of the operator: a tab on this machine gets the panel, and a page on another machine is answered
 * `unavailable` at once (router `pickerOnAnotherScreen`) and gets the folder browser. A panel that fails or
 * throws opens the browser too.
 *
 * A FINGER GETS THE BROWSER STRAIGHT AWAY. The one caller the server cannot place is an SSH port-forward,
 * loopback at both ends, and from a phone it opened the panel on the Mac's screen while the phone waited up
 * to five minutes (server directory-picker.ts PICKER_TIMEOUT_MS), and a pick made at the Mac after a path was
 * typed added a second project. A touch screen is never the Frizz machine, so it skips the picker.
 *
 * `proposed` is a folder the launcher asked about (`?add=`): the dialog opens on it.
 */
export function useAddProject({ proposed }: { proposed?: string } = {}): AddProject | null {
  const readAndAnswerHost = useReadAndAnswerHost()
  const [open, setOpen] = useState(Boolean(proposed))
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const pick = useMutation({
    mutationFn: () => rpc.projectPick({}),
    onSuccess: (result) => {
      if (result.kind === "picked") {
        // The new project's square and tile. Nothing else refetches the list: refetchOnWindowFocus is off
        // app-wide, so the rail kept drawing the list it loaded before the pick.
        void queryClient.invalidateQueries({ queryKey: ["projectsList"] })
        navigate(projectHref(result.project.slug))
      } else if (result.kind === "unavailable") setOpen(true)
    },
    // A picker that throws is still a machine without a working picker.
    onError: () => setOpen(true),
  })
  if (readAndAnswerHost) return null
  return {
    choosing: pick.isPending,
    start: () => {
      if (pick.isPending) return
      if (touchScreen()) setOpen(true)
      else pick.mutate()
    },
    warm: () => {
      if (!touchScreen()) warmProjectPicker()
    },
    dialog: open ? <AddProjectDialog proposed={proposed} onClose={() => setOpen(false)} /> : null,
  }
}

/**
 * Have the server build the folder picker NOW, because the pointer or keyboard focus has reached an
 * "Add a project" control and the click is a moment behind it. On macOS a panel built at the click
 * took 0.8-1.0s to draw — the whole delay the operator saw after pressing the button — and a panel
 * built ahead draws in ~0.09s (server/directory-picker.ts).
 *
 * At most once every 10s: the server keeps a built panel for a minute and answers a repeat by keeping
 * it, so asking more often only adds requests. A failed ask clears the stamp, so the next hover retries.
 */
let pickerWarmedAt = 0
function warmProjectPicker(): void {
  const now = Date.now()
  if (now - pickerWarmedAt < 10_000) return
  pickerWarmedAt = now
  rpc.projectPickWarm({}).catch(() => { pickerWarmedAt = 0 })
}

/** Add a folder as a project and open its board: what every way through the dialog ends in. */
function useAddFolder(onClose: () => void) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (path: string) => rpc.projectAdd({ path }),
    onSuccess: (project) => {
      void queryClient.invalidateQueries({ queryKey: ["projectsList"] })
      // Adding a project is only ever a step towards opening it. `navigate`, not location.assign:
      // the rail is already showing and must not be torn down to open what was just added.
      navigate(projectHref(project.slug))
      // The grid goes with the navigation and takes this with it. The rail stays, so it is told.
      onClose()
    },
  })
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : error ? String(error) : null)

/**
 * THE ADD DIALOG: a folder browser, or, for a folder the launcher proposed, a yes or no on that folder.
 * A ui/Dialog, so its × is the way out and the footer holds only the answers (lib/dialogFooter.guard.test.ts).
 */
export function AddProjectDialog({ proposed, onClose }: { proposed?: string; onClose: () => void }) {
  return proposed ? <ProposedFolderDialog proposed={proposed} onClose={onClose} /> : <FolderBrowserDialog onClose={onClose} />
}

/** A directory `frizz` was just run in, and is not a project yet: add it, or not now. Never pre-registered. */
function ProposedFolderDialog({ proposed, onClose }: { proposed: string; onClose: () => void }) {
  const add = useAddFolder(onClose)
  const error = errorText(add.error)
  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !add.isPending) onClose() }}
      title="Add this folder as a project?"
      className={`w-[460px] max-w-[90vw] ${PHONE_FROM_TOP}`}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={add.isPending}
            className={`${FOOTER_BUTTON} button-outline text-fg/80 transition-colors hover:bg-panel-2 hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60`}
          >
            Not now
          </button>
          <button
            type="button"
            data-dialog-default
            disabled={add.isPending}
            onClick={() => add.mutate(proposed)}
            className={`${FOOTER_BUTTON} ${FOOTER_DEFAULT}`}
          >
            {add.isPending && <Loader2 size={12} className="animate-spin" />}
            Add it
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <p className="m-0 text-[12.5px] leading-relaxed text-muted phone:text-[14px]">
          You ran Frizz here and it is not a project yet. Nothing has been written — adding it is what creates its board.
        </p>
        <p className="m-0 break-all rounded-md border border-border-strong bg-bg px-2.5 py-2 font-mono text-[12px] text-fg phone:text-[14px]">{proposed}</p>
        {error ? <p className="m-0 text-[11.5px] text-danger phone:text-[13.5px]">{error}</p> : null}
      </div>
    </Dialog>
  )
}

// ON A PHONE THE DIALOG HANGS FROM THE TOP, not the middle. The on-screen keyboard shrinks only the visual
// viewport (lib/keyboardInset.ts), so a dialog centered in the layout viewport of a 390x844 phone had its
// field under the keyboard the field had just summoned.
const PHONE_FROM_TOP = "phone:left-3 phone:right-3 phone:top-[calc(env(safe-area-inset-top)+12px)] phone:w-auto phone:max-w-none phone:translate-x-0 phone:translate-y-0"
// Under a finger the footer's answers split it at 44px, the target ui/Dialog gives its ×.
const FOOTER_BUTTON = "flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] outline-none disabled:opacity-50 phone:min-h-[44px] phone:flex-1 phone:text-[15px] phone:leading-5"
const FOOTER_DEFAULT = "bg-accent-fill font-medium text-on-accent hover:brightness-110 focus-visible:ring-1 focus-visible:ring-focus-accent-60"

/** The height the visual viewport leaves, which the on-screen keyboard takes from; null where there is none. */
function useVisibleHeight(enabled: boolean): number | null {
  const [height, setHeight] = useState<number | null>(null)
  useEffect(() => {
    const viewport = window.visualViewport
    if (!enabled || !viewport) return
    const read = () => setHeight(viewport.height)
    read()
    viewport.addEventListener("resize", read)
    return () => viewport.removeEventListener("resize", read)
  }, [enabled])
  return height
}

/** `~/code/` + `app` → `~/code/app`, without doubling the root's slash. */
const childPath = (where: string, name: string) => (where.endsWith("/") ? `${where}${name}` : `${where}/${name}`)

/** The folder above one, spelled as it is shown: `~/code` → `~`, `~` → its absolute parent, `/a` → `/`. */
const upFrom = (display: string, parent: string | null) =>
  display === "~" ? parent : display.includes("/") ? display.slice(0, display.lastIndexOf("/")) || "/" : parent

/**
 * BROWSE TO A PROJECT, DON'T TYPE IT. On a phone, and wherever else no native folder panel opens, this is how
 * a project is added (maintainer 2026-11-30, of the typed-path field it replaced: "typing out a full path is
 * not a good experience"). It opens on the repositories worth offering first (server folder-browse.ts
 * suggestFolders), with a row into the home folder; from there a tap on a folder goes into it, and a tap on
 * a repository adds it. The footer adds the folder being shown, for a project that is not a repository.
 *
 * The field narrows whatever is listed. A path typed into it, starting `/` or `~`, lists the folder it names
 * and narrows that by the part after the last slash, so a path is still the quick way for whoever knows it.
 */
function FolderBrowserDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("")
  // The folders gone into, newest last; empty is the suggestions. Back pops one.
  const [trail, setTrail] = useState<string[]>([])
  const field = useRef<HTMLInputElement>(null)
  const formId = useId()
  const touch = touchScreen()
  const visibleHeight = useVisibleHeight(touch)
  const add = useAddFolder(onClose)

  const pathMode = /^[~/]/u.test(query)
  const slash = query.lastIndexOf("/")
  const typedFolder = pathMode ? (slash < 0 ? query : query.slice(0, slash + 1)) : null
  const filter = (pathMode ? (slash < 0 ? "" : query.slice(slash + 1)) : query).trim().toLowerCase()

  const suggestions = useQuery({
    queryKey: ["projectFolderSuggestions"],
    queryFn: () => rpc.projectFolderSuggestions(),
    staleTime: 0,
  })
  // With nothing to suggest, the browser opens on the home folder instead of a list of one row.
  const location = typedFolder ?? trail.at(-1) ?? (suggestions.data?.length === 0 ? "~" : null)
  const listing = useQuery({
    queryKey: ["projectFolders", location],
    queryFn: () => rpc.projectFolders({ path: location ?? undefined }),
    enabled: location !== null,
    // Typing a path asks for a new folder at every slash; the last one stays up until the next answers.
    // Not for a tap into a folder, where the last folder's rows would take a second tap meant for the next.
    placeholderData: pathMode ? keepPreviousData : undefined,
    retry: false,
  })

  const matches = (row: FolderRow) => {
    const name = row.name.toLowerCase()
    return !filter || (pathMode ? name.startsWith(filter) : name.includes(filter))
  }
  const rows = location === null ? (suggestions.data ?? []).filter(matches) : (listing.data?.rows ?? []).filter(matches)
  const choose = (row: FolderRow) => {
    if (add.isPending) return
    if (row.repo || row.project) return add.mutate(row.path)
    if (pathMode) setQuery(`${childPath(row.where, row.name)}/`)
    else {
      setTrail((trail) => [...trail, row.path])
      setQuery("")
    }
  }
  const shown = location === null ? null : listing.data
  const listingError = location === null ? null : errorText(listing.error)
  const error = errorText(add.error) ?? listingError
  const loading = location === null ? suggestions.isPending : listing.isPending
  const name = shown ? (shown.display === "~" ? "home folder" : shown.display.split("/").filter(Boolean).at(-1) ?? "/") : null
  // Back undoes the last step into a folder. A path typed in, or the home folder opened because there was
  // nothing to suggest, has no step to undo, so back there is up.
  const up = shown ? upFrom(shown.display, shown.parent) : null
  const back = pathMode || trail.length === 0
    ? up === null ? null : () => (pathMode ? setQuery(up === "/" ? "/" : `${up}/`) : setTrail([up]))
    : () => setTrail((trail) => trail.slice(0, -1))
  // A step into a folder starts at its top, not at the scroll the last folder was left at.
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    // A block, not an arrow's value: Chrome's scrollTo now returns a promise, and React reads an effect's
    // return as its cleanup.
    form.current?.parentElement?.scrollTo({ top: 0 })
  }, [location])

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !add.isPending) onClose() }}
      title="Add a project"
      className={`h-[min(440px,82vh)] w-[460px] max-w-[90vw] ${PHONE_FROM_TOP} phone:h-[calc(100dvh-env(safe-area-inset-top)-24px)]`}
      // A phone's dialog fills what the keyboard leaves, so the field and the rows under it stay above it.
      style={touch && visibleHeight ? { height: `calc(${visibleHeight}px - env(safe-area-inset-top) - 24px)` } : undefined}
      // The field on a computer, where typing is the quick way. Not under a finger: its keyboard would
      // cover the rows a tap is the quick way through.
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        if (!touch) field.current?.focus()
      }}
      footer={
        shown && !listingError ? (
          <button
            type="submit"
            form={formId}
            data-dialog-default
            disabled={add.isPending}
            className={`${FOOTER_BUTTON} ${FOOTER_DEFAULT} min-w-0`}
          >
            {add.isPending && <Loader2 size={12} className="shrink-0 animate-spin" />}
            <span className="truncate">{shown.project ? `Open ${name}` : `Add ${name}`}</span>
          </button>
        ) : undefined
      }
    >
      <form
        ref={form}
        id={formId}
        onSubmit={(event) => {
          event.preventDefault()
          if (add.isPending) return
          // Enter on one match takes it, as a tap would. Otherwise a typed path is added as typed, and the
          // folder being shown is added from the footer.
          if (filter && rows.length === 1) return choose(rows[0]!)
          if (pathMode && filter) return add.mutate(query)
          if (shown && !listingError) add.mutate(shown.path)
        }}
      >
        <div className="sticky top-0 z-[1] border-b border-border bg-panel px-4 py-2.5">
          {/* A path, not prose: no capital on the first letter, no "correction" of a folder name, no
              squiggle. 16px on a phone, because iOS zooms the page into any field set smaller and leaves
              it zoomed after the dialog closes. There, half a pixel more padding below than above: with even
              padding its placeholder's capitals sat 0.5px low in the box (ink-align, 2026-11-30). */}
          <input
            ref={field}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search, or type a path"
            aria-label="Folder"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            enterKeyHint="go"
            className={`w-full rounded-md border bg-bg px-2.5 py-1.5 text-[12.5px] text-fg outline-none placeholder:text-muted-50 focus-visible:ring-1 focus-visible:ring-focus-ink-60 phone:min-h-[44px] phone:pb-[6.5px] phone:pt-[5.5px] phone:text-[16px] ${
              error ? "border-danger-fill/60" : "border-border-strong"
            }`}
          />
          {error ? <p className="mb-0 mt-1.5 text-[11.5px] text-danger phone:text-[13.5px]">{error}</p> : null}
        </div>
        <div className="py-1" data-folder-list>
          {location === null ? (
            filter ? null : (
              <FolderButton data-folder-browse icon={<Folder size={15} />} trailing={<ChevronRight size={15} />} onClick={() => setTrail(["~"])}>
                Browse folders
              </FolderButton>
            )
          ) : shown && back ? (
            <FolderButton data-folder-back icon={<ChevronLeft size={15} />} onClick={back}>
              <span className="font-mono text-[12px] text-muted phone:text-[14px]">{shown.display}</span>
            </FolderButton>
          ) : null}
          {loading ? (
            <div className="flex justify-center py-6 text-muted"><Loader2 size={16} className="animate-spin" /></div>
          ) : (
            rows.map((row) => (
              <FolderButton
                key={row.path}
                data-folder-row={row.name}
                icon={row.repo ? <FolderGit2 size={15} /> : <Folder size={15} />}
                trailing={row.project ? <Check size={15} /> : row.repo ? <Plus size={15} className="text-accent" /> : <ChevronRight size={15} />}
                sub={location === null ? row.where : undefined}
                disabled={add.isPending}
                onClick={() => choose(row)}
              >
                {row.name}
              </FolderButton>
            ))
          )}
          {shown?.truncated && !filter ? <p className="m-0 px-4 py-2 text-[11.5px] text-muted phone:text-[13px]">Type a name to find the rest</p> : null}
        </div>
      </form>
    </Dialog>
  )
}

/** One row of the browser: a folder, the way back, or the way into the home folder. */
function FolderButton({
  icon,
  trailing,
  sub,
  children,
  ...button
}: {
  icon: ReactNode
  trailing?: ReactNode
  sub?: string
  children: ReactNode
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  // A one-line row's icons rode 0.5-0.75px above the label's cap band under items-center (the system sans,
  // 13px and 15px, measured with the optical-spacing skill's ink-align, 2026-11-30), so they come down 0.04em. A row
  // with a second line centers them on both lines, as a two-line list row does.
  const icons = `flex shrink-0 text-muted ${sub ? "" : "translate-y-[0.04em]"}`
  return (
    <button
      type="button"
      {...button}
      className="flex w-full items-center gap-2.5 px-4 py-1.5 text-left text-[13px] text-fg outline-none transition-colors hover:bg-panel-2 focus-visible:bg-panel-2 disabled:opacity-50 phone:min-h-[48px] phone:text-[15px]"
    >
      <span className={icons}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{children}</span>
        {sub ? <span className="block truncate text-[11.5px] text-muted phone:text-[13px]">{sub}</span> : null}
      </span>
      {trailing ? <span className={icons}>{trailing}</span> : null}
    </button>
  )
}

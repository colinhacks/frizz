import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { FolderInside, FolderRow } from "@frizz/shared"
import { Check, ChevronLeft, ChevronRight, Folder, FolderGit2, Loader2, Plus } from "lucide-react"
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type FormEvent, type ReactNode } from "react"
import { useNavigate } from "react-router"
import { rpc } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { projectHref } from "../lib/base-path.ts"
import { addsAProject, folderSubmit, insideReason, isPathQuery, mayAddAProject, splitPathQuery } from "../lib/folderBrowse.ts"
import { isTouchPrimary } from "../lib/touch.ts"
import { Bone, useSkeletonReveal } from "./Skeleton.tsx"
import { useVisibleHeight } from "../lib/keyboardInset.ts"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { Dialog } from "./ui/Dialog.tsx"

/** What an "Add a project" control draws from (useAddProject). */
export interface AddProject {
  /** A native folder panel is open, waiting on its answer. The control is disabled meanwhile. */
  choosing: boolean
  /** The press. */
  start: () => void
  /** The pointer or the focus reached the control: build the panel ahead of the press (warmProjectPicker). */
  warm: () => void
  /**
   * The add dialog while it is open, else null. Rendered beside the control. When `inline`, only the ask a
   * pick can answer with (InsideProjectDialog): the browser is drawn by the control, but a pick has no other
   * place to ask.
   */
  dialog: ReactNode
  /** The folder browser is open: the dialog, or for `inline`, the browser the control draws itself. */
  browsing: boolean
  /** Close the browser without adding. */
  stop: () => void
}

/** A finger, not a mouse: a phone or a tablet, which is never the computer running Frizz. */
const touchScreen = isTouchPrimary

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
 * `proposed` is a folder the launcher asked about (`?add=`): the dialog opens on it, once. Closed, the offer
 * is spent, and every later add browses: the grid keeps `proposed` for as long as it is mounted, and held
 * here too it put that same question back up at every press until a reload (colinhacks/frizz#101 review).
 *
 * `inline` is the phone list's: no dialog, because the list draws the browser in its own place
 * (InlineFolderBrowser, MobileProjectRows). The flow up to it is the same.
 */
export function useAddProject({ proposed, inline = false }: { proposed?: string; inline?: boolean } = {}): AddProject | null {
  const readAndAnswerHost = useReadAndAnswerHost()
  const [offered, setOffered] = useState(proposed)
  const [open, setOpen] = useState(Boolean(proposed))
  // The folder picked sits inside another project: nothing was added, and the ask is up.
  const [inside, setInside] = useState<FolderInside | null>(null)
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
      } else if (result.kind === "inside") setInside(result)
      else if (result.kind === "unavailable") setOpen(true)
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
    // Each in a <SheetPresence>, so it fades out as it faded in (ui/Dialog). The ask about a folder inside
    // another project comes from the native picker, so it is never up beside the browser; it wins if it were.
    dialog: (
      <>
        <SheetPresence>{inside ? <InsideProjectDialog inside={inside} onClose={() => setInside(null)} onAdded={() => setInside(null)} /> : null}</SheetPresence>
        <SheetPresence>{!inside && open && !inline ? <AddProjectDialog proposed={offered} onClose={() => { setOpen(false); setOffered(undefined) }} /> : null}</SheetPresence>
      </>
    ),
    browsing: open,
    stop: () => {
      setOpen(false)
      setOffered(undefined)
    },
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

/**
 * Add a folder as a project and open its board: what every way through the dialog ends in. A folder inside
 * another project adds nothing and comes back as `inside`, for the caller to draw the ask from
 * (InsideProjectDialog); `exact` is that ask's "this folder", which adds it as it is.
 */
function useAddFolder(onClose: () => void) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [inside, setInside] = useState<FolderInside | null>(null)
  const add = useMutation({
    mutationFn: (input: { path: string; exact?: boolean }) => rpc.projectAdd(input),
    onSuccess: (result) => {
      if (result.kind === "inside") return setInside(result)
      void queryClient.invalidateQueries({ queryKey: ["projectsList"] })
      // A listing marks the folders that are projects, and the suggestions leave them out.
      void queryClient.invalidateQueries({ queryKey: ["projectFolders"] })
      // Dropped, not invalidated: a suggestions ask still in flight from this open would otherwise answer the
      // next one with the list from before the add. A phone's ‹ back to the Projects page reopens within a
      // second, on the same client, and drew that stale list (2026-12-02).
      queryClient.removeQueries({ queryKey: ["projectFolderSuggestions"] })
      // Adding a project is only ever a step towards opening it. `navigate`, not location.assign:
      // the rail is already showing and must not be torn down to open what was just added.
      navigate(projectHref(result.project.slug))
      // The grid goes with the navigation and takes this with it. The rail stays, so it is told.
      onClose()
    },
  })
  return { ...add, inside, dismissInside: () => setInside(null) }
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
    <>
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
            onClick={() => add.mutate({ path: proposed })}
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
    <SheetPresence>{add.inside ? <InsideProjectDialog inside={add.inside} onClose={add.dismissInside} onAdded={() => { add.dismissInside(); onClose() }} /> : null}</SheetPresence>
    </>
  )
}

/**
 * THE FOLDER CHOSEN SITS INSIDE ANOTHER PROJECT, so nothing was added, and this asks which one is meant. Every
 * way to add asks it: the native picker, the folder browser, a typed path, the launcher's proposal (server
 * router projectAdd). Until it did, the add registered the containing project instead, without a word: a
 * stray empty `package.json` in `~/code` made a brand-new folder in it open `code`.
 *
 * Adding the folder chosen is the default, last, as "Add it" is (ProposedFolderDialog); the container is the
 * other answer, "Open" when it is a project already. Inside a Git work tree the folder is not `addable` (Frizz
 * opens one whole), so the container is the only answer and the default. The × adds nothing. Either add
 * closes whatever asked, through `onAdded`, as a normal add closes it.
 */
function InsideProjectDialog({ inside, onClose, onAdded }: { inside: FolderInside; onClose: () => void; onAdded: () => void }) {
  const add = useAddFolder(onAdded)
  const error = errorText(add.error)
  const { folder, container } = inside
  const reason = insideReason(container.marker)
  // Which answer is out, so its button spins and the other waits.
  const pressed = add.isPending ? (add.variables?.exact ? "folder" : "container") : null
  return (
    <>
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !add.isPending) onClose() }}
      // The two names in mono, as the paths under them are: set in the title's own face, "another-new is inside
      // code" read as one phrase. 12.5px against the title's 13px, the body's ratio.
      title={<><span className="font-mono text-[12.5px]">{folder.name}</span> is inside <span className="font-mono text-[12.5px]">{container.name}</span></>}
      className={`w-[460px] max-w-[90vw] ${PHONE_FROM_TOP}`}
      footer={
        <>
          <button
            type="button"
            data-inside-container
            data-dialog-default={folder.addable ? undefined : true}
            disabled={add.isPending}
            onClick={() => add.mutate({ path: container.path })}
            className={folder.addable
              ? `${FOOTER_BUTTON} button-outline min-w-0 text-fg/80 transition-colors hover:bg-panel-2 hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60`
              : `${FOOTER_BUTTON} ${FOOTER_DEFAULT} min-w-0`}
          >
            {pressed === "container" && <Loader2 size={12} className="shrink-0 animate-spin" />}
            <span className="truncate">{container.project ? `Open ${container.name}` : `Add ${container.name}`}</span>
          </button>
          {folder.addable ? (
            <button
              type="button"
              data-dialog-default
              data-inside-folder
              disabled={add.isPending}
              onClick={() => add.mutate({ path: folder.path, exact: true })}
              className={`${FOOTER_BUTTON} ${FOOTER_DEFAULT} min-w-0`}
            >
              {pressed === "folder" && <Loader2 size={12} className="shrink-0 animate-spin" />}
              <span className="truncate">Add {folder.name}</span>
            </button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <p className="m-0 text-[12.5px] leading-relaxed text-muted [overflow-wrap:anywhere] phone:text-[14px]">
          <span className="font-mono text-[12px] text-fg phone:text-[13.5px]">{container.display}</span> {reason.text}
          {reason.file ? <> <span className="font-mono text-[12px] text-fg phone:text-[13.5px]">{reason.file}</span></> : null}
          {folder.addable ? (
            // The default's question, not what Frizz "would" do: that read as if adding the folder still merged it
            // into the container.
            <>. Add <span className="font-mono text-[12px] text-fg phone:text-[13.5px]">{folder.name}</span> as its own project?</>
          ) : ", so Frizz treats everything in it as one project."}
        </p>
        {error ? <p className="m-0 text-[11.5px] text-danger phone:text-[13.5px]">{error}</p> : null}
      </div>
    </Dialog>
    {/* The container can itself sit inside another project, and adding it asks again. */}
    <SheetPresence>{add.inside ? <InsideProjectDialog inside={add.inside} onClose={add.dismissInside} onAdded={onAdded} /> : null}</SheetPresence>
    </>
  )
}

// ON A PHONE THE DIALOG HANGS FROM THE TOP, not the middle. The on-screen keyboard shrinks only the visual
// viewport (lib/keyboardInset.ts), so a dialog centered in the layout viewport of a 390x844 phone had its
// field under the keyboard the field had just summoned.
const PHONE_FROM_TOP = "phone:left-3 phone:right-3 phone:top-[calc(env(safe-area-inset-top)+12px)] phone:w-auto phone:max-w-none phone:translate-x-0 phone:translate-y-0"
// Under a finger the footer's answers split it at 44px, the target ui/Dialog gives its ×.
const FOOTER_BUTTON = "flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] outline-none disabled:opacity-50 phone:min-h-[44px] phone:flex-1 phone:text-[15px] phone:leading-5"
const FOOTER_DEFAULT = "bg-accent-fill font-medium text-on-accent hover:brightness-110 focus-visible:ring-1 focus-visible:ring-focus-accent-60"

/**
 * BROWSE TO A PROJECT, DON'T TYPE IT. On a phone, and wherever else no native folder panel opens, this is how
 * a project is added (maintainer 2026-11-30, of the typed-path field it replaced: "typing out a full path is
 * not a good experience"). It opens on the repositories worth offering first (server folder-browse.ts
 * suggestFolders), with a row into the home folder; from there a tap on a folder goes into it, and a tap on
 * a repository adds it. The folder being shown can be added as it is, for a project that is not a repository.
 *
 * The field narrows whatever is listed. A path typed into it (lib/folderBrowse.ts isPathQuery) lists the
 * folder it names and narrows that by the part after the last separator, so a path is still the quick way
 * for whoever knows it. What Enter does is lib/folderBrowse.ts folderSubmit.
 *
 * Drawn two ways from this one state: the dialog (FolderBrowserDialog), and on a phone, inside the Projects
 * list itself (InlineFolderBrowser), where the tab bar stays live under it.
 */
function useFolderBrowser(onClose: () => void) {
  // Every open starts afresh, on the suggestions with the field empty, however the last one was closed. It
  // reopened where it was left for a day (2026-12-01), and a browser left deep in a folder then had no quick
  // way back to the top: closing it is how to start over (2026-12-02).
  const [query, setQuery] = useState("")
  // The folders gone into, newest last; empty is the suggestions. Back pops one.
  const [trail, setTrail] = useState<Step[]>([])
  const field = useRef<HTMLInputElement>(null)
  const add = useAddFolder(onClose)
  const focusField = (options?: FocusOptions) => field.current?.focus(options)

  const pathMode = isPathQuery(query)
  const typed = pathMode ? splitPathQuery(query) : null
  const filter = (typed ? typed.name : query).trim().toLowerCase()

  const suggestions = useQuery({
    queryKey: ["projectFolderSuggestions"],
    queryFn: () => rpc.projectFolderSuggestions(),
    // Asked afresh at every open and never drawn from a cache: a cached list redrawn in a new order when the
    // fresh one lands moves a row out from under a finger.
    gcTime: 0,
    retry: false,
  })
  // With nothing to suggest, or no answer, the browser opens on the home folder instead.
  const location = typed?.folder ?? trail.at(-1)?.path ?? (suggestions.isError || suggestions.data?.length === 0 ? "~" : null)
  const listing = useQuery({
    queryKey: ["projectFolders", location, ""],
    queryFn: () => rpc.projectFolders({ path: location ?? undefined }),
    enabled: location !== null,
    // Typing a path asks for a new folder at every separator; the last one stays up until the next answers.
    // Not for a tap into a folder, where the last folder's rows would take a second tap meant for the next.
    placeholderData: pathMode ? keepPreviousData : undefined,
    retry: false,
  })
  // A folder too big for one listing is narrowed on the server, by the name typed.
  const narrowed = useQuery({
    queryKey: ["projectFolders", location, filter],
    queryFn: () => rpc.projectFolders({ path: location ?? undefined, match: filter }),
    enabled: location !== null && filter !== "" && listing.data?.truncated === true && !listing.isPlaceholderData,
    placeholderData: keepPreviousData,
    retry: false,
  })

  const placeholder = listing.isPlaceholderData
  const shown = location === null ? null : ((filter && listing.data?.truncated ? narrowed.data : null) ?? listing.data)
  const matches = (row: FolderRow) => {
    const name = row.name.toLowerCase()
    return !filter || (pathMode ? name.startsWith(filter) : name.includes(filter))
  }
  const rows = (location === null ? (suggestions.data ?? []) : (shown?.rows ?? [])).filter(matches)
  const listingError = location === null ? null : errorText(listing.error)
  const error = errorText(add.error) ?? listingError
  // A big folder searched on the server, before its answer: the rows the last answer or the first listing
  // leaves are drawn meanwhile, and an empty list there is not yet "nothing matches".
  const narrowing = location !== null && filter !== "" && listing.data?.truncated === true && (narrowed.isPending || narrowed.isPlaceholderData)
  // Still on its way: the suggestions, a folder stepped into, and a typed path's folder or a search that has
  // nothing to draw meanwhile. A typed path's last folder stays up while it has rows the next may keep.
  const waiting = location === null ? suggestions.isPending : listing.isPending || ((placeholder || narrowing) && !listingError)
  const loading = location === null ? suggestions.isPending : listing.isPending || (waiting && rows.length === 0)
  // NOTHING TO SHOW, said rather than left blank: a folder with no folders in it, or a search none match.
  // Only on an answer that is the folder's own, so it never flashes up before the rows do.
  const empty = !waiting && !listingError && rows.length === 0
    ? filter ? `No folders match “${(typed ? typed.name : query).trim()}”` : location === null ? null : "No folders in here"
    : null
  // The path an add is out for, so the spinner goes on what was pressed (a row, or the folder's own add).
  const adding = add.isPending ? (add.variables?.path ?? null) : null

  const choose = (row: FolderRow) => {
    if (add.isPending) return
    if (row.repo || row.project) return add.mutate({ path: row.path })
    if (pathMode) setQuery(`${row.display}/`)
    else {
      setTrail((trail) => [...trail, { path: row.path, display: row.display }])
      setQuery("")
    }
  }
  // Back undoes the last step into a folder, and is there from the moment of the step: while the folder
  // loads, and when it cannot be read, which before left no way out of it but closing the browser. A path
  // typed in, or the home folder opened because there was nothing to suggest, has no step to undo, so back
  // there is up.
  const up = shown?.parentDisplay ?? null
  const back = pathMode
    ? up === null ? null : () => setQuery(up === "/" ? "/" : `${up}/`)
    : trail.length > 0
      ? () => {
        setTrail((trail) => trail.slice(0, -1))
        setQuery("")
      }
      : !shown || shown.parent === null ? null : () => setTrail([{ path: shown.parent!, display: shown.parentDisplay ?? shown.parent! }])
  const backLabel = pathMode ? shown?.display : (shown?.display ?? trail.at(-1)?.display)
  // A step into a folder starts at its top, not at the scroll the last folder was left at, and an add that
  // failed in the last one is not this one's error.
  const form = useRef<HTMLFormElement>(null)
  const { reset } = add
  useEffect(() => {
    // A block, not an arrow's value: Chrome's scrollTo now returns a promise, and React reads an effect's
    // return as its cleanup.
    form.current?.parentElement?.scrollTo({ top: 0 })
    reset()
  }, [location, reset])
  // What Add registers is the folder shown, so that is the name it carries: inside `~/code/app/packages` it
  // reads "Add packages", and the server asks before adding a folder inside a project (InsideProjectDialog).
  // Home and the root offer none (addsAProject).
  const addShown = shown && !listingError && !placeholder && addsAProject(shown)
    ? { label: shown.adds.project ? `Open ${shown.adds.name}` : `Add ${shown.adds.name}`, path: shown.adds.path, run: () => {
        // The phone's add row stays at full strength, spinning, through its own add, so a second tap lands.
        if (!add.isPending) add.mutate({ path: shown.adds.path })
      } }
    : null
  // Where the folder's own add will stand, kept while the folder loads, so stepping into one does not take
  // the footer away and put it back a moment later. Not for a folder that will not have one.
  const addSlot = location !== null && !listingError && (shown && !placeholder ? addsAProject(shown) : mayAddAProject(typed?.folder ?? trail.at(-1)?.display ?? "~"))
  // The spinner goes on the row whose add is out; anything else (the folder's add, a typed path) on the add.
  const addingRow = adding !== null && rows.some((row) => row.path === adding)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (add.isPending) return
    const action = folderSubmit({ query, rows, shown, placeholder })
    if (action?.kind === "choose") choose(action.row)
    else if (action?.kind === "add") add.mutate({ path: action.path })
  }
  // The ask, when an add answered with one. Adding from it closes the browser, as any add does.
  const ask = <SheetPresence>{add.inside ? <InsideProjectDialog inside={add.inside} onClose={add.dismissInside} onAdded={() => { add.dismissInside(); onClose() }} /> : null}</SheetPresence>
  return {
    query, setQuery, field, focusField, form, add, adding, addingRow, error, loading, empty, rows, location, filter, shown, back, backLabel, choose, addShown, addSlot, submit, ask,
    browseHome: () => setTrail([{ path: "~", display: "~" }]),
  }
}

/** A folder stepped into: what is asked for, and what the way back reads until its listing is back. */
type Step = { path: string; display: string }

type FolderBrowser = ReturnType<typeof useFolderBrowser>

/**
 * The field, and the rows under it: the browser's body, in the dialog and in the phone list alike. `inline`
 * is the list's: rows on its 18px inset, and the folder shown added from a row at the top of the listing,
 * where the dialog has a footer.
 *
 * Inline, everything above the folders sticks at `stickyTop` (the field, the way back and the add row), so
 * only the folders scroll under it, as they do in the dialog's own box (2026-12-01).
 */
function FolderBrowserBody({ b, formId, inline, stickyTop }: { b: FolderBrowser; formId?: string; inline?: boolean; stickyTop?: string }) {
  const inset = inline ? "px-[18px]" : "px-4"
  const field = (
    <>
      {/* A path, not prose: no capital on the first letter, no "correction" of a folder name, no
          squiggle. 16px on a phone, because iOS zooms the page into any field set smaller and leaves
          it zoomed after the dialog closes. There, half a pixel more padding below than above: with even
          padding its placeholder's capitals sat 0.5px low in the box (ink-align, 2026-11-30). */}
      <input
        ref={b.field}
        value={b.query}
        onChange={(event) => b.setQuery(event.target.value)}
        placeholder="Search, or type a path"
        aria-label="Folder"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        enterKeyHint="go"
        className={`w-full rounded-md border bg-bg px-2.5 py-1.5 text-[12.5px] text-fg outline-none placeholder:text-muted-50 focus-visible:ring-1 focus-visible:ring-focus-ink-60 phone:min-h-[44px] phone:pb-[6.5px] phone:pt-[5.5px] phone:text-[16px] ${
          b.error ? "border-danger-fill/60" : "border-border-strong"
        }`}
      />
      {/* A path can be longer than the field is wide, and it has no spaces to wrap at. */}
      {b.error ? <p className="mb-0 mt-1.5 text-[11.5px] text-danger [overflow-wrap:anywhere] phone:text-[13.5px]">{b.error}</p> : null}
    </>
  )
  const nav = (
    <>
      {b.location === null ? (
        b.filter ? null : (
          <FolderButton inset={inset} data-folder-browse icon={<Folder size={15} />} trailing={<ChevronRight size={15} />} disabled={b.add.isPending} onClick={b.browseHome}>
            Browse folders
          </FolderButton>
        )
      ) : b.back && b.backLabel ? (
        <FolderButton inset={inset} data-folder-back icon={<ChevronLeft size={15} />} disabled={b.add.isPending} onClick={b.back}>
          <span className="font-mono text-[12px] text-muted phone:text-[14px]">{b.backLabel}</span>
        </FolderButton>
      ) : null}
      {inline && b.addSlot ? (
        // Held in place, unseen, until the folder is back and says what it adds (useFolderBrowser addSlot).
        <FolderButton
          inset={inset}
          data-folder-add
          icon={b.add.isPending && !b.addingRow ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} className="text-accent" />}
          disabled={!b.addShown || (b.add.isPending && b.addingRow)}
          aria-busy={b.add.isPending && !b.addingRow}
          aria-hidden={!b.addShown}
          tabIndex={b.addShown ? undefined : -1}
          style={b.addShown ? undefined : { visibility: "hidden" }}
          onClick={b.addShown?.run}
        >
          <span className="font-medium text-accent">{b.addShown?.label ?? " "}</span>
        </FolderButton>
      ) : null}
    </>
  )
  const rows = (
    <>
      {b.loading ? (
        // The rows' placeholders, which fade in only once a wait has gone on long enough to see (Skeleton.tsx): a
        // folder on this machine lists in a few milliseconds, and a ring drawn at once flashed at every step.
        <FolderRowsSkeleton inset={inset} sub={b.location === null} />
      ) : (
        b.rows.map((row) => {
          const adding = b.adding === row.path
          return (
            <FolderButton
              key={row.path}
              inset={inset}
              data-folder-row={row.name}
              icon={row.repo ? <FolderGit2 size={15} /> : <Folder size={15} />}
              trailing={adding ? <Loader2 size={15} className="animate-spin" /> : row.project ? <Check size={15} /> : row.repo ? <Plus size={15} className="text-accent" /> : <ChevronRight size={15} />}
              sub={b.location === null ? row.where : undefined}
              // The row whose add is out stays at full strength, spinning, while the rest dim.
              disabled={b.add.isPending && !adding}
              aria-busy={adding}
              onClick={() => b.choose(row)}
            >
              {row.name}
            </FolderButton>
          )
        })
      )}
      {b.empty ? <p data-folder-empty className={`m-0 ${inset} py-3 text-[12.5px] text-muted [overflow-wrap:anywhere] phone:text-[14px]`}>{b.empty}</p> : null}
      {b.shown?.truncated && !b.filter ? <p className={`m-0 ${inset} py-2 text-[11.5px] text-muted phone:text-[13px]`}>Type a name to find the rest</p> : null}
    </>
  )
  if (inline) {
    return (
      <form ref={b.form} onSubmit={b.submit} style={{ scrollMarginTop: stickyTop }}>
        {/* The page's own fill, solid, and a hairline. Not the 92% under a blur the phone's Working section
            headers had (MobileBoard, until 2026-12-02; its switch is solid too now): over a block this tall,
            the folder names passing under it read through as ghost text (2026-12-01). */}
        <div
          data-folder-browser-head
          className="sticky z-10 border-b border-border/70 bg-bg"
          style={{ top: stickyTop }}
        >
          <div className={`${inset} pb-2.5 pt-1`}>{field}</div>
          {nav}
        </div>
        <div className="pb-1" data-folder-list>{rows}</div>
      </form>
    )
  }
  return (
    <form ref={b.form} id={formId} onSubmit={b.submit}>
      <div className={`sticky top-0 z-[1] border-b border-border bg-panel ${inset} py-2.5`}>{field}</div>
      <div className="py-1" data-folder-list>
        {nav}
        {rows}
      </div>
    </form>
  )
}

function FolderBrowserDialog({ onClose }: { onClose: () => void }) {
  const b = useFolderBrowser(onClose)
  const formId = useId()
  const touch = touchScreen()
  const visibleHeight = useVisibleHeight(touch)
  return (
    <>
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !b.add.isPending) onClose() }}
      title="Add a project"
      className={`h-[min(440px,82vh)] w-[460px] max-w-[90vw] ${PHONE_FROM_TOP} phone:h-[calc(100dvh-env(safe-area-inset-top)-24px)]`}
      // A phone's dialog fills what the keyboard leaves, so the field and the rows under it stay above it.
      style={touch && visibleHeight ? { height: `calc(${visibleHeight}px - env(safe-area-inset-top) - 24px)` } : undefined}
      // The field on a computer, where typing is the quick way. Not under a finger: its keyboard would
      // cover the rows a tap is the quick way through.
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        if (!touch) b.focusField()
      }}
      footer={
        b.addSlot ? (
          // Held in place, unseen, until the folder is back and says what it adds (useFolderBrowser addSlot).
          <button
            type="button"
            data-dialog-default
            disabled={!b.addShown || b.add.isPending}
            aria-hidden={!b.addShown}
            tabIndex={b.addShown ? undefined : -1}
            onClick={b.addShown?.run}
            className={`${FOOTER_BUTTON} ${FOOTER_DEFAULT} min-w-0 ${b.addShown ? "" : "invisible"}`}
          >
            {b.add.isPending && !b.addingRow && <Loader2 size={12} className="shrink-0 animate-spin" />}
            <span className="truncate">{b.addShown?.label ?? " "}</span>
          </button>
        ) : undefined
      }
    >
      <FolderBrowserBody b={b} formId={formId} />
    </Dialog>
    {b.ask}
    </>
  )
}

/**
 * THE FOLDER BROWSER IN THE PHONE'S PROJECTS LIST, in place of the projects while it is open
 * (MobileProjectRows): no dialog over the page, so the tab bar under it stays live and going to another tab
 * needs nothing closed first (2026-12-01). The add row above it is the way out, and Escape.
 *
 * The field waits for a tap under a finger, as in the dialog: its keyboard would cover the rows. A mouse (a
 * phone-sized window on the Frizz machine, whose panel was refused) gets it focused.
 */
export function InlineFolderBrowser({ onClose, stickyTop }: { onClose: () => void; stickyTop: string }) {
  const b = useFolderBrowser(onClose)
  const { focusField, form, location } = b
  const focusOnce = useRef(focusField)
  useEffect(() => {
    if (!touchScreen()) focusOnce.current({ preventScroll: true })
  }, [])
  // A step into a folder shows it from its first row. The folders scroll with the page here, not in a box
  // of their own as in the dialog, so a step taken from far down a long folder would land mid-way through
  // the next: when the head is stuck, the page comes back to where the browser's top meets it.
  const stepped = useRef(false)
  useEffect(() => {
    if (!stepped.current) {
      stepped.current = true
      return
    }
    const el = form.current
    if (el && el.getBoundingClientRect().top < parseFloat(getComputedStyle(el).scrollMarginTop)) el.scrollIntoView({ block: "start" })
  }, [form, location])
  return (
    <div
      data-inline-folder-browser
      onKeyDown={(event) => {
        if (event.key === "Escape" && !b.add.isPending) {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <FolderBrowserBody b={b} inline stickyTop={stickyTop} />
      {b.ask}
    </div>
  )
}

/** One row of the browser: a folder, the way back, or the way into the home folder. */
/** The folder names' widths down the placeholder. */
const FOLDER_SKELETON_WIDTHS = ["38%", "52%", "31%", "45%", "27%", "41%"]
/** And their locations' widths, on a suggestion's second line. */
const FOLDER_SKELETON_SUBS = ["58%", "49%", "63%", "46%", "55%", "51%"]

/** A folder list on its way: FolderButton's rows, each its icon and its name's line, fading toward the end.
 *  `sub` draws the second line the suggestions' rows carry (where each folder is), as FolderButton does. */
function FolderRowsSkeleton({ inset, sub }: { inset: string; sub: boolean }) {
  const reveal = useSkeletonReveal("Loading folders")
  return (
    <div role="status" aria-label="Loading folders" data-folder-loading className="skeleton-reveal [mask-image:linear-gradient(to_bottom,black_50%,transparent)]" style={reveal}>
      {FOLDER_SKELETON_WIDTHS.map((width, i) => (
        // FolderButton's box and type, so a row is as tall as the one that replaces it at either size.
        <div key={i} className={`flex w-full items-center gap-2.5 ${inset} py-1.5 text-[13px] phone:min-h-[48px] phone:text-[15px]`}>
          <Bone className={`size-[15px] shrink-0 rounded-[3px] ${sub ? "" : "translate-y-[0.04em]"}`} />
          <span className="min-w-0 flex-1">
            <span className="flex h-[1lh] items-center"><Bone className="h-2.5 rounded-full" style={{ width }} /></span>
            {sub ? <span className="flex h-[1lh] items-center text-[11.5px] phone:text-[13px]"><Bone className="h-2 rounded-full" style={{ width: FOLDER_SKELETON_SUBS[i] }} /></span> : null}
          </span>
        </div>
      ))}
    </div>
  )
}

function FolderButton({
  icon,
  trailing,
  sub,
  inset = "px-4",
  children,
  ...button
}: {
  icon: ReactNode
  trailing?: ReactNode
  sub?: string
  /** The row's side padding: the dialog's 16px, or the phone list's 18px. */
  inset?: string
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
      className={`flex w-full items-center gap-2.5 ${inset} py-1.5 text-left text-[13px] text-fg outline-none transition-colors hover:bg-panel-2 focus-visible:bg-panel-2 disabled:opacity-50 phone:min-h-[48px] phone:text-[15px]`}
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

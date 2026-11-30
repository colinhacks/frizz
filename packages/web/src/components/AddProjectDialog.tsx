import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { useId, useRef, useState, type ReactNode } from "react"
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
  /** The typed-path dialog while it is open, else null. Rendered beside the control. */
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
 * `unavailable` at once (router `pickerOnAnotherScreen`) and gets this dialog with the reason. A panel that
 * fails or throws opens the dialog too.
 *
 * A FINGER GETS THE DIALOG STRAIGHT AWAY. The one caller the server cannot place is an SSH port-forward,
 * loopback at both ends, and from a phone it opened the panel on the Mac's screen while the phone waited up
 * to five minutes (server directory-picker.ts PICKER_TIMEOUT_MS), and a pick made at the Mac after a path was
 * typed added a second project. A touch screen is never the Frizz machine, so it skips the picker.
 *
 * `proposed` is a folder the launcher asked about (`?add=`): the dialog opens on it.
 */
export function useAddProject({ proposed }: { proposed?: string } = {}): AddProject | null {
  const readAndAnswerHost = useReadAndAnswerHost()
  const [fallback, setFallback] = useState<{ reason?: string } | null>(proposed ? {} : null)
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
      } else if (result.kind === "unavailable") setFallback({ reason: result.reason })
    },
    // A picker that throws is still a machine without a working picker.
    onError: (error) => setFallback({ reason: error instanceof Error ? error.message : String(error) }),
  })
  if (readAndAnswerHost) return null
  return {
    choosing: pick.isPending,
    start: () => {
      if (pick.isPending) return
      if (touchScreen()) setFallback({})
      else pick.mutate()
    },
    warm: () => {
      if (!touchScreen()) warmProjectPicker()
    },
    dialog: fallback ? <AddProjectDialog reason={fallback.reason} proposed={proposed} onClose={() => setFallback(null)} /> : null,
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
 * ADD A PROJECT BY TYPING ITS FOLDER. The fallback on a computer, not the front door: it opens when the
 * machine has no folder picker, when the picker failed and said why, when the page is on another machine
 * than the picker would open on (server router `pickerOnAnotherScreen`), or when the launcher proposes a
 * folder. On a touch screen it is the front door (useAddProject).
 *
 * A ui/Dialog, so its × is the way out and the footer holds only the answers: Add, and for a folder the
 * launcher proposed, Not now (lib/dialogFooter.guard.test.ts). It drew its own panel with a Cancel until
 * 2026-11-30.
 */
export function AddProjectDialog({
  reason,
  proposed,
  onClose,
}: {
  reason?: string
  /** A directory `frizz` was just run in. Pre-filled, never pre-registered. */
  proposed?: string
  onClose: () => void
}) {
  const [path, setPath] = useState(proposed ?? "")
  const formId = useId()
  const field = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const add = useMutation({
    mutationFn: (input: string) => rpc.projectAdd({ path: input }),
    onSuccess: (project) => {
      void queryClient.invalidateQueries({ queryKey: ["projectsList"] })
      // Adding a project is only ever a step towards opening it. `navigate`, not location.assign:
      // the rail is already showing and must not be torn down to open what was just added.
      navigate(projectHref(project.slug))
      // The grid goes with the navigation and takes this with it. The rail stays, so it is told.
      onClose()
    },
  })
  const error = add.error instanceof Error ? add.error.message : add.error ? String(add.error) : null
  // Under a finger both answers split the footer at 44px, the target ui/Dialog gives its ×.
  const button = "rounded-md px-3 py-1.5 text-[12.5px] outline-none disabled:opacity-50 phone:min-h-[44px] phone:flex-1 phone:text-[15px]"

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !add.isPending) onClose() }}
      title={proposed ? "Add this folder as a project?" : "Add a project"}
      // ON A PHONE IT HANGS FROM THE TOP, not the middle. The on-screen keyboard shrinks only the visual
      // viewport (lib/keyboardInset.ts), so a dialog centered in the layout viewport of a 390x844 phone had
      // its field and buttons under the keyboard the field had just summoned. From the top, the whole
      // dialog sits above a ~380px keyboard, and iOS has nothing to pan.
      className="w-[460px] max-w-[90vw] phone:left-3 phone:right-3 phone:top-[calc(env(safe-area-inset-top)+12px)] phone:w-auto phone:max-w-none phone:translate-x-0 phone:translate-y-0"
      // The field, so typing starts at once: Radix would focus the header's × otherwise.
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        field.current?.focus()
      }}
      footer={
        <>
          {proposed ? (
            <button
              type="button"
              onClick={onClose}
              disabled={add.isPending}
              className={`${button} button-outline text-fg/80 transition-colors hover:bg-panel-2 hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60`}
            >
              Not now
            </button>
          ) : null}
          <button
            type="submit"
            form={formId}
            data-dialog-default
            disabled={add.isPending || path.trim().length === 0}
            className={`${button} flex items-center justify-center gap-1.5 border border-accent-fill bg-accent-fill font-medium text-on-accent hover:brightness-110 focus-visible:ring-1 focus-visible:ring-focus-accent-60`}
          >
            {add.isPending && <Loader2 size={12} className="animate-spin" />}
            {proposed ? "Add it" : "Add project"}
          </button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault()
          if (!add.isPending && path.trim().length > 0) add.mutate(path)
        }}
        className="flex flex-col gap-3 p-4"
      >
        <p className="m-0 text-[12.5px] leading-relaxed text-muted phone:text-[14px]">
          {proposed
            ? "You ran Frizz here and it is not a project yet. Nothing has been written — adding it is what creates its board."
            : reason
              ? `${reason}. Paste the folder instead — Frizz walks up to the repository root, the same way it does when you run it in a terminal.`
              : "Paste the folder you want a board for. Frizz walks up to the repository root, the same way it does when you run it in a terminal."}
        </p>
        <div>
          {/* A path, not prose: no capital on the first letter, no "correction" of a folder name, no
              squiggle. 16px on a phone, because iOS zooms the page into any field set smaller and leaves
              it zoomed after the dialog closes. */}
          <input
            ref={field}
            value={path}
            onChange={(event) => setPath(event.target.value)}
            placeholder="~/code/my-project"
            aria-label="Folder"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            enterKeyHint="go"
            className={`w-full rounded-md border bg-bg px-2.5 py-2 font-mono text-[12px] text-fg outline-none placeholder:text-muted-50 focus-visible:ring-1 focus-visible:ring-focus-ink-60 phone:min-h-[44px] phone:text-[16px] ${
              error ? "border-danger-fill/60" : "border-border-strong"
            }`}
          />
          {error ? <p className="mb-0 mt-1.5 text-[11.5px] text-danger phone:text-[13.5px]">{error}</p> : null}
        </div>
      </form>
    </Dialog>
  )
}

import { useRef, useState } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import "./styles.css"
import { MobileBottomSheet, SHEET_BUTTON, SHEET_BUTTON_SOLID, SheetKeyboardFooter, SheetPageTitle } from "./components/MobileBottomSheet.tsx"
import { SheetPresence } from "./lib/sheetMotion.tsx"
import { focusInTap } from "./lib/focusInTap.ts"
import { useKeyboardInset } from "./lib/keyboardInset.ts"
import { Dialog } from "./components/ui/Dialog.tsx"

// One phone bottom sheet with its real motion (lib/sheetMotion.tsx): it rises, leaves inside
// <SheetPresence>, and closes on a swipe down. `?refuse` makes its owner refuse every close, as a comment
// sheet with unsaved text does. `data-requests` counts the closes the sheet asked for. Its list is long
// enough to scroll, and its first row closes it and focuses a field on the page in the same tap, as Take
// back to edit does (lib/focusInTap). Driven by components/sheetMotion.e2e.test.ts.

const refuse = new URLSearchParams(location.search).has("refuse")

function Fixture() {
  const [open, setOpen] = useState(false)
  const [requests, setRequests] = useState(0)
  const fieldRef = useRef<HTMLInputElement>(null)
  return (
    <div className="min-h-screen bg-bg p-4 text-fg" data-requests={requests}>
      <button type="button" data-open-sheet className="rounded border border-border-strong px-3 py-2" onClick={() => setOpen(true)}>
        Open
      </button>
      <input ref={fieldRef} data-page-field aria-label="Page field" className="ml-3 rounded border border-border px-2 py-1" />
      <SheetPresence>
        {open && (
          <MobileBottomSheet
            title="Fixture sheet"
            dataAttr="data-fixture-sheet"
            scrollKey="fixture"
            onRequestClose={() => {
              setRequests((n) => n + 1)
              if (refuse) return false
              setOpen(false)
            }}
          >
            <button
              type="button"
              data-close-and-focus
              className="block h-[52px] w-full px-[18px] text-left"
              onClick={() => {
                flushSync(() => setOpen(false))
                fieldRef.current?.focus()
              }}
            >
              Close and type on the page
            </button>
            {Array.from({ length: 30 }, (_, i) => (
              <button type="button" key={i} data-fixture-row={i} className="block h-[52px] w-full px-[18px] text-left">
                Row {i + 1}
              </button>
            ))}
          </MobileBottomSheet>
        )}
      </SheetPresence>
    </div>
  )
}

// `?pages`: a sheet that pages, as the push sheet does from its project list to a project: a short list
// whose rows step on to a taller page, and that page's ‹ back. `?pages=foot` gives both pages a button under them,
// as an approval's sheet has. Driven by sheetMotion.e2e.test.ts.
function PagesFixture() {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState<"list" | "detail">("list")
  return (
    <div className="min-h-screen bg-bg p-4 text-fg">
      <button type="button" data-open-sheet className="rounded border border-border-strong px-3 py-2" onClick={() => setOpen(true)}>
        Open
      </button>
      <SheetPresence>
        {open && (
          <MobileBottomSheet title="Paging sheet" dataAttr="data-fixture-sheet" scrollKey={page} onRequestClose={() => setOpen(false)}
            footer={new URLSearchParams(location.search).get("pages") === "foot" ? (
              <SheetKeyboardFooter><button type="button" data-fixture-act className={`${SHEET_BUTTON} ${SHEET_BUTTON_SOLID} flex-1`}>Allow</button></SheetKeyboardFooter>
            ) : undefined}
          >
            {page === "list" ? (
              <>
                {/* A spinner, as a push in flight draws: an animation that never ends, which the leaving copy keeps. */}
                <div className="flex items-center gap-2 px-[18px] pb-2 text-[18px] font-semibold">
                  Unpushed
                  <span data-fixture-spinner className="inline-block size-3 animate-spin rounded-full border-2 border-fg border-t-transparent" />
                </div>
                {["Acme", "Globex"].map((name) => (
                  <button type="button" key={name} data-fixture-step className="block h-[56px] w-full px-[18px] text-left" onClick={() => setPage("detail")}>
                    {name}
                  </button>
                ))}
              </>
            ) : (
              <>
                <SheetPageTitle back={() => setPage("list")}>Acme</SheetPageTitle>
                {Array.from({ length: 7 }, (_, i) => (
                  <div key={i} data-fixture-commit className="h-[62px] px-[18px] py-2">
                    Commit {i + 1}
                  </div>
                ))}
              </>
            )}
          </MobileBottomSheet>
        )}
      </SheetPresence>
    </div>
  )
}

// `?rename`: the thread's ⋯ sheet and its Rename (MobileThreadActionsSheet): a long list whose row steps to a
// short page, a field focused in the tap with Save pinned under it. Driven by sheetMotion.e2e.test.ts.
function RenameFixture() {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState<"list" | "rename">("list")
  const field = useRef<HTMLInputElement>(null)
  return (
    <div className="min-h-screen bg-bg p-4 text-fg">
      <button type="button" data-open-sheet className="rounded border border-border-strong px-3 py-2" onClick={() => setOpen(true)}>
        Open
      </button>
      <SheetPresence>
        {open && (
          <MobileBottomSheet title="Renaming sheet" dataAttr="data-fixture-sheet" scrollKey={page} onRequestClose={() => setOpen(false)}
            footer={page === "rename" ? <SheetKeyboardFooter><button type="button" data-fixture-act className={`${SHEET_BUTTON} ${SHEET_BUTTON_SOLID} flex-1`}>Save</button></SheetKeyboardFooter> : undefined}
          >
            {page === "list" ? Array.from({ length: 9 }, (_, i) => (
              <button type="button" key={i} data-fixture-step className="block h-[52px] w-full px-[18px] text-left" onClick={() => focusInTap(() => field.current, { commit: () => setPage("rename"), select: true })}>
                Rename {i + 1}
              </button>
            )) : (
              <>
                <SheetPageTitle back={() => setPage("list")}>Rename</SheetPageTitle>
                <div className="px-[18px]">
                  <input ref={field} data-fixture-field aria-label="Thread title" defaultValue="Acme" className="h-11 w-full rounded-lg border border-border bg-bg px-3 text-[16px]" />
                </div>
              </>
            )}
          </MobileBottomSheet>
        )}
      </SheetPresence>
    </div>
  )
}

// `?frame`: a page framed on the phone with its own field, over a bar that rides the keyboard (PageFeedbackPage).
// Driven by sheetMotion.e2e.test.ts.
function FrameFixture() {
  const root = useRef<HTMLDivElement>(null)
  const inset = useKeyboardInset(root, true)
  return (
    <div ref={root} className="fixed inset-0 flex flex-col bg-bg text-fg" style={{ paddingBottom: inset }}>
      <iframe title="Framed page" className="min-h-0 flex-1" srcDoc="<input aria-label='Name'>" />
      <div data-fixture-act className="h-11 shrink-0 border-t border-border px-4 leading-[44px]">Comment</div>
    </div>
  )
}

// `?dialog`: the desktop's paging dialog (ui/Dialog with `scrollKey` and `onBack`), as a project's settings
// page from their list to the icon's: the pages cross while the dialog glides to the new page's height.
function DialogPagesFixture() {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState<"list" | "detail">("list")
  return (
    <div className="min-h-screen bg-bg p-4 text-fg">
      <button type="button" data-open-dialog className="rounded border border-border-strong px-3 py-2" onClick={() => setOpen(true)}>
        Open
      </button>
      <SheetPresence>
        {open && (
          <Dialog open onOpenChange={setOpen} title={page === "list" ? "Settings" : "Icon"} scrollKey={page} onBack={page === "detail" ? () => setPage("list") : undefined} className="w-[440px] max-h-[82vh]">
            {page === "list" ? (
              <button type="button" data-fixture-step className="block h-[44px] w-full px-4 text-left" onClick={() => setPage("detail")}>
                Icon
              </button>
            ) : (
              Array.from({ length: 6 }, (_, i) => (
                <div key={i} data-fixture-icon className="h-[44px] px-4 py-3">
                  Icon {i + 1}
                </div>
              ))
            )}
          </Dialog>
        )}
      </SheetPresence>
    </div>
  )
}

// `?swap`: a flow that draws a DIFFERENT dialog for each step, as Schedules (list, then form) or a project's
// settings and then its notes folder do, swapped in one <SheetPresence>: the form grows out of the list.
function DialogSwapFixture() {
  const [view, setView] = useState<"closed" | "list" | "form">("closed")
  return (
    <div className="min-h-screen bg-bg p-4 text-fg">
      <button type="button" data-open-dialog className="rounded border border-border-strong px-3 py-2" onClick={() => setView("list")}>
        Open
      </button>
      {/* A component per step, as the real flows have: React swaps one dialog for the other rather than updating one. */}
      <SheetPresence>
        {view === "list" ? <SwapList close={() => setView("closed")} next={() => setView("form")} /> : view === "form" ? <SwapForm close={() => setView("closed")} back={() => setView("list")} /> : null}
      </SheetPresence>
    </div>
  )
}

function SwapList({ close, next }: { close: () => void; next: () => void }) {
  return (
    <Dialog open onOpenChange={close} title="Schedules" className="w-[440px] max-h-[82vh]">
      <button type="button" data-fixture-step className="block h-[44px] w-full px-4 text-left" onClick={next}>
        New schedule
      </button>
      {/* `&long`: a list that scrolls, so the copy that leaves must leave from where it was read. */}
      {new URLSearchParams(location.search).has("long")
        ? Array.from({ length: 30 }, (_, i) => (
            <div key={i} data-fixture-schedule className="h-[44px] px-4 py-3">
              Schedule {i + 1}
            </div>
          ))
        : null}
    </Dialog>
  )
}

function SwapForm({ close, back }: { close: () => void; back: () => void }) {
  return (
    <Dialog open onOpenChange={close} title="New schedule" onBack={back} className="w-[640px] max-h-[82vh]">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} data-fixture-field className="h-[44px] px-4 py-3">
          Field {i + 1}
        </div>
      ))}
    </Dialog>
  )
}

const mode = new URLSearchParams(location.search)
createRoot(document.getElementById("root")!).render(mode.has("pages") ? <PagesFixture /> : mode.has("rename") ? <RenameFixture /> : mode.has("frame") ? <FrameFixture /> : mode.has("dialog") ? <DialogPagesFixture /> : mode.has("swap") ? <DialogSwapFixture /> : <Fixture />)

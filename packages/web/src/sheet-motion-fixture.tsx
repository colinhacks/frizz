import { useRef, useState } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import "./styles.css"
import { MobileBottomSheet } from "./components/MobileBottomSheet.tsx"
import { SheetPresence } from "./lib/sheetMotion.tsx"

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

createRoot(document.getElementById("root")!).render(<Fixture />)

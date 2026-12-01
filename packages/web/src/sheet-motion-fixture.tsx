import { useState } from "react"
import { createRoot } from "react-dom/client"
import "./styles.css"
import { MobileBottomSheet } from "./components/MobileBottomSheet.tsx"
import { SheetPresence } from "./lib/sheetMotion.tsx"

// One phone bottom sheet with its real motion (lib/sheetMotion.tsx): it rises, leaves inside
// <SheetPresence>, and closes on a swipe down. `?refuse` makes its owner refuse every close, as a comment
// sheet with unsaved text does. `data-requests` counts the closes the sheet asked for. Driven by
// components/sheetMotion.e2e.test.ts.

const refuse = new URLSearchParams(location.search).has("refuse")

function Fixture() {
  const [open, setOpen] = useState(false)
  const [requests, setRequests] = useState(0)
  return (
    <div className="min-h-screen bg-bg p-4 text-fg" data-requests={requests}>
      <button type="button" data-open-sheet className="rounded border border-border-strong px-3 py-2" onClick={() => setOpen(true)}>
        Open
      </button>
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
            {Array.from({ length: 6 }, (_, i) => (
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

import * as RadixDialog from "@radix-ui/react-dialog"
import { createRoot } from "react-dom/client"
import { useEdgeSwipePassThrough } from "./lib/edgeSwipe.ts"
import "./styles.css"

// A phone's full-screen modal, as the thread drawer draws one: a modal Radix dialog, whose overlay holds
// react-remove-scroll's lock, over a transcript that scrolls only up and down. Its top band is a stage
// that claims every drag, as the lightbox's does. `?off` leaves the edge-swipe pass-through unmounted, so
// the e2e test can show the lock cancelling the swipe without it (edgeSwipe.e2e.test.ts).
const passThrough = !new URLSearchParams(location.search).has("off")

function PassThrough() {
  useEdgeSwipePassThrough()
  return null
}

function Fixture() {
  return (
    <>
      {passThrough && <PassThrough />}
      <RadixDialog.Root open modal>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fixed inset-0 bg-black/40" />
          <RadixDialog.Content aria-describedby={undefined} className="fixed inset-0 flex flex-col bg-bg" data-edge-swipe-ready>
            <RadixDialog.Title className="sr-only">Edge swipe fixture</RadixDialog.Title>
            <div data-stage className="h-[200px] shrink-0 bg-panel" style={{ touchAction: "none" }} />
            <div data-scroller className="min-h-0 flex-1 overflow-y-auto">
              {Array.from({ length: 60 }, (_, i) => (
                <p key={i} className="px-4 py-2 text-fg">Transcript line {i + 1}</p>
              ))}
            </div>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    </>
  )
}

createRoot(document.getElementById("root")!).render(<Fixture />)

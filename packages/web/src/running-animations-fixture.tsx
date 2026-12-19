import { useEffect, useState, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { BoxSpinner } from "./components/BoxSpinner.tsx"
import { TileBadge } from "./components/ProjectGrid.tsx"
import { RailBadge } from "./components/ProjectRail.tsx"
import { TRANSCRIPT_META_LABEL_CLASS } from "./lib/transcriptMetaLabels.ts"
import { ShimmerText } from "./components/ShimmerText.tsx"
import "./styles.css"

// RUNNING-ANIMATIONS FIXTURE — every mark the app animates for as long as something runs: the rail's box
// spinner (a row's, a sub-agent row's, and one framing a mark), the project rail's rings round a badge and
// alone, the home screen tile's ring, and the working shimmer at the tail of a live transcript. Nothing
// else on the page moves, so runningAnimations.e2e.test.ts can ask the browser what keeping them running
// costs the main thread, and whether each one moves. `?theme=light` draws the light theme; `data-shot` names
// each group for a crop, and `data-mark` each mark, so a test can say which one stood still. A spinner, a
// rail ring and a tile ring mount LATE_MS after the rest, to show a late one joins the others' lap.

const params = new URLSearchParams(location.search)
document.documentElement.dataset.theme = params.get("theme") === "light" ? "light" : "dark"

function Shimmer({ label, mark }: { label: string; mark: string }) {
  return (
    <span data-mark={mark} className={`flex min-w-0 items-baseline gap-1.5 ${TRANSCRIPT_META_LABEL_CLASS}`}>
      <ShimmerText className="min-w-0 truncate" text={label} />
    </span>
  )
}

/** One mark, with room round it for whatever it draws past its own box (a corner badge's ring). */
function Mark({ name, children }: { name: string; children: ReactNode }) {
  return <span data-mark={name} className="inline-flex p-2">{children}</span>
}

/** Draws its marks only LATE_MS after the page's: a spinner that starts while others already turn. */
const LATE_MS = 370
function Late({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), LATE_MS)
    return () => clearTimeout(timer)
  }, [])
  return shown ? children : null
}

function Fixture() {
  return (
    <div className="flex min-h-screen flex-col items-start gap-6 bg-bg p-6 text-fg">
      <div data-shot="spinners" className="flex items-center gap-2">
        <Mark name="spinner"><BoxSpinner /></Mark>
        <Mark name="sub-agent spinner"><BoxSpinner size={12} /></Mark>
        <Mark name="spinner round a mark"><BoxSpinner><span aria-hidden className="frizz-rail-dot" /></BoxSpinner></Mark>
        <Late><Mark name="spinner mounted later"><BoxSpinner /></Mark></Late>
      </div>
      <div data-shot="rail-rings" className="flex items-center gap-2">
        <Mark name="rail ring, one digit"><RailBadge queued={3} running={1} /></Mark>
        <Mark name="rail ring, two digits"><RailBadge queued={12} running={2} /></Mark>
        <Mark name="rail lone ring"><RailBadge queued={0} running={1} /></Mark>
        <Mark name="rail ring on a square">
          <span className="relative block size-9 rounded-[10px] bg-panel-2">
            <RailBadge queued={4} running={1} corner />
          </span>
        </Mark>
        <Late><Mark name="rail ring mounted later"><RailBadge queued={5} running={1} /></Mark></Late>
        <Mark name="rail lone ring on a square">
          <span className="relative block size-9 rounded-[10px] bg-panel-2">
            <RailBadge queued={0} running={1} corner />
          </span>
        </Mark>
      </div>
      <div data-shot="tile-rings" className="flex items-center gap-4">
        <Mark name="tile ring, one digit">
          <span className="relative block size-12 rounded-xl bg-panel-2">
            <TileBadge queued={1} running={1} />
          </span>
        </Mark>
        <Mark name="tile ring, two digits">
          <span className="relative block size-12 rounded-xl bg-panel-2">
            <TileBadge queued={9} running={3} />
          </span>
        </Mark>
        <Late>
          <Mark name="tile ring mounted later">
            <span className="relative block size-12 rounded-xl bg-panel-2">
              <TileBadge queued={2} running={1} />
            </span>
          </Mark>
        </Late>
      </div>
      <div data-shot="shimmer" className="flex w-[260px] flex-col gap-2 p-1">
        <Shimmer mark="shimmer, short" label="Thinking…" />
        <Shimmer mark="shimmer, truncated" label="Reading packages/server/src/router.ts and two more files" />
      </div>
    </div>
  )
}

createRoot(document.getElementById("root")!).render(<Fixture />)

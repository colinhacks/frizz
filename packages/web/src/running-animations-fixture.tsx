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
// costs the main thread. `?theme=light` draws the light theme; `data-shot` names each group for a crop.

const params = new URLSearchParams(location.search)
document.documentElement.dataset.theme = params.get("theme") === "light" ? "light" : "dark"

function Shimmer({ label }: { label: string }) {
  return (
    <span className={`flex min-w-0 items-baseline gap-1.5 ${TRANSCRIPT_META_LABEL_CLASS}`}>
      <ShimmerText className="min-w-0 truncate" text={label} />
    </span>
  )
}

function Fixture() {
  return (
    <div className="flex min-h-screen flex-col items-start gap-6 bg-bg p-6 text-fg">
      <div data-shot="spinners" className="flex items-center gap-4 p-1">
        <BoxSpinner />
        <BoxSpinner size={12} />
        <BoxSpinner><span aria-hidden className="frizz-rail-dot" /></BoxSpinner>
      </div>
      <div data-shot="rail-rings" className="flex items-center gap-5 p-2">
        <RailBadge queued={3} running={1} />
        <RailBadge queued={12} running={2} />
        <RailBadge queued={0} running={1} />
        <span className="relative block size-9 rounded-[10px] bg-panel-2">
          <RailBadge queued={4} running={1} corner />
        </span>
        <span className="relative block size-9 rounded-[10px] bg-panel-2">
          <RailBadge queued={0} running={1} corner />
        </span>
      </div>
      <div data-shot="tile-rings" className="flex items-center gap-8 p-3">
        <span className="relative block size-12 rounded-xl bg-panel-2">
          <TileBadge queued={1} running={1} />
        </span>
        <span className="relative block size-12 rounded-xl bg-panel-2">
          <TileBadge queued={9} running={3} />
        </span>
      </div>
      <div data-shot="shimmer" className="flex w-[260px] flex-col gap-2 p-1">
        <Shimmer label="Thinking…" />
        <Shimmer label="Reading packages/server/src/router.ts and two more files" />
      </div>
    </div>
  )
}

createRoot(document.getElementById("root")!).render(<Fixture />)

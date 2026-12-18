import { useRef, useState, type RefObject } from "react"
import { createRoot } from "react-dom/client"
import { Tooltip, TooltipProvider } from "./components/Tooltip.tsx"
import "./styles.css"

// A COLUMN OF ROWS, EACH WITH A TOOLTIP, UNDER A BOARD THAT KEEPS CHANGING. Each row is an icon button
// in a <Tooltip>, the shape of the sidebar's pin and retry buttons, the rail's project squares and the
// thread header's verbs, and every board delta re-renders every row, as a row that reads the board does.
// tooltipRenders.e2e.test.ts drives `window.__tooltipFixture` and counts renders with the dev render scan
// (`?scan=1`): a closed tooltip renders its trigger and nothing of Radix. It also drives the tooltips
// themselves, by mouse, keyboard and touch, on the same rows.
//
//   /tooltip-renders-fixture.html?scan=1
document.documentElement.dataset.font = "sans"

const ROWS = 12

type Fixture = {
  delta(): void
  setDisabled(row: number | null): void
  /** Per row: how many pointer moves, pointer downs and clicks the row's OWN handlers saw. */
  seen(): { moves: number; downs: number; clicks: number }[]
  /** Per row: whether the row's own ref names the element on screen. */
  refsHold(): boolean[]
}

const seen = Array.from({ length: ROWS }, () => ({ moves: 0, downs: 0, clicks: 0 }))
const refs: RefObject<HTMLButtonElement | null>[] = []
const fixture = {} as Fixture
;(window as unknown as { __tooltipFixture: Fixture }).__tooltipFixture = fixture

function Row({ index, tick, disabled }: { index: number; tick: number; disabled: boolean }) {
  const ref = useRef<HTMLButtonElement>(null)
  refs[index] = ref
  return (
    <div className="flex h-8 items-center gap-2 px-3 text-[13px] text-fg">
      <span className="min-w-0 flex-1 truncate">Thread {index + 1} · update {tick}</span>
      <Tooltip label={`Pin thread ${index + 1}`} side={index % 2 === 0 ? "top" : "left"} disabled={disabled}>
        <button
          ref={ref}
          type="button"
          data-tip-row={index}
          aria-label={`Pin thread ${index + 1}`}
          className="flex size-6 items-center justify-center rounded-md text-muted hover:bg-hover-strong"
          onPointerMove={() => { seen[index].moves++ }}
          onPointerDown={() => { seen[index].downs++ }}
          onClick={() => { seen[index].clicks++ }}
        >
          ●
        </button>
      </Tooltip>
    </div>
  )
}

function Board() {
  const [tick, setTick] = useState(0)
  const [disabledRow, setDisabledRow] = useState<number | null>(null)
  fixture.delta = () => setTick((t) => t + 1)
  fixture.setDisabled = setDisabledRow
  fixture.seen = () => seen.map((s) => ({ ...s }))
  fixture.refsHold = () => refs.map((ref, i) => ref.current !== null && ref.current === document.querySelector(`[data-tip-row="${i}"]`))
  return (
    <div className="mx-auto mt-24 w-[360px] rounded-lg border border-border bg-panel">
      {Array.from({ length: ROWS }, (_, i) => <Row key={i} index={i} tick={tick} disabled={disabledRow === i} />)}
      <div className="flex h-8 items-center gap-2 px-3 text-[13px] text-fg">
        <span className="flex-1">A setting</span>
        <Tooltip label="What this setting does, at length" side="right" clickable>
          <button type="button" data-tip-help aria-label="About this setting" className="flex size-4 items-center justify-center text-muted">?</button>
        </Tooltip>
      </div>
      {/* A help mark at the screen's bottom-right corner with a long paragraph, the shape of a settings
          row low in a sheet on a tablet: its bubble must stand on screen, above where it would overflow. */}
      <div className="fixed inset-x-0 bottom-2 flex justify-end px-3">
        <Tooltip label={LONG_HELP} side="right" clickable>
          <button type="button" data-tip-help-low aria-label="About this low setting" className="flex size-4 items-center justify-center text-muted">?</button>
        </Tooltip>
      </div>
    </div>
  )
}

const LONG_HELP = Array.from({ length: 6 }, (_, i) =>
  `Paragraph ${i + 1} of the help: what this setting changes, when it applies, and what it is set to when nobody has set it.`,
).join(" ")

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <Board />
  </TooltipProvider>,
)

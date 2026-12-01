import { useRef } from "react"
import { Check } from "lucide-react"

// The page's one unprompted entrance, spent by the first mount: the first time this page shows the empty
// Working tab, whichever tab it opened on (PinnedEmpty's rule). Module state, so a board that mounts again
// (Back from a thread's own page) finds it spent.
let entrancePending = true

/** The ghost rows' bar widths, as a share of the row: title, then second line. PinnedEmpty's, so the two
 *  cards are one picture with a different ending. */
const GHOST_ROWS = [
  [62, 44],
  [70, 38],
  [54, 48],
] as const
/** The middle row is the one still working when the entrance starts. */
const WORKING_ROW = 1

/**
 * The phone's Working tab with nothing running or snoozed (MobileBoard): a card of finished threads, a
 * heading, and a line saying what the tab holds.
 *
 * ONE FAMILY WITH THE QUEUE AND PINNED TABS (2026-12-01, option A of the Working tab proposal). It drew
 * "Nothing running or snoozed." in one muted line when nothing had ever run, and nothing at all once anything
 * had finished, which is the everyday case: a lone Done row at the top of a blank screen, reading like a list
 * that failed to load. Now both draw this, on the board's EmptyStage, and the Done row stays in the list
 * above it. The card is the empty Pinned tab's (PinnedEmpty), three placeholder rows, and the heading and
 * line stand where that tab's do, so the three empty tabs' headings land on one line. The line has to fit on
 * one line for that: a second one makes the centered block taller and lifts the heading about 10px.
 *
 * IT PLAYS ONCE PER PAGE, AND AGAIN ONLY FOR A REASON, by PinnedEmpty's rule: the first time the page shows
 * the empty tab, and when the last running or snoozed thread leaves while the tab is open (`emptiedHere`).
 * The middle row is still working, its spinner turning and its title inked, then the spinner settles into a
 * check and the title fades to the others' ink. Any other mount draws that last frame: three finished rows.
 * Reduced motion draws it too, and fades the words in. The motion is styles.css § The phone's empty Working
 * tab.
 */
export function WorkingEmpty({ emptiedHere = false }: {
  /** The tab was showing running or snoozed rows a moment ago, and the last one just left. */
  emptiedHere?: boolean
}) {
  // Read once, at mount, and held in a ref, so a later render cannot start the entrance over.
  const entranceRef = useRef<boolean | null>(null)
  if (entranceRef.current === null) {
    entranceRef.current = emptiedHere || entrancePending
    entrancePending = false
  }
  return (
    // Laid out by the board's EmptyStage, which holds it still between the header and the bar.
    <div data-working-empty data-working-entrance={entranceRef.current || undefined} className="flex flex-col items-center">
      <div aria-hidden className="working-demo mb-[26px] w-[236px] overflow-hidden rounded-xl border border-border bg-panel">
        {GHOST_ROWS.map(([title, line], i) => (
          <div
            key={i}
            data-working-demo-row={i === WORKING_ROW || undefined}
            className={`relative flex h-11 items-center gap-2.5 px-3 ${i > 0 ? "border-t border-border/70" : ""}`}
          >
            {/* The mark column is PinnedEmpty's 12px (its dot and margins), so the bars start on the same line. */}
            <span className="relative flex size-3 shrink-0 items-center justify-center">
              {i === WORKING_ROW ? (
                // The board's running mark: the rail's 8px ring (Sidebar.tsx Spinner).
                <span data-working-demo-spinner className="absolute size-2 rounded-full border border-muted/70 border-t-transparent" />
              ) : null}
              <Check data-working-demo-check={i === WORKING_ROW || undefined} size={12} strokeWidth={2.4} className="working-demo-check" />
            </span>
            <span className="flex flex-1 flex-col gap-1.5">
              <span data-working-demo-title={i === WORKING_ROW || undefined} className="block h-[7px] rounded-full pinned-demo-ghost" style={{ width: `${title}%` }} />
              <span className="block h-1.5 rounded-full pinned-demo-ghost-faint" style={{ width: `${line}%` }} />
            </span>
          </div>
        ))}
      </div>
      <p data-working-empty-words className="m-0 text-[19px] font-[650] leading-[25px] tracking-[-0.015em] text-fg">Nothing running</p>
      <p data-working-empty-words className="m-0 mt-1.5 max-w-[270px] text-balance text-[15px] leading-[21px] text-muted">
        Threads show here while they work.
      </p>
    </div>
  )
}

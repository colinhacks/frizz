import { useRef } from "react"
import { Check } from "lucide-react"
import { EmptyPicture, EmptyWords, GHOST_ROWS } from "./EmptyCard.tsx"

// The page's one unprompted entrance, spent by the first mount: the first time this page shows the empty
// Running tab, whichever tab it opened on. Module state, so a board that mounts again
// (Back from a thread's own page) finds it spent.
let entrancePending = true

/** The middle row is the one still working when the entrance starts. */
const WORKING_ROW = 1

/**
 * The phone's Running tab with nothing running (MobileBoard): a card of finished threads, a heading, and a
 * line saying what the tab holds. It was the Working tab's, Running and Snoozed together, until 2026-12-02.
 *
 * ONE FAMILY WITH THE QUEUE AND PINNED TABS (2026-12-01). It drew
 * "Nothing running or snoozed." in one muted line when nothing had ever run, and nothing at all once anything
 * had finished, which is the everyday case: a lone Done row at the top of a blank screen, reading like a list
 * that failed to load. Now both draw this, on the board's EmptyStage, and the Done row stays in the list
 * above it. The card was the empty Pinned tab's (PinnedEmpty, since removed), three placeholder rows, and the heading and
 * line stand where that tab's do, so the three empty tabs' headings land on one line. The line has to fit on
 * one line for that: a second one makes the centered block taller and lifts the heading about 10px.
 *
 * IT PLAYS ONCE PER PAGE, AND AGAIN ONLY FOR A REASON, by the empty Pinned tab's rule: the first time the page
 * shows the empty tab, and when the last running thread leaves while the tab is open (`emptiedHere`).
 * The middle row is still working, its spinner turning and its title inked, then the spinner settles into a
 * check and the title fades to the others' ink. Any other mount draws that last frame: three finished rows.
 * Reduced motion draws it too, and fades the words in. The motion is styles.css § The phone's empty Running
 * tab.
 */
export function WorkingEmpty({ emptiedHere = false }: {
  /** The tab was showing running rows a moment ago, and the last one just left. */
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
      <EmptyPicture card="working-demo">
        {GHOST_ROWS.map(([title, line], i) => (
          <div
            key={i}
            data-working-demo-row={i === WORKING_ROW || undefined}
            className={`relative flex h-11 items-center gap-2.5 px-3 ${i > 0 ? "border-t border-border/70" : ""}`}
          >
            {/* A 12px mark column (a dot and its margins), as the empty Pinned tab's card had, so the bars start on its line. */}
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
      </EmptyPicture>
      <EmptyWords title="Nothing running" line="Threads show here while they work." />
    </div>
  )
}

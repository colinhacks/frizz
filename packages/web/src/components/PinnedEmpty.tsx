import { useRef } from "react"
import { Pin } from "lucide-react"

// The page's one unprompted entrance, spent by the first mount: the first time this page shows the empty
// shelf, whichever tab it opened on. Module state, so a board that mounts again (Back from a thread's own
// page) finds it spent.
let entrancePending = true

/** The ghost rows' bar widths, as a share of the row: title, then second line. */
const GHOST_ROWS = [
  [62, 44],
  [70, 38],
  [54, 48],
] as const
/** The middle row is the one the demo holds and pins. */
const HELD_ROW = 1

/**
 * The phone's Pinned tab with nothing pinned (MobileBoard): a demo of the one way in, a heading, and a
 * line of help.
 *
 * SHOWN, NOT DESCRIBED (2026-12-01, option A of the Pinned tab proposal). Pin lives in the long-press sheet
 * and nowhere else on the phone, so this tab is the only place that can show the gesture. It said "Nothing
 * pinned. Hold a thread to pin it." in one muted line until then, which described a gesture the reader had
 * never seen. A card of three placeholder rows plays it: a fingertip holds the middle row, the row darkens
 * under it, and a pin lands on it.
 *
 * IT PLAYS ONCE PER PAGE, AND AGAIN ONLY FOR A REASON (2026-12-01): the first time the page shows the empty
 * shelf, whichever tab it opened on, and when the shelf empties while the tab is open (`emptiedHere`, the
 * last thread unpinned). Any other mount, a return from another tab or from a thread's own page, draws the
 * last frame already settled, the pin in place: it played on every visit for an hour, and building up to a
 * change that had not happened read as noise. It is NOT tied to the page landing on this tab, as the phone
 * Queue's empty state (QueueAurora, colinhacks/frizz#127) is: a page almost never opens on Pinned, so that rule
 * left the one screen that teaches the gesture showing it settled. The settled frame still shows the
 * gesture's outcome, which is what a returning reader needs. Reduced motion draws that frame too, and fades
 * the words in when it would have played. The motion is styles.css § The phone's empty Pinned tab.
 *
 * THE HEADING IS 19px at weight 650, a step above the rows' 15.5px titles, so it reads as the tab's one
 * statement rather than another row; the help line under it is the 15px muted every empty band uses. It stands
 * where the board's loader does (the 96px lift every empty band takes). The words are the Console's too:
 * its Pinned tab is the same list across every project.
 */
export function PinnedEmpty({ emptiedHere = false }: {
  /** The tab was showing pinned rows a moment ago, and the last one just left. */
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
    <div data-pinned-empty data-pinned-entrance={entranceRef.current || undefined} className="flex flex-col items-center">
      <div aria-hidden className="pinned-demo mb-[26px] w-[236px] overflow-hidden rounded-xl border border-border bg-panel">
        {GHOST_ROWS.map(([title, line], i) => (
          <div
            key={i}
            data-pinned-demo-held={i === HELD_ROW || undefined}
            className={`relative flex h-11 items-center gap-2.5 px-3 ${i > 0 ? "border-t border-border/70" : ""}`}
          >
            <span className="mx-[3px] size-1.5 shrink-0 rounded-full pinned-demo-ghost" />
            <span className="flex flex-1 flex-col gap-1.5">
              <span data-pinned-demo-title className="block h-[7px] rounded-full pinned-demo-ghost" style={{ width: `${title}%` }} />
              <span className="block h-1.5 rounded-full pinned-demo-ghost-faint" style={{ width: `${line}%` }} />
            </span>
            {i === HELD_ROW ? (
              <>
                {/* Lucide's pin spans y 2–22 of its 24: its ink is centered in its box, so the box centers it on the row. */}
                <Pin data-pinned-demo-pin size={16} strokeWidth={2} className="absolute right-3 top-1/2 -mt-2 text-fg" />
                <span data-pinned-demo-finger className="absolute right-[50px] top-1/2 -mt-[17px] size-[34px] rounded-full" />
              </>
            ) : null}
          </div>
        ))}
      </div>
      <p data-pinned-empty-words className="m-0 text-[19px] font-[650] leading-[25px] tracking-[-0.015em] text-fg">Nothing pinned</p>
      <p data-pinned-empty-words className="m-0 mt-1.5 max-w-[270px] text-balance text-[15px] leading-[21px] text-muted">
        Hold a thread in any list to pin it here.
      </p>
    </div>
  )
}

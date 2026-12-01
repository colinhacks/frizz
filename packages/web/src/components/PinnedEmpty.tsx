import { Pin } from "lucide-react"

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
 * IT PLAYS ONCE PER VISIT and rests on its last frame, the pin in place, so nothing loops in the corner of
 * the eye; opening the tab again mounts it again. Reduced motion draws that last frame and fades the words
 * in. The motion is styles.css § The phone's empty Pinned tab.
 *
 * THE HEADING IS SET LIKE THE QUEUE'S "All clear" (QueueAurora), so the two empty tabs read as one family,
 * and the block stands where the board's loader does (the 96px lift every empty band takes). The Queue's
 * aurora stays the louder of the two: a shelf that is empty is mostly a first visit, a queue that is empty
 * is the goal. The words are the Console's too: its Pinned tab is the same list across every project.
 */
export function PinnedEmpty() {
  return (
    <div data-pinned-empty className="flex flex-1 flex-col items-center justify-center px-10 pb-24 text-center">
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

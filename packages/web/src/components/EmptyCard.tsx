import type { ReactNode } from "react"

/**
 * The parts the phone's empty Queue and Running tabs share (QueueAurora, WorkingEmpty): a picture slot, the
 * placeholder rows of a demo card, and the heading and muted line under them. (The Pinned tab had one too,
 * PinnedEmpty, until Pinned became a shelf at the head of the Queue on 2026-12-02.)
 *
 * ONE SOURCE, SO THE HEADINGS LAND ON ONE LINE (2026-12-01). Switching between the empty tabs, the
 * words must not move. Each tab had its own copy of the heading's type, the card's 26px margin and the
 * Queue's 160px spacer standing in for the card, so a card one row taller, or a heading a size smaller, would
 * have moved one tab's words and not the others'. The Queue's slot stays empty: its aurora is its picture.
 */

/** The picture slot: a demo card (three 44px rows and its borders, 134px) and the 26px under it. */
export const EMPTY_PICTURE_PX = 160

/** The placeholder rows' bar widths, as a share of the row: title, then second line. */
export const GHOST_ROWS = [
  [62, 44],
  [70, 38],
  [54, 48],
] as const

/** The picture slot, decoration only. With `card`, a demo card in it, wearing that class for its motion. */
export function EmptyPicture({ card, children }: { card?: string; children?: ReactNode }) {
  return (
    <div aria-hidden className="flex shrink-0 flex-col items-center" style={{ height: EMPTY_PICTURE_PX }}>
      {card ? <div className={`${card} w-[236px] overflow-hidden rounded-xl border border-border bg-panel`}>{children}</div> : null}
    </div>
  )
}

/** The heading and the muted line under it. Each carries `data-empty-words` for the tabs' entrances. */
export function EmptyWords({ title, line }: { title: string; line: string }) {
  return (
    <>
      <p data-empty-words className="m-0 text-[19px] font-[650] leading-[25px] tracking-[-0.015em] text-fg">{title}</p>
      <p data-empty-words className="m-0 mt-1.5 max-w-[270px] text-balance text-[15px] leading-[21px] text-muted">{line}</p>
    </>
  )
}

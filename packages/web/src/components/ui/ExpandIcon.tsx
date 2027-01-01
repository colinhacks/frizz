import { ChevronsDownUp, ChevronsUpDown } from "lucide-react"

/** The expand/collapse pair on a row that unfolds more of a list IN PLACE: the steps card's "Show 3
 *  completed" and an answered question's "2 other options". The pair the header's collapse button
 *  wears. 1em wide with 2px either side, so at the 12px these rows are set in it fills the 16px column a
 *  list's marks sit in and the words start where the rows' labels do. Set on the cap band the way
 *  transcriptMetaChevronClass derives it: baseline, then up by 0.5em - 0.5cap, so its row must be
 *  `items-baseline`. `centered` is the bare glyph, for a control of its own at the end of a row
 *  that centers its marks: a closed question's kind line. */
export function ExpandIcon({ open, centered = false }: { open: boolean; centered?: boolean }) {
  const Icon = open ? ChevronsDownUp : ChevronsUpDown
  return <Icon aria-hidden="true" className={centered ? "size-[1em] shrink-0" : "mx-[2px] size-[1em] shrink-0 self-baseline -mt-[calc(1em_-_1cap)] translate-y-[calc(0.5em_-_0.5cap)]"} />
}

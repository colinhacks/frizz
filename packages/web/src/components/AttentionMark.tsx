import { CHILD_THREAD_ASKING_TITLE, CHILD_THREAD_BLOCKED_TITLE } from "../lib/childOps.ts"
import type { HeldChildState } from "../lib/childThreads.ts"

// THE MARK ON A CHILD THREAD HELD ON THE HUMAN (lib/childThreads HeldChildState). The child stays under its
// parent on every surface (shared isChildThread), so this mark is how its row says it waits on the reader
// (maintainer 2026-12-19). It is the mark an ordinary row wears for the same thing (Sidebar
// sessionStateIndicatorFor): the gray "?" when it asks for something, the accent "!" when it stopped.
//
// TWO SHAPES, by the mark language of the surface it sits in:
//   boxed — the rail's indented child rows, whose marks are the rail's checkbox (BoxSpinner at 12px), so
//           the glyph sits in the same rounded box as in the parent rows' [?] and [!]. Drawn as BoxSpinner
//           draws its outline (the same SVG geometry), so a child's [?] and its [/] are one shape.
//   bare  — every dot-language surface (the panel over the prompt box, the ops strip, the full page's
//           rail, the count over the prompt box): the glyph alone, at the row's own type size, in the slot
//           the dot would take.
//
// THE GLYPH IS TRIMMED TO ITS CAP BAND (`frizz-rail-glyph`, styles.css), so whatever centers its box centers
// its ink: the browser's correction, in either font, as the rail's own [?] and [!] take it.
const MARK = {
  asking: { ch: "?", title: CHILD_THREAD_ASKING_TITLE, ink: "text-muted-70", box: "text-muted", boxOpacity: 0.45 },
  blocked: { ch: "!", title: CHILD_THREAD_BLOCKED_TITLE, ink: "text-accent", box: "text-accent", boxOpacity: 0.9 },
} as const satisfies Record<HeldChildState, unknown>

/** `tooltip={false}` where the row it sits in opens a hover card, which names the state (ChildOpRow cardThread). */
export function ChildAttentionMark({ state, boxed, tooltip = true }: { state: HeldChildState; boxed?: number; tooltip?: boolean }) {
  const { ch, ink, box, boxOpacity } = MARK[state]
  const title = tooltip ? MARK[state].title : undefined
  if (boxed === undefined) {
    return (
      <span data-child-attention={state} title={title} className={`frizz-rail-glyph block font-bold leading-none ${ink}`}>
        {ch}
      </span>
    )
  }
  return (
    <span data-child-attention={state} title={title} className="relative inline-block">
      <svg aria-hidden width={boxed} height={boxed} viewBox="0 0 15 15" className={`block ${box}`}>
        <rect x="0.5" y="0.5" width="14" height="14" rx="3.5" fill="none" stroke="currentColor" strokeOpacity={boxOpacity} strokeWidth="1" />
      </svg>
      {/* The parent rows' glyph is 10px in a 15px box (Sidebar Glyph): the same proportion at this size. */}
      <span className="absolute inset-px flex items-center justify-center">
        <span aria-hidden className={`frizz-rail-glyph font-bold leading-none ${ink}`} style={{ fontSize: (boxed * 10) / 15 }}>{ch}</span>
      </span>
    </span>
  )
}

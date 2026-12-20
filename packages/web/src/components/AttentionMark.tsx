import { CHILD_THREAD_NEEDS_YOU_TITLE } from "../lib/childOps.ts"

// THE "!" ON A CHILD THREAD HELD ON THE HUMAN (lib/childThreads childThreadState "attention"): a permission
// prompt, a native ask, a secret question, a sign-in failure or a network block, which no thread can settle. The child
// stays under its parent on every surface (shared isChildThread), so this mark is how its row says it
// waits on the reader (maintainer 2026-12-19). It speaks the parent rows' attention language: the accent,
// and the bold "!" the rail's [!] box draws (Sidebar Glyph).
//
// TWO SHAPES, by the mark language of the surface it sits in:
//   boxed — the rail's indented child rows, whose marks are the rail's checkbox (BoxSpinner at 12px), so
//           the "!" sits in the same rounded box, outlined in the accent, as the parent rows' [!] does.
//           Drawn as BoxSpinner draws its outline (the same SVG geometry), so a child's [!] and its [/]
//           are one shape.
//   bare  — every dot-language surface (the panel over the prompt box, the ops strip, the full page's
//           rail, the count over the prompt box): the "!" alone, at the row's own type size, in the slot
//           the dot would take.
//
// THE GLYPH IS TRIMMED TO ITS CAP BAND (`frizz-rail-glyph`, styles.css), so whatever centers its box centers
// its ink: the browser's correction, in either font, as the rail's own [?] and [!] take it.
export function ChildAttentionMark({ boxed }: { boxed?: number }) {
  if (boxed === undefined) {
    return (
      <span data-child-attention title={CHILD_THREAD_NEEDS_YOU_TITLE} className="frizz-rail-glyph block font-bold leading-none text-accent">
        !
      </span>
    )
  }
  return (
    <span data-child-attention title={CHILD_THREAD_NEEDS_YOU_TITLE} className="relative inline-block">
      <svg aria-hidden width={boxed} height={boxed} viewBox="0 0 15 15" className="block text-accent">
        <rect x="0.5" y="0.5" width="14" height="14" rx="3.5" fill="none" stroke="currentColor" strokeOpacity="0.9" strokeWidth="1" />
      </svg>
      {/* The parent rows' glyph is 10px in a 15px box (Sidebar Glyph): the same proportion at this size. */}
      <span className="absolute inset-px flex items-center justify-center">
        <span aria-hidden className="frizz-rail-glyph font-bold leading-none text-accent" style={{ fontSize: (boxed * 10) / 15 }}>!</span>
      </span>
    </span>
  )
}

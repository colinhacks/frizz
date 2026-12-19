/** Lines in the highlight's strip, one per 60Hz frame of its 1.1s sweep. styles.css `shimmer-strip` steps through exactly this many (lapStrip.test.ts). */
export const SHIMMER_FRAMES = 66

/**
 * The working shimmer: `text` in the muted ink, with a soft highlight sweeping across it (styles.css
 * `.shimmer-text`). The highlight is a strip of the same line, SHIMMER_FRAMES times, each with the highlight
 * a little further along, stepping under a one-line window. The strip is the window's `::before`
 * (`data-frames`), not nodes, so the element's text, a screen reader and a selection all see the label once.
 */
export function ShimmerText({ text, className = "" }: { text: string; className?: string }) {
  // Both layers draw this one string, so a space of any width lines up in the two. The strip keeps its line
  // breaks (`white-space: pre`), so the label may hold none, nor the runs of spaces the text layer collapses.
  const label = text.replace(/[ \t\n\v\f\r\u0085\u2028\u2029]+/g, " ").replace(/^ | $/g, "")
  return (
    <span className={`shimmer-text ${className}`}>
      {label}
      <span aria-hidden className="shimmer-text-glint" data-frames={`${label}\n`.repeat(SHIMMER_FRAMES)} />
    </span>
  )
}

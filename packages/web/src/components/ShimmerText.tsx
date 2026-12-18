/**
 * The working shimmer: `text` in the muted ink, with a soft highlight sweeping across it (styles.css
 * `.shimmer-text`). The highlight is a second copy of the text in the foreground ink, seen through a window
 * that slides across, so the compositor runs the sweep. The copy is the window's `::before` (`data-text`),
 * not a node, so the element's text, a screen reader and a selection all see the label once.
 */
export function ShimmerText({ text, className = "" }: { text: string; className?: string }) {
  return (
    <span className={`shimmer-text ${className}`}>
      {text}
      <span aria-hidden className="shimmer-text-glint" data-text={text} />
    </span>
  )
}

// SIZING A TEXTAREA TO ITS TEXT WITHOUT THE PAGE AROUND IT SEEING THE MEASUREMENT (2026-12-08).
//
// A textarea's scrollHeight never reads less than its own height, so a box that should shrink can only be
// measured by letting it collapse (`height: auto`) and reading it there. That collapse is a real layout: the
// reflow `scrollHeight` forces lays out everything around the box at its collapsed size. Under the prompt box
// that is the transcript's scroller, which grows by the box's extra lines for that instant, so the browser
// clamps a reader at the bottom onto the shorter scroll range; the box springs back, the scroller shrinks
// again, and the reader is left that many lines short with no resize for tail-follow to answer. On a phone
// that was past the tail band from the third line typed, and "Jump to latest" came up under a reader who had
// not moved. A question card's free-text box, which sits inside the transcript, did the same to it.
//
// So the box's parent is held at its own height while the box collapses: nothing outside the parent is laid
// out any differently, and the transcript never sees the measurement. `size` reads the collapsed box and
// returns the height to set, in px.
export function fitTextareaHeight(el: HTMLTextAreaElement, size: (collapsed: HTMLTextAreaElement) => number): void {
  const parent = el.parentElement
  const held = parent?.style.height ?? ""
  // The used height, border box included (every box is border-box here), and unaffected by a transform.
  if (parent) parent.style.height = getComputedStyle(parent).height
  el.style.height = "auto"
  el.style.height = `${size(el)}px`
  if (parent) parent.style.height = held
}

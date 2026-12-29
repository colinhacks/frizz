// Two things Frizz corrects in what Visimer 1.2.1 draws. Visimer 2 does neither, so this file goes when the pin
// moves past it.
//
// THE "+" ON A LIFELINE (add a message here) stands halfway between two arrows, which is over the words of a
// message that crosses the lifeline. A press on those words went to the "+", so the message selected before
// stayed selected, and Delete took that one instead. Here each "+" that covers words moves into the gap above
// them and shrinks to fit it, or goes where there is no gap to stand in.
//
// A LABEL JUST RETYPED is written over its `<tspan>`s as bare text until the next drawing lands, 0.2s on. The
// tspans are what place the words, so they jumped 30px up, out of their shape, and back.

const PLUS = ".mw-lifeline-plus"
/** What a "+" may not stand on: every arrow, note and participant, and all of their words. */
const DRAWN = 'svg text, svg [class*="messageLine"], svg rect.note, svg rect.actor'
/** Visimer grows a "+" by this under the pointer. */
const HOVER_SCALE = 1.15
/** Smaller than this it is a speck nobody can aim at. */
const SMALLEST = 9

export interface Box { left: number; right: number; top: number; bottom: number }

/**
 * Where a "+" goes so that it covers no words: its middle and its size, null where it covers none already, or
 * "none" where nothing above the words leaves it room.
 */
export function plusPlacement(plus: Box, words: readonly Box[], drawn: readonly Box[]): { middle: number; size: number } | "none" | null {
  const covered = words.filter((w) => w.left < plus.right && w.right > plus.left && w.top < plus.bottom && w.bottom > plus.top)
  if (!covered.length) return null
  const floor = Math.min(...covered.map((w) => w.top))
  const ceiling = Math.max(...drawn.filter((d) => d.bottom <= floor + 0.5).map((d) => d.bottom), Number.NEGATIVE_INFINITY)
  const size = Math.min(plus.bottom - plus.top, (floor - ceiling) / HOVER_SCALE)
  if (size < SMALLEST) return "none"
  // With room to spare it stands just above the words, where it was aimed at, rather than up by the last arrow.
  return { middle: floor - (size * HOVER_SCALE) / 2, size }
}

/** Put a label's bare text back in the tspans it replaced: all of it in the first, and the others go. */
function restoreRow({ target, addedNodes, removedNodes }: MutationRecord): void {
  const row = removedNodes[0]
  if (!(target instanceof SVGTextElement) || !(row instanceof SVGTSpanElement) || addedNodes.length !== 1 || addedNodes[0].nodeType !== Node.TEXT_NODE) return
  const words = row.querySelector("tspan") ?? row
  const text = addedNodes[0].nodeValue
  row.replaceChildren(...(words === row ? [] : [words]))
  words.textContent = text
  target.replaceChildren(row)
}

/** The canvas's ref: both corrections, each made before what it corrects is painted. A ref and not an effect of
 *  the editor's, because a dialog mounts what is in it after its owner's effects have run. */
export function correctCanvas(canvas: HTMLElement | null): (() => void) | undefined {
  if (!canvas) return
  const observer = new MutationObserver((changes) => {
    changes.forEach(restoreRow)
    const added = changes.flatMap((change) => [...change.addedNodes]).filter((node): node is HTMLElement => node instanceof HTMLElement && node.matches(PLUS))
    if (!added.length) return
    const drawn = [...canvas.querySelectorAll(DRAWN)]
    const boxes = drawn.map((el) => el.getBoundingClientRect())
    const words = boxes.filter((_, i) => drawn[i].localName === "text")
    for (const [plus, box] of added.map((el) => [el, el.getBoundingClientRect()] as const)) {
      const place = plusPlacement(box, words, boxes)
      if (!place) continue
      if (place === "none") {
        plus.style.display = "none"
        continue
      }
      plus.style.top = `${Number.parseFloat(plus.style.top) + place.middle - (box.top + box.height / 2)}px`
      plus.style.width = plus.style.height = `${place.size}px`
      plus.style.fontSize = `${place.size * 0.72}px`
    }
  })
  observer.observe(canvas, { childList: true, subtree: true })
  return () => observer.disconnect()
}

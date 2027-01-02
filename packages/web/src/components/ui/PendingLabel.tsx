import type { ReactNode } from "react"
import { Loader2 } from "lucide-react"

// A button's label that turns into a spinner while its action runs, in the same box: the label stays in
// the layout, transparent (still the button's name to a screen reader), and the spinner is drawn over it,
// so the button keeps its width and nothing beside it moves (AGENTS.md § Controls stay put). A spinner
// inserted beside the label widened the sign-in card's Sign in by 19px and shrank the box next to it.
//
// The pointer passes THROUGH the spinner to the label. A spinner under a resting pointer that is then removed
// takes the browser's mouseout with it, so React never says the pointer left, and the Usage panel that holds the
// button stayed open after it had.
export function PendingLabel({ pending, size = 13, children }: { pending: boolean; size?: number; children: ReactNode }) {
  return (
    <span className="grid place-items-center">
      <span className={`[grid-area:1/1] ${pending ? "opacity-0" : ""}`}>{children}</span>
      {pending && <Loader2 aria-hidden size={size} className="pointer-events-none [grid-area:1/1] animate-spin" />}
    </span>
  )
}

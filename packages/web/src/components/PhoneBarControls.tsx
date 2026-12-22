import { memo, type ButtonHTMLAttributes, type ReactNode } from "react"
import { ChevronUp, Keyboard } from "lucide-react"

// THE PHONE THREAD BAR'S SHAPES (the design approved 2026-12-22). At rest the bar is one row, and it is the
// same row whatever the thread is doing:
//
//   [keyboard] [star] [ Answer      | ⌃ ]   questions are open (PhoneQuestionCards PhoneAnswerBar)
//   [keyboard]        [ ✓ Mark done | ⌃ ]   the thread is finished (PhoneDoneButton PhoneRestBar)
//   [keyboard]        [ ⧗ Snooze    | ⌃ ]   it waits on something that wakes it
//                     [ Steer…      | ⌃ ]   it is working: the same shape, unfilled, is the reply field
//
// The white half is the one thing to do next, and the caret opens the rest of what moves the thread along
// (PhoneBarMenu: Snooze, Mark done). What only describes the thread (its goal, pin, name, link) is the
// header's ⋯. Until then the bar held a +, a reply field and one verb, and everything but that verb was in ⋯.
//
// Both halves are 42px tall, the caret 47px wide, so each is a whole thumb target.

const CARET_LABEL = "More actions"

/** The caret at the end of the bar's button, of its field, and of the open box's Send. `fill` is what it stands
 *  on: the white button, the field, or a Send with nothing to send. A memo: the open box renders on every
 *  keystroke, and nothing here changes with one. */
export const PhoneBarCaret = memo(function PhoneBarCaret({ size, fill, open, disabledWhy, onOpen }: {
  size: "row" | "box"
  fill: "solid" | "field" | "dim"
  open: boolean
  /** Why there is nothing to open. The caret stays in its place, grayed. */
  disabledWhy?: string
  onOpen: () => void
}) {
  const tone = {
    solid: "border-bg/25 active:bg-bg/15 focus-visible:bg-bg/15",
    field: "border-border-strong text-fg active:bg-hover focus-visible:bg-hover",
    dim: "border-fg/15 text-fg active:bg-hover focus-visible:bg-hover",
  }[fill]
  return (
    <button
      type="button"
      data-phone-bar-menu
      aria-label={CARET_LABEL}
      aria-haspopup="dialog"
      aria-expanded={open}
      title={disabledWhy ?? CARET_LABEL}
      disabled={disabledWhy !== undefined}
      // Pressing it must not take the focus from the prompt: a blur folds an empty box, and this caret with it,
      // before the click lands. The click itself puts the keyboard away, so the sheet has the screen.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        onOpen()
      }}
      className={`relative flex shrink-0 items-center justify-center self-stretch rounded-r-full border-l outline-none disabled:opacity-35 ${tone} ${
        size === "row" ? "w-[47px] pr-[5px]" : "w-9 pr-1 after:absolute after:inset-x-0 after:-inset-y-[4px] after:content-['']"
      }`}
    >
      <ChevronUp aria-hidden size={size === "row" ? 18 : 16} strokeWidth={2.4} />
    </button>
  )
})

/** The bar's 15px label, on the middle of the 42px pill by its capitals, which sat 0.69px low without the lift
 *  (sans, dsf 8, 2026-12-22). The button sets the line height itself: inherited, it differed between a thread's
 *  surfaces, and the label sat 0.9px higher on one than on another. */
export const PHONE_BAR_LABEL = "-translate-y-[0.045em]"

/** The white button and its caret, one shape. A bar with nothing for a caret to open (a read-and-answer session)
 *  passes none, and the button is the whole pill. */
export function PhoneSplitButton({ caret, children, className = "", ...button }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & { caret?: ReactNode; children: ReactNode }) {
  return (
    <div data-phone-split className="flex h-[42px] min-w-0 flex-1 rounded-full bg-fg text-bg">
      <button
        type="button"
        {...button}
        className={`flex min-w-0 flex-1 items-center justify-center gap-[5px] text-[15px] font-semibold leading-[20px] outline-none active:bg-bg/15 focus-visible:bg-bg/15 disabled:opacity-45 ${caret ? "rounded-l-full pl-4 pr-0.5" : "rounded-full px-4"} ${className}`}
      >
        {children}
      </button>
      {caret}
    </div>
  )
}

/** The way back to typing from a bar that is not the prompt. It focuses the prompt inside its own tap, which is
 *  what makes iOS raise the keyboard (Composer PhoneBarApi). */
export function PhoneReplyButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      data-phone-bar-reply
      onClick={onClick}
      aria-label="Write a reply"
      title="Write a reply"
      className="flex size-[42px] shrink-0 items-center justify-center rounded-full border border-border-strong bg-panel text-fg active:bg-hover"
    >
      {/* The 19px keyboard's ink sat 0.5px low in its disc. */}
      <Keyboard aria-hidden size={19} strokeWidth={1.8} className="-translate-y-[0.5px]" />
    </button>
  )
}

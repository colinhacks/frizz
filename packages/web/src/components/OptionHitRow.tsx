import type { ButtonHTMLAttributes, HTMLAttributes, MouseEvent, ReactNode } from "react"

// ONE ANSWER-OPTION ROW, FOR EVERY SURFACE THAT DRAWS ONE: the desktop question card (QuestionBlockCard's
// OptionRow) and the phone's answer sheet (RegisteredAnswerSheet's OptionRow). Each surface lays its row out
// its own way; THIS is the part they must not differ on, which is how a tap or click inside the row is
// routed. The two once drew it separately, and the phone kept a button wrapped around its text for months
// after the desktop had learned why that cannot work: a link in an option could not be followed there
// (colinhacks/frizz#211).
//
// THE HIT AREA IS A STRETCHED, EMPTY BUTTON LAID OVER THE ROW, not a button wrapped around the text. An
// option's text is worker-written markdown carrying the same live things a paragraph does: a link, an
// `owner/repo#123` reference, a URL, a file path, a picture (maintainer 2026-08-25). None of those may sit
// INSIDE a `<button>`: interactive-in-interactive is invalid HTML, Gecko retargets a click inside a button
// to the button, and on the phone's sheet of the time a single-choice pick moved on to the next step, so the
// link was gone before it opened. So the row is a plain `<div>` marked `data-option-row`; the button is `absolute
// inset-0` beside the text, named by the caller through `aria-labelledby`; and styles.css raises each live
// thing in the text ABOVE the button, keyed on that one attribute. A tap on a link follows it and picks
// nothing; a tap on any other pixel of the row picks the option.
//
// The row's own click exists for the body's RAISED content that is not itself live: a code block sits above
// the button so it can scroll sideways, and a gallery's mat between its tiles. Its guards keep it from
// double-firing on a click the button caught (it bubbles here), from taking a link's, a picture's or a
// `<summary>`'s own click, and from turning a text selection into a pick. A gallery drawn as a sideways strip
// (Lightbox GalleryStrip, a narrow gallery) is live in all of it, mat included: it is a pager, its dots are
// small, and a tap that just misses one picked the option.
const LIVE = "a, button, summary, img[data-local-path], [data-lightbox-strip], .local-file-action, .local-file-code"

/** Is this click already something else's: a link's or another live thing's in the text, or the end of a
 *  drag that selected some? For any block of worker-written text whose whole face is a control. */
export function clickIsSpokenFor(e: MouseEvent): boolean {
  return (e.target as Element).closest(LIVE) !== null || Boolean(window.getSelection()?.toString())
}

export function OptionHitRow({ button, disabled = false, onPick, className = "", children, ...row }: Omit<HTMLAttributes<HTMLDivElement>, "onClick"> & {
  /** The stretched button's own attributes: its role or `aria-pressed`, its name, its focus style. */
  button: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "disabled" | "type">
  disabled?: boolean
  /** `clicks` is the click's `detail`: 2 for the second click of a double-click, 0 from the keyboard. */
  onPick: (clicks: number) => void
  children: ReactNode
}) {
  return (
    <div
      {...row}
      data-option-row
      onClick={(e) => {
        if (disabled || clickIsSpokenFor(e)) return
        onPick(e.detail)
      }}
      className={`relative ${className}`}
    >
      <button
        type="button"
        disabled={disabled}
        {...button}
        onClick={(e) => onPick(e.detail)}
        className={`absolute inset-0 outline-none ${button.className ?? ""}`}
      />
      {children}
    </div>
  )
}

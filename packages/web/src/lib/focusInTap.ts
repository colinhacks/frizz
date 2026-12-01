import { flushSync } from "react-dom"

// A FIELD PUT UP FOR TYPING IS FOCUSED INSIDE THE TAP THAT ASKED FOR IT.
//
// iOS raises its keyboard only for a focus made while the tap is still being handled. A focus made a frame
// later (`requestAnimationFrame`), on a timer, after a network answer, or after a sheet's history pop
// (lib/backDismiss.ts `dismiss(then)`) puts the caret in the field and leaves the keyboard down, so the
// operator has to tap the field a second time. Every phone flow that brings up a field did one of those
// until 2026-12-01: renaming a project from its sheet (colinhacks/frizz#155), renaming a thread from its ⋯
// sheet and from its title, a Goal's switches, and taking back a queued message.
//
// So a tap that brings up a field calls this: `commit` renders the field (it runs under flushSync, so the
// field is in the DOM when it returns), and the field is focused before the handler returns. A field that
// is already mounted needs no `commit`. lib/focusInTap.guard.test.ts fails on a `.focus(` made from a frame,
// a timer, a promise or a sheet's `dismiss(then)`, outside its short list of focuses that bring up no field
// for typing.
export function focusInTap(
  field: () => HTMLInputElement | HTMLTextAreaElement | null | undefined,
  options: { commit?: () => void; select?: boolean; caretAtEnd?: boolean } = {},
): void {
  if (options.commit) flushSync(options.commit)
  const el = field()
  if (!el) return
  el.focus()
  // `setSelectionRange`, not `select()`: iOS Safari ignores `select()` on a field it has just focused.
  if (options.select) el.setSelectionRange(0, el.value.length)
  else if (options.caretAtEnd) el.setSelectionRange(el.value.length, el.value.length)
}

import { useId } from "react"

/** Spread onto a field that holds prose or a name Frizz made up, never the reader's own details.
 *
 *  Safari ignores `autocomplete="off"` and guesses what a field is for from the words around it, so an answer
 *  box under a question that says "phone", "email" or "address" offered the reader's own contact card over the
 *  iPhone keyboard. A name or id containing "search" is what stops the guess. `one-time-code`, `nope`,
 *  `role="searchbox"` and a name like "answer" do not (iOS 27.3, 2027-01-01). `off` is for the other browsers.
 *
 *  `data-1p-ignore` is 1Password's own opt-out: its extension offers to create an SSH key on any bare textarea
 *  that takes focus. It reads the attribute at mount, so it is never set from an effect. */
export const NO_AUTOFILL = { "data-1p-ignore": true, autoComplete: "off", name: "search" } as const

/** NO_AUTOFILL for a one-line `<input>` that searches nothing, with the word in its id. WebKit tells Mac VoiceOver
 *  that any `<input>` whose NAME says search is a search field (AccessibilityNodeObject::isSearchField), so a
 *  thread's title would be read as one. It asks that of no textarea, and of no id. */
export function useNoAutofill() {
  return { "data-1p-ignore": true, autoComplete: "off", id: `search-${useId()}` } as const
}

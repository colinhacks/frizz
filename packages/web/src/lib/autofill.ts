/** Spread onto a field that holds prose or a name Frizz made up, never the reader's own details.
 *
 *  Safari ignores `autocomplete="off"` and guesses what a field is for from the words around it, so an answer
 *  box under a question that says "phone", "email" or "address" offered the reader's own contact card over the
 *  iPhone keyboard. A name or id containing "search" is what stops the guess. `one-time-code`, `nope`,
 *  `role="searchbox"` and a name like "answer" do not (iOS 27.3, 2027-01-01). `off` is for the other browsers. */
export const NO_AUTOFILL = { autoComplete: "off", name: "search" } as const

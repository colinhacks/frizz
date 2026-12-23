// TEXT ON THIS PAGE THAT A RELOAD WOULD LOSE.
//
// Every box a person writes a message in keeps its words in storage (lib/drafts.ts), so a reload brings them
// back. Not every field does: a rename, a filter, a secret, whatever is added next. A tab about to reload
// itself while nobody is looking (lib/parking.ts) has to know which it has, and a list of the kept ones would
// go stale. So this asks the storage itself: text somebody typed, still on the page, that no stored value
// holds. A field that forgets to keep its words holds its tab instead of losing them.

const typedInto = new Set<WeakRef<Element>>()

function textOf(field: Element): string {
  const value = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : (field.textContent ?? "")
  return value.trim()
}

/** Remember every field somebody types in. Called once, by lib/parking.ts. */
export function watchTyping(): void {
  document.addEventListener("input", (event) => {
    const field = event.target
    if (!(field instanceof Element)) return
    for (const ref of typedInto) {
      const known = ref.deref()
      if (known === field) return
      if (!known) typedInto.delete(ref)
    }
    typedInto.add(new WeakRef(field))
  }, { capture: true, passive: true })
}

/** Whether `text` is somewhere in `values`, as the JSON the app stores its drafts in would spell it. */
export function isKept(text: string, values: readonly string[]): boolean {
  const spelled = JSON.stringify(text).slice(1, -1)
  return values.some((value) => value.includes(spelled))
}

/** Is there typed text on the page that storage does not hold? */
export function hasUnsavedText(): boolean {
  const texts = [...typedInto].flatMap((ref) => {
    const field = ref.deref()
    return field?.isConnected ? textOf(field) : []
  }).filter((text) => text !== "")
  if (texts.length === 0) return false
  const values: string[] = []
  try {
    for (const store of [localStorage, sessionStorage]) {
      for (let i = 0; i < store.length; i++) values.push(store.getItem(store.key(i) ?? "") ?? "")
    }
  } catch {
    return true
  }
  return texts.some((text) => !isKept(text, values))
}

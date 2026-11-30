import { Fragment, type CSSProperties } from "react"
import { useSnapshot } from "valtio"
import { store } from "../store.ts"
import { useProjectRailShowing } from "../lib/projectRail.ts"
import { useShortcutContext } from "../lib/shortcutContext.ts"
import { chordKeys, formatChord, shortcutsByGroup, type ShortcutContext } from "../lib/shortcuts.ts"
import { Dialog } from "./ui/Dialog.tsx"

// THE "?" SHEET: every keyboard shortcut that works in THIS window, read from lib/shortcuts.ts, the list
// the handlers and the tooltips read too, so the sheet cannot promise a chord nothing answers. "This
// window" is the keyboard (⌘ on a Mac, Ctrl elsewhere), whether the page is an installed app or a tab (in a
// tab the browser keeps ⌘1–⌘9 and ⌘,, and the sheet leaves them off and says why at its foot), and whether
// the project rail is on screen.
//
// The shared Dialog (ui/Dialog.tsx): the app's centered modal, its header, its ×, its scrim, its layer, and
// its Escape, which it answers itself and stops there, so a drawer under it stays open.
//
// The keys are keycaps, the transcript's `<kbd>` (styles.css `.md-body kbd`): panel fill, a strong hairline
// with a heavier bottom lip, muted sans. One cap per key, as a keyboard has them, where a tooltip runs the
// chord together (Tooltip.tsx KeyHint), because here the keys are what is being read.

const KEYCAP =
  "inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-b-2 border-border-strong bg-panel px-1.5 font-sans text-[11px] font-medium leading-none text-muted"

const CAP_BAND = { textBox: "trim-both cap alphabetic" } as CSSProperties

export function ShortcutSheet() {
  const { showShortcuts } = useSnapshot(store)
  const keys = useShortcutContext()
  const rail = useProjectRailShowing()
  if (!showShortcuts) return null
  return <ShortcutSheetBody context={{ ...keys, rail }} onClose={() => (store.showShortcuts = false)} />
}

/** The sheet for a given window, so a test can draw it for a tab, an app window, a Mac or not. */
export function ShortcutSheetBody({ context, onClose }: { context: ShortcutContext; onClose: () => void }) {
  const groups = shortcutsByGroup(context)
  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      title="Keyboard shortcuts"
      className="w-[640px] max-w-[92vw] max-h-[82vh]"
    >
      <div data-shortcut-sheet="" className="px-5 pb-4 pt-3 sm:columns-2 sm:gap-x-8">
        {groups.map(({ group, shortcuts }) => (
          // `break-inside-avoid` keeps a group in one column; the heading is the sidebar's band heading.
          <section key={group} data-shortcut-group={group} className="mb-3 break-inside-avoid">
            <h3 className="py-1 text-[11px] font-normal uppercase leading-4 tracking-wide text-muted-70">{group}</h3>
            <ul className="m-0 list-none p-0">
              {shortcuts.map((entry) => (
                <li key={entry.id} data-shortcut={entry.id} className="flex items-center gap-3 py-[5px]">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-[12.5px] leading-[17px] text-fg/90">{entry.label}</span>
                    {entry.where ? <span className="text-[11.5px] leading-[15px] text-muted-70">{entry.where}</span> : null}
                  </span>
                  <span
                    className="flex shrink-0 items-center gap-1.5"
                    aria-label={entry.chords.map((chord) => formatChord(chord, context.mac)).join(" or ")}
                  >
                    {entry.chords.map((chord, i) => (
                      <Fragment key={i}>
                        {i > 0 ? <span aria-hidden="true" className="text-[11px] text-muted-60">or</span> : null}
                        <span aria-hidden="true" className="flex items-center gap-1">
                          {chordKeys(chord, context.mac).map((key) => (
                            <kbd key={key} className={KEYCAP}>
                              {/* The cap band, not the line box, is what `items-center` centers: as a line box the
                                  glyphs rode 0.62px low in the face, every one of ⌘ ⌥ ⇧ ⏎ ↑ K I ? alike (sans,
                                  measured 2026-11-30). The rail's monogram has the same fix (ProjectRail.tsx). */}
                              <span style={CAP_BAND}>{key}</span>
                            </kbd>
                          ))}
                        </span>
                      </Fragment>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {context.appWindow ? null : (
        <p data-shortcut-sheet-tab-note="" className="m-0 border-t border-border px-5 py-3 text-[11.5px] leading-relaxed text-muted">
          In a browser tab, {formatChord(["mod", "1-9"], context.mac)} and {formatChord(["mod", ","], context.mac)} belong to the
          browser. Installed as an app, Frizz uses them to go to a project and to open Settings; here, {formatChord(["mod", "k"], context.mac)} does both.
        </p>
      )}
    </Dialog>
  )
}

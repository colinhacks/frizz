import { Maximize2 } from "lucide-react"
import { useSnapshot } from "valtio"
import { HEADER_ICON_CLASS } from "../lib/headerIcon.ts"
import { useFoldedHref } from "../lib/paneHref.ts"
import { shortcutHint } from "../lib/shortcuts.ts"
import { useShortcutContext } from "../lib/shortcutContext.ts"
import { paneProto, setPaneFolded } from "../lib/threadPane.ts"
import { AppLink } from "./AppLink.tsx"
import { Tooltip } from "./Tooltip.tsx"

// FULL SCREEN, IN THE PANE'S HEADER (maintainer 2026-12-22, bringing back what 2026-12-04 took out). It does
// what the knob beside the thread and ⌘\ do, and it is here because a thread's header is where a reader looks
// for it, and because it is a link: ⌘-click opens the thread full screen in a tab of its own.
//
// ONE GLYPH, LIT WHILE FULL SCREEN (AGENTS.md, Controls stay put). The door it replaces swapped ⤢ for ⤡ as the
// layout changed, which is why it went. The drawer and the phone's full-screen page keep that pair
// (ExpandThreadLink.tsx, CollapseThreadLink.tsx): there each half is on a page of its own, and neither ever
// turns into the other under the pointer. All three stand in the one slot in the action strip.
export function PaneFullScreenLink({ slug }: { slug: string }) {
  const { folded } = useSnapshot(paneProto)
  const href = useFoldedHref(slug, !folded)
  const keys = useShortcutContext()
  const label = folded ? "Exit fullscreen" : "Open fullscreen"
  return (
    <Tooltip label={label} shortcut={shortcutHint("fullScreen", keys)}>
      <AppLink
        href={href}
        aria-label={label}
        data-pane-full-screen={folded ? "on" : "off"}
        // A click on any icon in this strip leaves the keyboard in the prompt box below it.
        onMouseDown={(event) => event.preventDefault()}
        onNavigate={() => setPaneFolded(!folded)}
        className={`${HEADER_ICON_CLASS} data-[pane-full-screen=on]:bg-hover data-[pane-full-screen=on]:text-fg`}
      >
        <Maximize2 size={14} />
      </AppLink>
    </Tooltip>
  )
}

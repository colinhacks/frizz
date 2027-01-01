import { useSnapshot } from "valtio"
import { compactAge } from "../lib/activityTime.ts"
import { Z_CHROME } from "../lib/layers.ts"
import { BAR_PX } from "../lib/phoneHeader.ts"
import { useSavedBoardAt } from "../lib/savedBoards.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { store } from "../store.ts"
import { FAB_CLEARANCE } from "./PhoneNewThreadSheet.tsx"

/**
 * THE PHONE BOARD SAYING ITS ROWS ARE THE ONES IT KEPT (lib/savedBoards.ts), until the live board answers. Over
 * the list and above the bar, beside the + whose disc is taller, so a toast already stands clear of both. It is
 * centered while that leaves the + clear, then moves left, and only then wraps. It fades in after a placeholder's
 * 250ms: an answer faster than that never draws it.
 */
export function SavedBoardNote() {
  const savedAt = useSavedBoardAt()
  return savedAt === null ? null : <Note savedAt={savedAt} />
}

function Note({ savedAt }: { savedAt: number }) {
  const { connection } = useSnapshot(store)
  const now = useNowMs()
  return (
    <div
      role="status"
      data-saved-board-note
      className={`skeleton-reveal pointer-events-none fixed inset-x-0 ${Z_CHROME} flex justify-center pl-4`}
      style={{ bottom: `calc(${BAR_PX + 16}px + env(safe-area-inset-bottom))`, paddingRight: FAB_CLEARANCE }}
    >
      <span aria-hidden style={{ width: FAB_CLEARANCE - 16 }} />
      <span className="max-w-full shrink-0 rounded-[15px] border text-center text-balance border-border bg-elevated px-3 py-1 text-[13px] leading-5 text-muted tabular-nums shadow-md shadow-shadow-ink/20">
        {connection === "closed" ? `Disconnected · Updated ${compactAge(new Date(savedAt).toISOString(), now)}` : "Updating…"}
      </span>
    </div>
  )
}

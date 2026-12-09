import { Clock } from "lucide-react"
import { useThreadTimer } from "../hooks.ts"
import { formatAgo, formatCompactElapsed } from "../lib/durationLabels.ts"
import { useInnerHtml } from "../lib/innerHtml.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { Sheet } from "./ui/Sheet.tsx"
import { SheetHeader } from "./ui/SheetHeader.tsx"
import { DrawerField } from "./ui/DrawerField.tsx"
import { InsetCopyBlock } from "./ui/InsetCopyBlock.tsx"
import { BLOCK_RADIUS } from "./TranscriptCard.tsx"
import { Bone, useSkeletonReveal } from "./Skeleton.tsx"

/**
 * A TIMER'S DRAWER (2026-11-12). Its row opened nothing until then, while a shell's and a monitor's each
 * opened theirs (maintainer: "Seems weird that you can open up a shell but not a monitor"), so the one
 * place to read a timer was a tooltip holding its whole prompt.
 *
 * One field after another, each under the same label (ui/DrawerField): the worker's Description first —
 * the few words `frizzctl timer set --description` asks for, written for the human — then when it Fires
 * and was Set, then the Prompt, rendered, which is written to the worker's future self and sent to it
 * word for word. The header names the kind and reads the countdown, so the description is not drawn
 * twice (maintainer 2026-11-13, of a header-titled first version: "Description should probably be first").
 *
 * Read from the timer's own row (router `threadTimer`), not the board, so the drawer still reads once the
 * timer has fired or been cancelled: the board lists only armed timers. Read-only, unlike a monitor's
 * drawer: nothing would tell the worker its timer was cancelled under it.
 */
export function TimerSheet({
  id,
  slug,
  timerId,
  depth,
  widthDepth,
}: {
  id: number
  slug: string
  timerId: string
  /** The row's label, kept by the drawer stack to name the drawer; the body reads the timer itself. */
  label: string
  depth: number
  widthDepth: number
}) {
  const query = useThreadTimer(slug, timerId)
  const timer = query.data
  const now = useNowMs()
  const html = useMarkdownHtml(timer?.prompt ?? "")
  const inner = useInnerHtml(html)

  const fireMs = Date.parse(timer?.fireAt ?? "")
  const stateLabel = !timer
    ? ""
    : timer.state === "armed"
      ? fireMs > now ? `in ${formatCompactElapsed(fireMs - now)}` : "firing…"
      : timer.state === "fired"
        ? `fired ${formatAgo(timer.settledAt ?? timer.fireAt, now)}`
        : "cancelled"
  const unavailable = query.isError || timer === null

  return (
    <Sheet id={id} depth={depth} widthDepth={widthDepth}>
      {(close) => (
        <>
          <SheetHeader
            title="Timer"
            icon={<Clock aria-hidden size={14} className="shrink-0 text-muted-60" />}
            meta={stateLabel ? <span data-timer-state className="shrink-0 whitespace-nowrap text-[11.5px] text-muted-60">{stateLabel}</span> : undefined}
            onClose={close}
          />
          <div data-scroll-view="one" className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
            {unavailable ? (
              <div className="flex h-full items-center justify-center px-8 text-center text-[13px] text-muted">This timer is no longer available.</div>
            ) : (
              <div className="flex flex-col gap-6">
                {timer?.description && (
                  <DrawerField label="Description">
                    <p data-timer-description className="text-[14px] leading-relaxed text-fg">{timer.description}</p>
                  </DrawerField>
                )}
                <div data-timer-when className="flex flex-wrap gap-x-12 gap-y-6">
                  {timer ? (
                    <>
                      <DrawerField label={timer.state === "fired" ? "Fired" : timer.state === "cancelled" ? "Was due" : "Fires"}>
                        <p className={READING_CLASS}>{clockTime(fireMs, now)}</p>
                      </DrawerField>
                      <DrawerField label="Set">
                        <p className={READING_CLASS}>{formatAgo(timer.createdAt, now)}</p>
                      </DrawerField>
                      {timer.state === "cancelled" && timer.settledAt ? (
                        <DrawerField label="Cancelled">
                          <p className={READING_CLASS}>{formatAgo(timer.settledAt, now)}</p>
                        </DrawerField>
                      ) : null}
                    </>
                  ) : query.isLoading ? (
                    <TimerReadingsSkeleton />
                  ) : null}
                </div>
                <DrawerField label="Prompt">
                  <InsetCopyBlock text={timer?.prompt ?? null} label="Copy prompt">
                    {/* Prose fills every line to the edge, so its right padding clears the copy icon (a command's
                        block lets the icon overlay its first line, as every code block's does). */}
                    {timer ? (
                      <div data-timer-prompt className={`md-body ${BLOCK_RADIUS} border border-border bg-inset py-3 pl-4 pr-9 text-[13px]`} dangerouslySetInnerHTML={inner} />
                    ) : (
                      <div data-timer-prompt className={`${BLOCK_RADIUS} border border-border bg-inset py-3 pl-4 pr-9 text-[13px]`}>
                        {query.isLoading ? <TimerPromptSkeleton /> : null}
                      </div>
                    )}
                  </InsetCopyBlock>
                </DrawerField>
              </div>
            )}
          </div>
        </>
      )}
    </Sheet>
  )
}

// A reading under a field label: when it fires, when it was set.
const READING_CLASS = "text-[13px] text-fg/85"

// THE TIMER ON ITS WAY: its Fires and Set readings and its prompt's first lines, in the places they land, in
// the type they are set in (AGENTS.md § Loading states). They were a "Loading…" line in each place, which a
// local read replaced two frames later; a placeholder shows nothing for its first 250ms, so it never shows
// on a read that fast, and draws bones on one that is not.
const TIMER_LOADER_LABEL = "Loading timer"

function TimerReadingsSkeleton() {
  const reveal = useSkeletonReveal(TIMER_LOADER_LABEL)
  return (["Fires", "Set"] as const).map((label, i) => (
    <div key={label} role={i === 0 ? "status" : undefined} aria-label={i === 0 ? TIMER_LOADER_LABEL : undefined} className="skeleton-reveal" style={reveal}>
      <DrawerField label={label}>
        <span className={`flex h-[1lh] items-center ${READING_CLASS}`}><Bone className="h-2.5 rounded-full" style={{ width: i === 0 ? 88 : 56 }} /></span>
      </DrawerField>
    </div>
  ))
}

function TimerPromptSkeleton() {
  const reveal = useSkeletonReveal(TIMER_LOADER_LABEL)
  return (
    <div className="skeleton-reveal leading-relaxed" style={reveal}>
      {["94%", "61%"].map((width) => (
        <span key={width} className="flex h-[1lh] items-center"><Bone className="h-2.5 rounded-full" style={{ width }} /></span>
      ))}
    </div>
  )
}

/** "3:45 PM" today, "Fri 3:45 PM" within the week, "Nov 20, 3:45 PM" past that — in the reader's locale. */
function clockTime(ms: number, now: number): string {
  if (!Number.isFinite(ms)) return ""
  const at = new Date(ms)
  const sameDay = at.toDateString() === new Date(now).toDateString()
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  if (sameDay) return `today at ${time}`
  if (Math.abs(ms - now) < 6 * 24 * 60 * 60_000) return `${at.toLocaleDateString(undefined, { weekday: "short" })} at ${time}`
  return `${at.toLocaleDateString(undefined, { month: "short", day: "numeric" })} at ${time}`
}

import { useEffect, useRef, type ReactNode } from "react"
import { Radio, RefreshCw, TerminalSquare } from "lucide-react"
import { useBackgroundShellOutput, useMonitorOutput } from "../hooks.ts"
import { monitorEventsText } from "../lib/monitorEventsText.ts"
import { elapsedSince, formatAgo } from "../lib/durationLabels.ts"
import { Sheet } from "./ui/Sheet.tsx"
import { SheetHeader } from "./ui/SheetHeader.tsx"
import { BLOCK_RADIUS } from "./TranscriptCard.tsx"
import { CodeBody } from "./CodeBody.tsx"
import { DrawerField } from "./ui/DrawerField.tsx"
import { InsetCopyBlock } from "./ui/InsetCopyBlock.tsx"
import { LiveDot } from "./LiveDot.tsx"
import { Bone, useSkeletonReveal } from "./Skeleton.tsx"

// Shared by the command block and its no-command fallback so the two cannot drift apart.
const commandBlockClass = `font-mono-keep overflow-x-auto whitespace-pre-wrap break-words ${BLOCK_RADIUS} border border-border bg-bg/75 px-4 py-2.5 text-[12px] leading-relaxed text-fg/85`

// THE COMMAND ON ITS WAY: a bone on the command block's first line, which a placeholder shows only past its
// first 250ms (AGENTS.md § Loading states). It read "Loading…", and the output box under it read "No output
// yet." until the read landed, a claim made before anything was known; the box now waits empty.
const SHELL_LOADER_LABEL = "Loading the command"

function CommandLineSkeleton() {
  const reveal = useSkeletonReveal(SHELL_LOADER_LABEL)
  return (
    <span role="status" aria-label={SHELL_LOADER_LABEL} className="skeleton-reveal flex h-[1lh] items-center" style={reveal}>
      <Bone className="h-2.5 w-3/5 rounded-full" />
    </span>
  )
}

export function BackgroundShellSheet({
  id,
  slug,
  shellId,
  label,
  startedAt,
  monitor: monitorHint,
  depth,
  widthDepth,
}: {
  id: number
  slug: string
  shellId: string
  label: string
  startedAt?: string
  /** The row was a Claude Code Monitor (BgShellView.monitor), so the header reads as one before the first fetch. */
  monitor?: boolean
  depth: number
  widthDepth: number
}) {
  const query = useBackgroundShellOutput(slug, shellId)
  const state = query.data?.state

  // A CLAUDE CODE MONITOR opens this drawer too (2026-11-12). It has no output file; what it has is the
  // events it delivered to the worker, which the server keeps from the transcript and answers as `events`
  // (null for every other shell). They render as the output does, one per entry, each led by the time it
  // arrived (lib/monitorEventsText), under an "Events" heading. Not MonitorSheet, which is the drawer for
  // a monitor FRIZZ runs (command-watch.ts) and reads a log the server writes itself.
  const events = query.data?.events
  const isMonitor = events != null || monitorHint === true
  const eventCount = events ? events.length + (query.data?.eventsDropped ?? 0) : 0
  const eventsLabel = events ? `${eventCount} event${eventCount === 1 ? "" : "s"}` : ""

  const age = elapsedSince(startedAt)
  const baseStateLabel = state === "running" ? `running${age ? ` ${age}` : ""}` : state === "done" ? "finished" : state === "gone" ? "unavailable" : ""
  const stateLabel = isMonitor && eventsLabel && state !== "gone" ? [baseStateLabel, eventsLabel].filter(Boolean).join(" · ") : baseStateLabel
  const unavailable = query.isError || state === "gone"

  return (
    <OutputSheet
      id={id}
      depth={depth}
      widthDepth={widthDepth}
      kind="background-shell"
      // A Claude Code Monitor's label is its required `description`, so its drawer reads as a Frizz
      // monitor's does: the kind in the header, the description as the first field. A shell's label may
      // be a summary of its command rather than anything the worker wrote, so it stays the title.
      title={isMonitor ? "Monitor" : label}
      description={isMonitor ? label : undefined}
      icon={isMonitor
        ? <Radio aria-hidden size={14} className="shrink-0 text-muted-60" />
        : <TerminalSquare aria-hidden size={14} className="shrink-0 text-muted-60" />}
      stateLabel={stateLabel}
      command={query.data?.command}
      output={events ? monitorEventsText(events, query.data?.eventsDropped ?? 0) : query.data?.output ?? ""}
      outputHeading={isMonitor ? "Events" : undefined}
      truncated={query.data?.truncated === true}
      running={state === "running"}
      loading={query.isLoading}
      unavailable={unavailable}
      unavailableText={isMonitor ? "This monitor's events are no longer available." : "Background shell output is no longer available."}
      noCommandText={isMonitor ? "Command unavailable for this monitor." : "Command unavailable for this background operation."}
      emptyText={isMonitor
        ? (state === "done" ? "It delivered no events." : "No events yet.")
        : (state === "done" ? "No output was captured." : "No output yet.")}
    />
  )
}

/**
 * A MONITOR's drawer (2026-11-03): the same sheet as a background shell's, because a monitor IS a shell
 * the server runs — its row opens onto the script and everything it printed, stdout and stderr together,
 * the lines that woke the worker and the ones that did not. The server keeps that log (command-watch.ts,
 * monitorOutputSink); this reads it, polling while the script runs.
 *
 * A CHECK (`frizzctl monitor add --every`) opens it too, since 2026-11-12 — its row opened nothing until
 * then, and the one place to read why it had not passed was a tooltip. The server keeps no log of a check,
 * only what its LAST run printed, so that is the output, under a heading that says so.
 *
 * Neither drawer can stop what it shows (2026-12-04): the reader tells the worker, which owns its shells
 * and monitors. See AGENTS.md § Prompt first.
 */
export function MonitorSheet({
  id,
  slug,
  monitorId,
  label,
  depth,
  widthDepth,
}: {
  id: number
  slug: string
  monitorId: string
  label: string
  depth: number
  widthDepth: number
}) {
  const query = useMonitorOutput(slug, monitorId)
  const data = query.data

  const check = data?.check ?? null
  const events = data ? `${data.events} event${data.events === 1 ? "" : "s"}` : ""
  const runs = check ? `${check.runs} check${check.runs === 1 ? "" : "s"}` : ""
  const age = elapsedSince(data?.startedAt ?? undefined)
  const stateLabel = check
    ? data?.state === "running" ? [`every ${check.every}`, runs].join(" · ") : [data?.ended ?? "ended", runs].join(" · ")
    : data?.state === "running"
      ? [`running${age ? ` ${age}` : ""}`, events].join(" · ")
      : data?.state === "ended"
        ? [data.ended ?? "ended", events].join(" · ")
        : data?.state === "gone" ? "unavailable" : ""
  const unavailable = query.isError || data?.state === "gone"
  const lastRun = check?.lastRun ?? null

  return (
    <OutputSheet
      id={id}
      depth={depth}
      widthDepth={widthDepth}
      kind="monitor"
      // The kind in the header and the description as the first field, as a timer's drawer. A monitor
      // registered before descriptions were asked for (2026-11-12) has none, so its label stays the title.
      title={data && !data.description ? label : "Monitor"}
      description={data?.description || undefined}
      icon={check
        ? <RefreshCw aria-hidden size={14} className="shrink-0 text-muted-60" />
        : <Radio aria-hidden size={14} className="shrink-0 text-muted-60" />}
      stateLabel={stateLabel}
      command={data?.command}
      output={data?.output ?? ""}
      truncated={data?.truncated === true}
      running={!check && data?.state === "running"}
      loading={query.isLoading}
      unavailable={unavailable}
      unavailableText="This monitor is no longer available."
      noCommandText="Script unavailable for this monitor."
      emptyText={check
        ? lastRun ? "It printed nothing." : "No check has finished yet."
        : data?.state === "ended" ? "It printed nothing." : "Nothing printed yet."}
      // A check's heading names WHICH run the output is, and how it ended: it is the last of many, and
      // the next one replaces it.
      outputHeading={check ? "Last check" : undefined}
      // WHAT IT DOES, in a sentence, since a command alone does not say what Frizz does with it.
      intro={!data || unavailable
        ? undefined
        : check
          ? data.state === "running"
            ? `Frizz runs this every ${check.every} until it exits 0, then wakes the worker. It gives up ${untilLabel(check.expiresAt)}.`
            : `Frizz ran this every ${check.every} until it exited 0, then woke the worker.`
          : "Frizz keeps this script running, and every line it prints wakes the worker."}
      outputNote={lastRun ? `${checkRunClause(lastRun)} · ${formatAgo(lastRun.at)}` : undefined}
    />
  )
}

/** "at 8:00 PM" today, "on Fri at 8:00 PM" past that — when a check gives up, in the reader's locale. */
function untilLabel(iso: string): string {
  const at = new Date(iso)
  if (!Number.isFinite(at.getTime())) return "when its time runs out"
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  return at.toDateString() === new Date().toDateString() ? `at ${time}` : `on ${at.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} at ${time}`
}

/** "exited 1", "timed out", … — how one check ended, as the awaiting card's tooltip says it. */
function checkRunClause(run: { outcome: "exit" | "timeout" | "signal" | "error"; exitCode: number | null }): string {
  if (run.outcome === "exit") return run.exitCode === 0 ? "passed" : `exited ${run.exitCode}`
  if (run.outcome === "timeout") return "timed out"
  if (run.outcome === "signal") return "killed by a signal"
  return "could not start"
}

/** The sheet both drawers draw: a header with the state, the command, and the output. */
function OutputSheet({
  id,
  depth,
  widthDepth,
  kind,
  title,
  icon,
  stateLabel,
  command,
  output,
  truncated,
  running,
  loading,
  unavailable,
  unavailableText,
  noCommandText,
  emptyText,
  outputHeading = "Output",
  outputNote,
  description,
  intro,
}: {
  id: number
  depth: number
  widthDepth: number
  /** Names the data attributes (`data-background-shell-output`, `data-monitor-output`, …). */
  kind: "background-shell" | "monitor"
  title: string
  icon: ReactNode
  stateLabel: string
  command: string | null | undefined
  output: string
  truncated: boolean
  running: boolean
  loading: boolean
  unavailable: boolean
  unavailableText: string
  noCommandText: string
  emptyText: string
  /** The output section's heading, "Output" unless the drawer says which output it is ("Last check"). */
  outputHeading?: string
  /** A reading beside that heading — a check's "exited 1 · 3m ago". */
  outputNote?: string
  /** The worker's description, the drawer's first field — set where the header names the kind instead
   *  (a monitor's drawer), so it is not drawn twice. */
  description?: string
  /** One sentence under the command saying what Frizz does with it (a monitor's drawer). */
  intro?: string
}) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const attr = (part: string) => ({ [`data-${kind}-${part}`]: "" }) as Record<`data-${string}`, string>

  // Follow live output only while the reader remains close to the bottom; inspecting earlier lines
  // must not be interrupted by the next 1.5s poll.
  useEffect(() => {
    const element = scrollerRef.current
    if (!element) return
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    if (distance < 160) element.scrollTop = element.scrollHeight
  }, [output])

  return (
    <Sheet id={id} depth={depth} widthDepth={widthDepth}>
      {(close) => (
        <>
          <SheetHeader
            title={title}
            icon={icon}
            meta={stateLabel ? <span className="shrink-0 whitespace-nowrap text-[11.5px] text-muted-60">{stateLabel}</span> : undefined}
            onClose={close}
          />

          <div data-scroll-view="one" ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
            {unavailable ? (
              <div className="flex h-full items-center justify-center px-8 text-center text-[13px] text-muted">{unavailableText}</div>
            ) : (
              // The drawer body is NEVER gated behind a full-height spinner: a slow first fetch (HTTP pool
              // contention on a busy instance) then reads as "stuck rendering forever" behind a context-free
              // spinner, when the truth is simply "no output has arrived yet". Render the structure up front and
              // state the real situation in the output pane — the <pre> itself lays out a full 512 KB in <35ms,
              // so nothing here is slow to render; the wait is always for the data, and we say so.
              <div className="flex flex-col gap-5">
                {description && (
                  <DrawerField label="Description">
                    <p {...attr("description")} className="text-[14px] leading-relaxed text-fg">{description}</p>
                  </DrawerField>
                )}
                <DrawerField label="Command">
                  {/* Highlighted only when there IS a command: the fallbacks below are prose, and
                      painting "Command unavailable for this background operation." in shell grammar
                      would colour a sentence as though it were a script. */}
                  <InsetCopyBlock text={command || null} label="Copy command">
                    {command ? (
                      <CodeBody {...attr("command")} text={command} language="bash" className={commandBlockClass} />
                    ) : (
                      <pre {...attr("command")} className={commandBlockClass}>{loading ? <CommandLineSkeleton /> : noCommandText}</pre>
                    )}
                  </InsetCopyBlock>
                  {/* Helper text under the value, as a form's: "this" is the command just above it. A line
                      of its own between two fields read as a field with no label. */}
                  {intro && <p {...attr("intro")} className="mt-2 text-[12.5px] leading-relaxed text-muted-60">{intro}</p>}
                </DrawerField>
                <DrawerField
                  label={outputHeading}
                  asideAlign="inline"
                  aside={(running || outputNote || truncated) && (
                    <>
                      {running && <LiveDot aria-hidden hue="shell" data-running-indicator={kind === "monitor" ? "monitor-drawer" : "shell-drawer"} />}
                      {outputNote && <span {...attr("output-note")} className="text-[12px] text-muted-60">{outputNote}</span>}
                      {truncated && <span className="text-[12px] text-muted-50">Showing latest 512 KB</span>}
                    </>
                  )}
                >
                  {output ? (
                    <pre {...attr("output")} className={`font-mono-keep min-h-40 whitespace-pre-wrap break-words ${BLOCK_RADIUS} border border-border bg-inset px-4 py-3 text-[12px] leading-relaxed text-fg/85`}>{output}</pre>
                  ) : (
                    <div {...attr("output")} className={`flex min-h-40 items-center justify-center ${BLOCK_RADIUS} border border-border bg-inset px-4 text-center text-[12px] text-muted-60`}>
                      {loading ? null : emptyText}
                    </div>
                  )}
                </DrawerField>
              </div>
            )}
          </div>
        </>
      )}
    </Sheet>
  )
}

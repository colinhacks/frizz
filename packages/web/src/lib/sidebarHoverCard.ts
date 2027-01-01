import { ACP_MODEL_PREFIX, ANTIGRAVITY_MODEL_PREFIX, OPENCODE_MODEL_PREFIX, type ClaudeModel, type CodexModel, type ThreadView } from "@frizz/shared"
import { isActivelyRunning, lastActiveLabelAt, sessionIndicatorKind, type SessionIndicatorKind } from "../groups.ts"
import { providerNameFor } from "../components/providerMark.ts"
import { hasContextReading } from "../components/ContextMeter.tsx"
import { relativeAge } from "./activityTime.ts"
import { liveAgentCount, rowSecondLine, type RowLine } from "./mobileBoardRow.ts"
import { claudeModelOptions, codexModelFor, effortLabel } from "./options.ts"
import { keyProject } from "./threadKey.ts"

/** Off the window's edges. Less than the 12px the sidebar's last row stops short of its foot, so a card lifted
 *  there still has straight edge, above its rounded corner, level with that row for the arrow to stand on. */
const EDGE_PX = 8
/** How far the arrow stands out of the card: half the diagonal of its 10px square. */
export const ARROW_PX = 7
/** The arrow's tip stops this short of the row it points at. */
const TIP_GAP_PX = 2
/** The card's top edge to its own first line: its border, its padding and half of a 16px line. */
const CARD_LINE_PX = 20
/** The arrow keeps this far from the card's corners, clear of their 9px radius. */
const ARROW_INSET_PX = 16

export interface Rect {
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
}

/** A row, and the center of its status mark: level with its first line, and what the arrow points at. Measured,
 *  because the rows are not one shape: a child thread's is shorter and indented under its parent's, and All
 *  projects puts a project's square before the mark. */
export interface HoverCardRow extends Rect {
  mark: { x: number; y: number }
}

export interface HoverCardPlacement {
  left: number
  top: number
  side: "right" | "bottom" | "top"
  /** The arrow's center along the card's edge nearest the row: from the card's top, or from its left where the card stands above or below. */
  arrow: number
}

/**
 * Place the thread hover card against its row: to the right, with the arrow's tip at the row's edge and the
 * row's first line, the arrow and the card's first line all level. Near the window's foot the card is lifted
 * to stay on screen, and the arrow stays with the row. Where the right side has no room (a narrow window whose
 * rail spans it) the card goes below the row, or above.
 *
 * It stood 24px past the whole rail until 2026-12-22, in the next column and 31px from the row, which read as
 * the thread's own rather than the row's (maintainer). It still clears the rail's scrollbar, which a pointer
 * on a row must be able to reach.
 */
export function placeSidebarHoverCard(
  row: HoverCardRow,
  rail: Rect | null,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
): HoverCardPlacement {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)))
  const gap = TIP_GAP_PX + ARROW_PX
  const beside = Math.max(row.right + gap, rail ? rail.right + TIP_GAP_PX : 0)
  if (beside + card.width <= viewport.width - EDGE_PX) {
    const line = row.mark.y
    const top = Math.round(clamp(line - CARD_LINE_PX, EDGE_PX, viewport.height - EDGE_PX - card.height))
    return { left: Math.round(beside), top, side: "right", arrow: clamp(line - top, ARROW_INSET_PX, card.height - ARROW_INSET_PX) }
  }
  const left = Math.round(clamp(row.left, EDGE_PX, viewport.width - EDGE_PX - card.width))
  const arrow = clamp(row.mark.x - left, ARROW_INSET_PX, card.width - ARROW_INSET_PX)
  const below = row.bottom + gap
  if (below + card.height <= viewport.height - EDGE_PX) {
    return { left, top: Math.round(below), side: "bottom", arrow }
  }
  const above = row.top - card.height - gap
  return {
    left,
    top: Math.round(clamp(above, EDGE_PX, viewport.height - EDGE_PX - card.height)),
    side: above >= EDGE_PX ? "top" : "bottom",
    arrow,
  }
}

/** How much taller than the card the way to it is, at each end: a hand reaching for a corner overshoots. */
const REACH_SLACK_PX = 8

/**
 * Is a pointer that left the open row at `from`, and is now at `at`, on its way to the card standing to the
 * right? The way there is the triangle from where it left to the card's near edge. A card lifted clear of the
 * window's foot is reached diagonally, across the rows above, and those rows must not take the card over.
 */
export function headedForCard(from: { x: number; y: number }, at: { x: number; y: number }, card: Pick<Rect, "left" | "top" | "bottom">): boolean {
  const run = card.left - from.x
  const gone = at.x - from.x
  if (run <= 0 || gone <= 0 || gone > run) return false
  const share = gone / run
  const highest = from.y + (card.top - REACH_SLACK_PX - from.y) * share
  const lowest = from.y + (card.bottom + REACH_SLACK_PX - from.y) * share
  return at.y >= highest && at.y <= lowest
}

/**
 * Format a thread's model and reasoning effort from the fields `ThreadView` already holds plus any
 * already-cached model catalog, without firing a per-hover RPC. Uses the house `›` effort separator
 * (never a middot).
 */
export function formatHoverModelLabel(
  t: Pick<ThreadView, "backend" | "model" | "effort" | "runningModelLabel">,
  catalog?: { claudeModels?: readonly ClaudeModel[]; codexModels?: readonly CodexModel[] },
): string | null {
  const provider = providerNameFor(t.backend, t.model)
  const rawModel = t.model?.trim()
  const rawEffort = t.effort?.trim()
  let modelName: string | null = t.runningModelLabel?.trim() || null

  if (!modelName && rawModel) {
    if (t.backend === "codex") {
      modelName = codexModelFor(rawModel, catalog?.codexModels ?? [])?.displayName ?? rawModel
    } else if (t.backend === "antigravity" || rawModel.startsWith(ANTIGRAVITY_MODEL_PREFIX)) {
      const slug = rawModel.startsWith(ANTIGRAVITY_MODEL_PREFIX) ? rawModel.slice(ANTIGRAVITY_MODEL_PREFIX.length) : rawModel
      modelName = slug || provider
    } else if (t.backend === "opencode" || rawModel.startsWith(OPENCODE_MODEL_PREFIX)) {
      const slug = rawModel.startsWith(OPENCODE_MODEL_PREFIX) ? rawModel.slice(OPENCODE_MODEL_PREFIX.length) : rawModel
      modelName = slug || provider
    } else if (t.backend === "acp" || rawModel.startsWith(ACP_MODEL_PREFIX)) {
      modelName = provider
    } else {
      const claudeMatch = claudeModelOptions(catalog?.claudeModels).find((o) => o.value === rawModel)
      modelName = claudeMatch ? claudeMatch.label : rawModel
    }
  }

  // Prefix "Claude" for short family names ("Opus 4.6" → "Claude Opus 4.6") when the name does not
  // already carry the provider word, keeping every backend equally scannable in the footer.
  let base = modelName
  if (base && t.backend === "claude" && !/^claude\b/i.test(base)) base = `Claude ${base}`
  if (!base) base = t.backend ? provider : null
  if (!base) return null

  const effort = rawEffort ? effortLabel(rawEffort) : null
  return effort ? `${base} › ${effort}` : base
}

export interface SidebarHoverCardData {
  headline: string
  subHeadlines: readonly string[]
  detailLead: string | null
  detailText: string | null
  age: string | null
  modelLabel: string | null
  contextPercent: number | null
  projectSlug: string | undefined
}

function normalizeForDupCheck(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
}

function detailRepeatsHeadline(line: RowLine, headLines: readonly string[]): boolean {
  const combined = normalizeForDupCheck([line.lead, line.text].filter(Boolean).join(" "))
  if (!combined) return true
  if (combined === "snoozed by you" && headLines.some((h) => /snoozed/i.test(h))) return true
  // A wait's line is what it waits on behind its kind ("PR acme/app#391"), and the headline names the same thing.
  const named = combined.replace(/^(?:pr|issue|run|monitor) /, "")
  if (combined === "waiting on a timer" && headLines.some((h) => /waiting on a timer/i.test(h))) return true
  for (const h of headLines) {
    const nh = normalizeForDupCheck(h)
    if (nh.includes(named)) return true
  }
  return false
}

/**
 * Derive every display field of the sidebar row hover popover from one thread snapshot and the indicator
 * tip `Sidebar.tsx` already derives for that row's status mark, so the status box and hover popover
 * never tell two different stories.
 */
export function buildSidebarHoverCardData(
  t: ThreadView,
  opts: {
    indicatorTip: string | null
    legacy?: boolean
    nowMs?: number
    projectDir?: string
    claudeModels?: readonly ClaudeModel[]
    codexModels?: readonly CodexModel[]
  },
): SidebarHoverCardData {
  const nowMs = opts.nowMs ?? Date.now()
  const rawTip = opts.indicatorTip?.trim() ?? ""
  const [headBlock = "", ...proseParts] = rawTip ? rawTip.split("\n\n") : [""]
  const headLines = headBlock.split("\n").map((l) => l.trim()).filter(Boolean)
  const headline = headLines[0] ?? "At rest"
  const subHeadlines = headLines.slice(1)
  const fenceProse = proseParts.map((p) => p.trim()).filter(Boolean).join(" ")

  let detailLead: string | null = null
  let detailText: string | null = fenceProse || null

  if (!detailText && !opts.legacy) {
    const kind: SessionIndicatorKind = sessionIndicatorKind(t)
    const inMotion = isActivelyRunning(t)
    const second = rowSecondLine(t, kind, inMotion, nowMs, opts.projectDir)
    if (second && !detailRepeatsHeadline(second, headLines)) {
      detailLead = second.lead ?? null
      detailText = second.text
    }
  }

  // If a running row has active sub-agents and no specific live-tool / fence line, name the active work.
  if (!detailText && !opts.legacy) {
    const runningSubs = (t.subAgents ?? []).filter((s) => s.state === "running")
    if (runningSubs.length === 1) {
      detailText = `Sub-agent running: ${runningSubs[0]!.label}`
    } else if (runningSubs.length > 1) {
      detailText = `${liveAgentCount(t)} sub-agents running`
    }
  }

  const at = lastActiveLabelAt(t) ?? t.spawnedAt
  const age = relativeAge(at, nowMs)
  const modelLabel = opts.legacy ? null : formatHoverModelLabel(t, { claudeModels: opts.claudeModels, codexModels: opts.codexModels })
  const contextPercent = !opts.legacy && hasContextReading(t)
    ? Math.max(0, Math.min(100, Math.floor((t.context!.tokens / t.context!.window) * 100)))
    : null

  return {
    headline,
    subHeadlines,
    detailLead,
    detailText,
    age,
    modelLabel,
    contextPercent,
    projectSlug: keyProject(t.id),
  }
}

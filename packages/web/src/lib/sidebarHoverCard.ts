import { ACP_MODEL_PREFIX, ANTIGRAVITY_MODEL_PREFIX, OPENCODE_MODEL_PREFIX, type ClaudeModel, type CodexModel, type ThreadView } from "@frizz/shared"
import { isActivelyRunning, lastActiveLabelAt, sessionIndicatorKind, type SessionIndicatorKind } from "../groups.ts"
import { providerNameFor } from "../components/providerMark.ts"
import { hasContextReading } from "../components/ContextMeter.tsx"
import { relativeAge } from "./activityTime.ts"
import { liveAgentCount, rowSecondLine, type RowLine } from "./mobileBoardRow.ts"
import { claudeModelOptions, codexModelFor, effortLabel } from "./options.ts"
import { keyProject } from "./threadKey.ts"

const EDGE_PX = 12
const RAIL_GAP_PX = 24
const VERTICAL_NUDGE_PX = 6
const FALLBACK_GAP_PX = 6

export interface Rect {
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
}

export interface HoverCardPlacement {
  left: number
  top: number
  side: "right" | "bottom" | "top"
}

/**
 * Place the thread hover card to the right of the sidebar rail, level with the hovered row's top less
 * 6px (matching Tooltip.tsx `placeBubble`), clamped inside the viewport. On narrow stacked layouts where
 * the rail spans the viewport and the right side has no room, flip below (or above) the row.
 */
export function placeSidebarHoverCard(
  row: Rect,
  rail: Rect | null,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
): HoverCardPlacement {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)))
  const anchorRight = rail ? Math.max(rail.right, row.right) : row.right
  const rightLeft = anchorRight + RAIL_GAP_PX
  if (rightLeft + card.width <= viewport.width - EDGE_PX) {
    return {
      left: Math.round(rightLeft),
      top: Math.round(clamp(row.top - VERTICAL_NUDGE_PX, EDGE_PX, viewport.height - EDGE_PX - card.height)),
      side: "right",
    }
  }
  const stackedLeft = Math.round(clamp(row.left, EDGE_PX, viewport.width - EDGE_PX - card.width))
  const belowTop = row.bottom + FALLBACK_GAP_PX
  if (belowTop + card.height <= viewport.height - EDGE_PX) {
    return { left: stackedLeft, top: Math.round(belowTop), side: "bottom" }
  }
  const aboveTop = row.top - card.height - FALLBACK_GAP_PX
  return {
    left: stackedLeft,
    top: Math.round(clamp(aboveTop, EDGE_PX, viewport.height - EDGE_PX - card.height)),
    side: aboveTop >= EDGE_PX ? "top" : "bottom",
  }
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
  if (combined === "waiting on a timer" && headLines.some((h) => /waiting on a timer/i.test(h))) return true
  for (const h of headLines) {
    const nh = normalizeForDupCheck(h)
    if (nh === combined || nh.includes(combined)) return true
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

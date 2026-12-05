import { proxy, subscribe } from "valtio"
import type { QueueDirection } from "../groups.ts"
import { DEFAULT_SNOOZE_PRESET, isSnoozePreset, type SnoozePreset } from "./snooze.ts"

// Client-only VIEW preferences — persisted in localStorage, never in the server Settings schema
// (that's operator dispatch config; this is how one browser likes to render). Seeded synchronously
// from localStorage so the first paint already reflects the saved choice, then mirrored back on
// every change. Components read via useSnapshot(prefs).
const KEY = "frizz.prefs.v1"

export interface Prefs {
  // The PHONE's snooze length: the duration the board's swipe snoozes for, set in Settings and by a pick
  // in the ⋯ sheet. The desktop snooze menu neither reads nor writes it — every click there lists every
  // preset (SnoozeMenu.tsx), because a remembered default made one click mean different spans on
  // different days. A custom date is deliberately one-off and never overwrites this reusable preset.
  snoozePreset: SnoozePreset
  // Direction the Needs-you queue + the sidebar's rested band order by. FIFO (default) surfaces the
  // longest-waiting item first so the human cycles through everything; LIFO surfaces the most recently
  // active first. See groups.ts orderQueue.
  queueOrder: QueueDirection
  // What the PHONE's Queue tab lists (Settings › Queue › Show): every waiting thread, or only the ones asking
  // for an answer (`needsAction`). The maintainer kept the Queue one list on 2026-12-02 and put a filter
  // behind the gear rather than splitting the tab (colinhacks/frizz#176 split it three ways). The desktop
  // cue has no such filter, so it neither reads nor writes this.
  phoneQueueShow: PhoneQueueShow
  // Whether the PHONE board's ‹ to the Projects page wears every other open project's asks (Settings › Queue
  // › Other projects' asks). Off by default: a project's board shows that project alone, and the other
  // projects' asks wait on the Projects page's rows (maintainer 2026-12-03, removing the badge: "That's part
  // of focus"). On, for a phone that would rather see from any board that another project needs it. The
  // desktop has no ‹, so it neither reads nor writes this.
  phoneOtherAsks: boolean
  // The fullscreen rail's collapsible file groups — each folds independently so opening Scratch files
  // never expands a 500-file Changes tree above it (maintainer 2026-12-01). Open by default, and
  // remembered here rather than in the store because a long list folded once stays folded across
  // threads and reloads.
  railFilesCollapsed: boolean
  railChangesCollapsed: boolean
  railScratchCollapsed: boolean
  // The prompt box's on-device dictation microphone (lib/dictation.ts). On by default; off for an
  // operator who dictates with a system-wide tool and does not want a second microphone in the box
  // (maintainer 2026-10-10, using Wispr Flow).
  dictation: boolean
  // Long lines in code blocks and Edit diffs wrap (the default, maintainer 2026-10-13: "code blocks
  // should auto-wrap, just like the prompt box") or keep to one line and scroll their block sideways.
  // lib/codeWrap.ts mirrors it onto <html>, where the stylesheet reads it.
  wrapCode: boolean
  // MCP servers the operator told the prompt box's plug menu to IGNORE: `<backend>:<server>` → the state
  // it was in when ignored. An ignored server keeps its row (dimmed, last) but no longer puts the dot on
  // the plug — until its state changes, when the entry is dropped (components/McpPlug.tsx). Per browser,
  // like the rest of this file: it decides what this window draws, not what the agent mounts.
  mcpIgnored: Record<string, string>
  // The most a thread's column grows to when the window has room for it, set in Settings (maintainer
  // 2026-11-18, closing colinhacks/frizz#77: "There is no value in having the pane be that wide … it just
  // still has a somewhat opinionated max width"). Three fixed steps, never a dragged width: the px are in
  // lib/fullLayout.ts THREAD_WIDTH_PX. Per browser, because the right width is the screen's.
  threadWidth: ThreadWidth
}

export type ThreadWidth = "standard" | "wide" | "widest"

export type PhoneQueueShow = "all" | "asks"

export function isPhoneQueueShow(v: unknown): v is PhoneQueueShow {
  return v === "all" || v === "asks"
}

export function isThreadWidth(v: unknown): v is ThreadWidth {
  return v === "standard" || v === "wide" || v === "widest"
}

function stringRecord(v: unknown): Record<string, string> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return {}
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
}

function coerceQueueOrder(v: unknown, fallback: QueueDirection): QueueDirection {
  return v === "fifo" || v === "lifo" ? v : fallback
}

// Keys a retired setting left behind in stored blobs, dropped on read so the spread below does not
// carry them into the proxy and back out to localStorage forever. `compactDiffs` was the Settings
// "Density" switch (retired 2026-10-20 — diffs always open collapsed now, see DiffBlock) and
// `diffsRedefaulted` the marker of its one-time 2026-07-09 migration. `doneUnpins` was what Mark as done
// did to a pinned thread, ticked in the done card's split button (retired 2026-11-24 — Done asks each
// time now, see lib/completionPins.ts).
const RETIRED_KEYS = ["compactDiffs", "diffsRedefaulted", "doneUnpins"]

export function parseStoredPrefs(raw: string | null): Prefs {
  const fallback: Prefs = {
    snoozePreset: DEFAULT_SNOOZE_PRESET,
    queueOrder: "fifo",
    phoneQueueShow: "all",
    phoneOtherAsks: false,
    railFilesCollapsed: false,
    railChangesCollapsed: false,
    railScratchCollapsed: false,
    dictation: true,
    wrapCode: true,
    mcpIgnored: {},
    threadWidth: "standard",
  }
  try {
    if (!raw) return fallback
    const stored = JSON.parse(raw) as Partial<Prefs> & Record<string, unknown>
    for (const key of RETIRED_KEYS) delete stored[key]
    return {
      ...fallback,
      ...stored,
      snoozePreset: isSnoozePreset(stored.snoozePreset) ? stored.snoozePreset : fallback.snoozePreset,
      queueOrder: coerceQueueOrder(stored.queueOrder, fallback.queueOrder),
      phoneQueueShow: isPhoneQueueShow(stored.phoneQueueShow) ? stored.phoneQueueShow : fallback.phoneQueueShow,
      phoneOtherAsks: typeof stored.phoneOtherAsks === "boolean" ? stored.phoneOtherAsks : fallback.phoneOtherAsks,
      railFilesCollapsed: typeof stored.railFilesCollapsed === "boolean" ? stored.railFilesCollapsed : fallback.railFilesCollapsed,
      railChangesCollapsed: typeof stored.railChangesCollapsed === "boolean" ? stored.railChangesCollapsed : fallback.railChangesCollapsed,
      railScratchCollapsed: typeof stored.railScratchCollapsed === "boolean" ? stored.railScratchCollapsed : fallback.railScratchCollapsed,
      dictation: typeof stored.dictation === "boolean" ? stored.dictation : fallback.dictation,
      wrapCode: typeof stored.wrapCode === "boolean" ? stored.wrapCode : fallback.wrapCode,
      mcpIgnored: stringRecord(stored.mcpIgnored),
      threadWidth: isThreadWidth(stored.threadWidth) ? stored.threadWidth : fallback.threadWidth,
    }
  } catch {
    return fallback
  }
}

function seed(): Prefs {
  try {
    return parseStoredPrefs(typeof localStorage === "undefined" ? null : localStorage.getItem(KEY))
  } catch {
    return parseStoredPrefs(null)
  }
}

export const prefs = proxy<Prefs>(seed())

subscribe(prefs, () => {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch {
    /* private mode / quota — the in-memory proxy still drives this session */
  }
})

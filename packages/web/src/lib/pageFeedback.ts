import type { PageAnchor, TranscriptComment } from "./transcriptComments.ts"

// WHAT A FRAMED PAGE AND ITS FRAME SAY TO EACH OTHER, over the one MessagePort the frame hands the page's
// script (server page-bridge.ts, plain JavaScript, whose shapes these must match). Everything here came out of
// a document whose own script runs beside ours, so the frame reads it field by field (`readFromPage`) and
// trusts it with nothing past a draft: a human reads the comments, and a human sends them.

export interface Rect { x: number; y: number; width: number; height: number }

/** Where a comment is, as the page's script names it: the stored anchor less what the frame knows. */
export type PagePlace = Omit<PageAnchor, "path" | "file"> & { quote: string; start: number; end: number }

export type FromPage =
  /** `asks`: its author asked for comments, by `<meta name="frizz-comments" content="on">` or a box marked on it. */
  /** `icon`: for the tab, its own or its project's (server page-sandbox.ts). */
  | { type: "ready"; title: string; icon: string | null; asks: boolean }
  /** It does after all: its script has drawn a box since. */
  | { type: "asks" }
  /** It is reloading itself, which its frame cannot do: a browser asks for it as another site would. */
  | { type: "leaving" }
  /** Where in itself it is, which is the screen it shows when its sections are its screens. */
  | { type: "hash"; hash: string }
  | { type: "press" }
  | { type: "escape" }
  | { type: "scroll"; x: number; y: number }
  /** Whether the caret is in one of the page's own boxes. */
  | { type: "typing"; on: boolean }
  | { type: "selection"; anchor: PagePlace | null; rect: Rect | null }
  /** ⌘I over a selection, or an element pointed at while picking: open the card on it. */
  | { type: "comment" | "pick"; anchor: PagePlace; rect: Rect }
  | { type: "hit"; id: string }
  | { type: "rects"; draft: Rect | null; focus: Rect | null; selection: Rect | null }
  /** A feedback box, `value` null once it is back to what the page was written with. */
  | { type: "field"; name: string; label: string; value: string | null; state: string; start: number }

export type ToPage =
  /** `takes`: whether a comment can be left on it. Until one can, ⌘I in it is the page's own. */
  | { type: "state"; comments: { id: string; anchor: PagePlace }[]; draft: PagePlace | null; focus: string | null; picking: boolean; takes: boolean }
  | { type: "reveal"; id: string }
  /** This much of the frame's foot is under a phone's sheet: what the sheet is about scrolls clear of it. */
  | { type: "covered"; height: number }
  | { type: "clear-selection" }
  | { type: "reset-field"; name: string }
  | { type: "restore"; fields: Record<string, string>; scroll: { x: number; y: number } | null }

/** The most one message may carry in any one string: past it the page is not describing feedback. */
const MAX_TEXT = 64 * 1024
/** An icon is a picture, not words: a page may carry a full-size one. */
const MAX_ICON = 1024 * 1024
// Only a picture the page carries: an address would have this origin ask for whatever the page names.
const readIcon = (v: unknown): string | null => (typeof v === "string" && v.length <= MAX_ICON && /^data:image\//i.test(v) ? v : null)
const str = (v: unknown): string | undefined => (typeof v === "string" && v.length <= MAX_TEXT ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
const offset = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : undefined)

function readRect(value: unknown): Rect | null {
  const r = value as Record<string, unknown> | null
  const [x, y, width, height] = [num(r?.x), num(r?.y), num(r?.width), num(r?.height)]
  return x === undefined || y === undefined || width === undefined || height === undefined ? null : { x, y, width, height }
}

function readPlace(value: unknown): PagePlace | null {
  const p = value as Record<string, unknown> | null
  const kind = p?.kind === "text" || p?.kind === "element" ? p.kind : null
  const [selector, quote, start, end] = [str(p?.selector), str(p?.quote), offset(p?.start), offset(p?.end)]
  if (!p || !kind || selector === undefined || quote === undefined || start === undefined || end === undefined || end <= start) return null
  if (kind === "text" && !quote) return null
  const place: PagePlace = { kind, selector, quote, start, end }
  for (const key of ["tag", "heading", "prefix", "suffix"] as const) {
    const v = str(p[key])
    if (v) place[key] = v
  }
  return place
}

/** A message off the page's port, or null for anything that is not one. */
export function readFromPage(data: unknown): FromPage | null {
  const m = data as Record<string, unknown> | null
  switch (m?.type) {
    case "ready": return { type: "ready", title: (str(m.title) ?? "").slice(0, 300), icon: readIcon(m.icon), asks: m.asks === true }
    case "press":
    case "asks":
    case "leaving":
    case "escape": return { type: m.type }
    case "hash": {
      const hash = str(m.hash)
      return hash === "" || hash?.startsWith("#") ? { type: "hash", hash: hash.slice(0, 2000) } : null
    }
    case "scroll": {
      const [x, y] = [num(m.x), num(m.y)]
      return x === undefined || y === undefined ? null : { type: "scroll", x, y }
    }
    case "typing": return { type: "typing", on: m.on === true }
    case "selection": {
      const [anchor, rect] = [readPlace(m.anchor), readRect(m.rect)]
      return anchor && rect ? { type: "selection", anchor, rect } : { type: "selection", anchor: null, rect: null }
    }
    case "comment":
    case "pick": {
      const [anchor, rect] = [readPlace(m.anchor), readRect(m.rect)]
      return anchor && rect ? { type: m.type, anchor, rect } : null
    }
    case "hit": {
      const id = str(m.id)
      return id ? { type: "hit", id } : null
    }
    case "rects": return { type: "rects", draft: readRect(m.draft), focus: readRect(m.focus), selection: readRect(m.selection) }
    case "field": {
      const [name, label, state, start] = [str(m.name), str(m.label), str(m.state), offset(m.start)]
      const value = m.value === null ? null : str(m.value)
      return !name || state === undefined || value === undefined ? null : { type: "field", name, label: label || name, value: value === "" ? null : value, state, start: start ?? 0 }
    }
    default: return null
  }
}

/** The stored comment as the page's script takes it. */
export function placeOf(comment: Pick<TranscriptComment, "quote" | "start" | "end"> & { page: PageAnchor }): PagePlace {
  const { path: _path, file: _file, ...page } = comment.page
  return { ...page, quote: comment.quote, start: comment.start, end: comment.end }
}

/** The one comment a feedback box is: named by its page and its box, so typing on edits it in place. */
export const fieldCommentId = (path: string, name: string): string => `field:${path}:${name}`

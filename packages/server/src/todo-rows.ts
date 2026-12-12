import type { TranscriptTodo } from "@frizz/shared"
import { redactToolPayload } from "./credential-redaction.ts"
import { detached } from "./detached-string.ts"

export type TodoStatus = TranscriptTodo["status"]

// Bounded so a pathological call can't mount ten thousand rows or stretch the card — the client
// truncates for display, and the payload stays light too.
export const TODO_ROWS_MAX = 200
export const TODO_TEXT_CAP = 300

export function todoStatus(v: unknown): TodoStatus | undefined {
  if (v === "pending" || v === "in_progress" || v === "completed") return v
  if (v === "done") return "completed"
  return undefined
}

export function capTodoText(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return detached(flat.length > TODO_TEXT_CAP ? `${flat.slice(0, TODO_TEXT_CAP - 1)}…` : flat)
}

function cleanText(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? redactToolPayload(v.trim()) : undefined
}

/** Normalize a whole-list to-do payload (`TodoWrite`, Codex `update_plan`, OpenCode `todowrite`,
 *  Antigravity `update_steps`, ACP `plan`) onto `TranscriptTodo[]`. With `allowEmpty`, an explicit
 *  empty array projects as `[]` (the card renders "empty") while a non-array or all-invalid list
 *  still returns `undefined`. */
export function todoRows(raw: unknown, opts?: { allowEmpty?: boolean }): TranscriptTodo[] | undefined {
  if (!Array.isArray(raw)) return undefined
  if (raw.length === 0) return opts?.allowEmpty ? [] : undefined
  const out: TranscriptTodo[] = []
  for (const item of raw.slice(0, TODO_ROWS_MAX)) {
    if (!item || typeof item !== "object") continue
    const row = item as Record<string, unknown>
    const text = cleanText(row.content) ?? cleanText(row.subject) ?? cleanText(row.step) ?? cleanText(row.title) ?? cleanText(row.text)
    if (!text) continue
    out.push({ text: capTodoText(text), status: todoStatus(row.status) ?? "pending" })
  }
  return out.length ? out : undefined
}

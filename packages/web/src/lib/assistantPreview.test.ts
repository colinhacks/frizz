import { test } from "node:test"
import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import {
  applyJsonPatch,
  assistantFirstLine,
  assistantPreview,
  assistantPreviewOf,
  boardAssistantText,
  diffJson,
  type ThreadView,
} from "@frizz/shared"
import type { SessionIndicatorKind } from "../groups.ts"
import { rowSecondLine } from "./mobileBoardRow.ts"

// The board sends a view's preview of its newest assistant text only when its first line cannot give it
// back (shared assistant-text.ts). These hold the phone row, and every other reading of the preview, to
// what they read when the board sent both.

const now = Date.parse("2026-12-01T12:00:00.000Z")

function thread(over: Partial<ThreadView>): ThreadView {
  return { id: "t", title: "T", runtime: "turn-idle", kind: "session", subAgents: [], watches: [], questions: [], ...over } as ThreadView
}

const paragraph = (words: number) => Array.from({ length: words }, (_, i) => `word${i}`).join(" ")

/** Message shapes, as the tailer reads them: each is the raw text of the agent's newest message. */
const MESSAGES: Record<string, string> = {
  "one short line": "Running the focused tests.",
  "one line with a dash inside": "Fixed the cache - the resolver no longer reads it twice.",
  "one paragraph between the caps": `Step 3. ${paragraph(30)}`,
  "one paragraph past both caps": `Step 4. ${paragraph(80)}`,
  "one paragraph wrapped over lines": `The resolver reads the cache\ntwice when the key is new,\nso the fix reads it once.`,
  "several lines": "First line.\nSecond line.\n\nA paragraph after it.",
  "a markdown verdict line": "**Fixed** — the rail holds on a phone.",
  "a markdown verdict, then bullets": "**Fixed** — the rail holds.\n\n- ws.ts no longer clears it.\n- A test pins it.",
  "a heading, then prose": "## Summary\n\nThe import now reads the file once.",
  "a table": "| Attempt | Wait |\n|---|---|\n| 1 | 100ms |",
  "code-led, then prose": "```ts\nexport async function upload() {}\n```\nThe upload now retries.",
  "code-led with a title": "```ts title=\"src/upload.ts\"\nexport async function upload() {}\n```",
  "a diagram alone": "```mermaid\nflowchart LR\n  A[Upload] --> C[Done]\n```",
  "code on one line": "```ts const x = 1 ```",
  "a titled fence opener alone": "```ts title=\"src/upload.ts\"",
  "a line of bullet marks past the caps": "- ".repeat(130),
  "a done fence alone": "```done\ntitle: Fixed the cache\n---\n- The resolver reads it once.\n```",
  "a quiet park": "```awaiting\nshells: [bopxuo7e1]\nstatus: working\nfor: 30m\n```",
  "prose, then a park": "Started the bench.\n\n```awaiting\nshells: [bopxuo7e1]\nstatus: working\nfor: 30m\n```",
  "a fence opener alone": "```awaiting",
  "whitespace only": "   \n\t\n",
  "leading blank lines": "\n\n   Landed it on main.",
}

/** The view's two readings as the tailer sets them (tailer.ts setAssistantPreview). */
function tailerReadings(raw: string): Pick<ThreadView, "lastAssistant" | "lastAssistantLine"> {
  const preview = assistantPreview(raw)
  return preview === undefined ? {} : { lastAssistant: preview, lastAssistantLine: assistantFirstLine(raw) }
}

/** A provider error's readings (board.ts, the failed turn): the message as it came, and its first line. */
function providerErrorReadings(message: string): Pick<ThreadView, "lastAssistant" | "lastAssistantLine"> {
  return { lastAssistant: message, lastAssistantLine: assistantFirstLine(message) }
}

/** The view as a page holds it: what the board builds, through JSON. */
const overTheWire = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

const CASES: [name: string, readings: Pick<ThreadView, "lastAssistant" | "lastAssistantLine">][] = [
  ...Object.entries(MESSAGES).map(([name, raw]) => [name, tailerReadings(raw)] as [string, Pick<ThreadView, "lastAssistant" | "lastAssistantLine">]),
  ["a provider error on one line", providerErrorReadings("Overloaded")],
  ["a provider error over two lines", providerErrorReadings("Rate limited.\nTry again in 5m.")],
  ["a provider error with padding", providerErrorReadings("  Overloaded ")],
  ["an empty provider error", providerErrorReadings("")],
  ["a view from before the line existed", { lastAssistant: "Landed it on main." }],
]

const ROWS: [kind: SessionIndicatorKind, inMotion: boolean][] = [
  ["rest", false], ["needs-input", false], ["stalled", false], ["done", false], ["working", true], ["working", false], ["archived", false], ["background", true], ["snoozed", false],
]

const FENCES: Record<string, ThreadView["lastFence"]> = {
  "a done fence alone": { kind: "done", body: "- The resolver reads it once.", hints: [{ kind: "title", value: "Fixed the cache" }] } as ThreadView["lastFence"],
  "a quiet park": { kind: "awaiting", body: "", hints: [{ kind: "shell", value: "bopxuo7e1" }, { kind: "status", value: "working" }, { kind: "for", value: "30m" }] } as ThreadView["lastFence"],
  "a fence opener alone": { kind: "awaiting", body: "", hints: [{ kind: "status", value: "working" }] } as ThreadView["lastFence"],
  "prose, then a park": { kind: "awaiting", body: "", hints: [{ kind: "shell", value: "bopxuo7e1" }, { kind: "status", value: "working" }, { kind: "for", value: "30m" }] } as ThreadView["lastFence"],
}

test("a view read from the board reads the same preview as the tailer's, for every message shape", () => {
  for (const [name, readings] of CASES) {
    const sent = overTheWire(boardAssistantText(readings.lastAssistant, readings.lastAssistantLine))
    assert.equal(assistantPreviewOf(sent), readings.lastAssistant, name)
    assert.equal(sent.lastAssistantLine, readings.lastAssistantLine, `${name}: the line always goes`)
  }
})

test("the preview stays home for the shapes a running thread writes", () => {
  const left = (name: string) => {
    const r = CASES.find(([n]) => n === name)![1]
    return boardAssistantText(r.lastAssistant, r.lastAssistantLine).lastAssistant === undefined
  }
  for (const name of ["one short line", "one line with a dash inside", "one paragraph between the caps", "one paragraph past both caps", "a markdown verdict line", "leading blank lines", "a line of bullet marks past the caps", "a provider error on one line"]) {
    assert.ok(left(name), `${name}: the line gives the preview back, so it is not sent`)
  }
  for (const name of ["one paragraph wrapped over lines", "several lines", "a markdown verdict, then bullets", "code-led, then prose", "a provider error with padding", "a view from before the line existed",
    // A line that opens a fence: a page loaded before this change looks past the opener in the preview.
    "code on one line", "a titled fence opener alone", "a fence opener alone"]) {
    assert.ok(!left(name), `${name}: the preview is sent`)
  }
})

test("the phone row reads the same line from a view the board sent as from the tailer's readings", () => {
  for (const [name, readings] of CASES) {
    const fence = FENCES[name] ? { lastFence: FENCES[name] } : {}
    const before = thread({ ...readings, ...fence })
    const after = thread(overTheWire({ ...boardAssistantText(readings.lastAssistant, readings.lastAssistantLine), ...fence }))
    for (const [kind, inMotion] of ROWS) {
      assert.deepEqual(rowSecondLine(after, kind, inMotion, now), rowSecondLine(before, kind, inMotion, now), `${name} as a ${kind} row${inMotion ? " in motion" : ""}`)
    }
  }
})

test("a page loaded before the preview could go missing draws every row the same", () => {
  // Such a page reads `t.lastAssistant` directly, so it sees nothing where the board left the preview out.
  // The row reads an empty preview exactly as that page read a missing one (the empty string is not
  // derived from the line), so this is that page's reading of what the board now sends.
  for (const [name, readings] of CASES) {
    const fence = FENCES[name] ? { lastFence: FENCES[name] } : {}
    const sent = overTheWire(boardAssistantText(readings.lastAssistant, readings.lastAssistantLine))
    if (sent.lastAssistant !== undefined) continue
    const before = thread({ ...readings, ...fence })
    const oldPage = thread({ ...sent, lastAssistant: "", ...fence })
    for (const [kind, inMotion] of ROWS) {
      assert.deepEqual(rowSecondLine(oldPage, kind, inMotion, now), rowSecondLine(before, kind, inMotion, now), `${name} as a ${kind} row${inMotion ? " in motion" : ""}`)
    }
  }
})

test("a patched update keeps the preview right when only the line changes, or the preview comes and goes", () => {
  // A page holds the view as sent and applies patches taken against it (shared wire-patch.ts), so the
  // reading has to come out right after every step of a run of updates, whichever field each one moved.
  const steps = ["one short line", "one paragraph past both caps", "several lines", "one paragraph between the caps", "a markdown verdict, then bullets", "a markdown verdict line", "whitespace only"]
  let serverHeld = thread({})
  let pageHeld = overTheWire(serverHeld)
  let readings: Pick<ThreadView, "lastAssistant" | "lastAssistantLine"> = {}
  for (const name of steps) {
    const next = tailerReadings(MESSAGES[name]!)
    // Empty text leaves the prior message's readings in place, as the tailer does.
    if (next.lastAssistant !== undefined) readings = next
    const view = thread(boardAssistantText(readings.lastAssistant, readings.lastAssistantLine))
    pageHeld = applyJsonPatch(pageHeld, diffJson(serverHeld, view))
    serverHeld = view
    assert.equal(assistantPreviewOf(pageHeld), readings.lastAssistant, `after "${name}"`)
    assert.equal(pageHeld.lastAssistantLine, readings.lastAssistantLine, `after "${name}"`)
  }
})

test("nothing in the web reads a view's preview past assistantPreviewOf", () => {
  // A view from the board may carry no `lastAssistant` when its line gives it back, so a direct read
  // sees nothing where there is a preview. Every object the web holds with that field is a board view.
  const root = fileURLToPath(new URL("../", import.meta.url))
  const offenders: string[] = []
  for (const file of globSync("**/*.{ts,tsx}", { cwd: root })) {
    if (/\.test\.tsx?$/.test(file) || /-fixture\.tsx$/.test(file)) continue
    const text = readFileSync(`${root}${file}`, "utf8")
    text.split("\n").forEach((line, i) => {
      if (/\.lastAssistant(?![A-Za-z0-9_])|\[\s*["']lastAssistant["']\s*\]|\{[^}]*\blastAssistant\b(?!\w)[^}]*\}\s*=/.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(offenders, [], "read the preview with assistantPreviewOf (shared assistant-text.ts)")
})

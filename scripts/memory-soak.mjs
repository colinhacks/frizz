// The memory soak: many threads' transcripts growing at once, each read after every append through the
// readers the server serves them with, and the process's memory sampled throughout. It fails when memory
// keeps climbing, or when reads cost far more than the process keeps (the checks at the end).
//
//   nub scripts/memory-soak.mjs [--threads 12] [--ticks 120] [--min-mb 1] [--max-mb 12]
//
// --threads is per backend family (Codex, ACP, OpenCode, Antigravity), so the default is 48 threads, about
// the busiest board here. Each tick appends a few KB to every transcript and reads every one the way a
// subscribed page does: the push reader (readThreadTranscript) and the page (readLatestThreadTranscriptPage).
//
// Why it exists: until 2026-12-17 the Codex and ACP-shaped readers read their whole file on every read, each
// a block a little bigger than the last, and macOS keeps such freed blocks dirty and counted against the
// process. The server's footprint reached 115-211 GB (plans/server-memory-2026-12.md). A unit test
// (transcript-growth.test.ts) holds every reader to reading only what was appended. This measures what that
// is for: memory, under a board-sized load. Run it against an older checkout to see the failure.
import { execFileSync } from "node:child_process"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { readLatestThreadTranscriptPage, readThreadTranscript } from "../packages/server/src/transcript.ts"
import { createStorage } from "../packages/server/src/storage.ts"
import { createAcpBackend } from "../packages/server/src/backend/acp-transcript.ts"
import { createOpencodeBackend } from "../packages/server/src/backend/opencode-transcript.ts"
import { createAntigravityBackend } from "../packages/server/src/backend/antigravity-transcript.ts"
import { createCodexBackend } from "../packages/server/src/backend/codex.ts"

const { values } = parseArgs({
  options: {
    threads: { type: "string", default: "12" },
    ticks: { type: "string", default: "120" },
    "min-mb": { type: "string", default: "1" },
    "max-mb": { type: "string", default: "12" },
  },
})
const THREADS = Number(values.threads)
const TICKS = Number(values.ticks)
const MIN = Number(values["min-mb"]) * 1024 * 1024
const MAX = Number(values["max-mb"]) * 1024 * 1024

// Shaped like real transcripts, where most bytes are tool output the projection clips: the folds of this
// machine's 73 largest Claude transcripts held 168 MB for 1,823 MB of files (transcript.ts), and its Codex
// rollouts' folds 2-28% of theirs (2026-12-17). Records the projection keeps whole would make 48 folds
// outgrow the folds' budget, and measure its evictions instead of the reads.
const at = (i) => new Date(Date.UTC(2026, 11, 1, 12, 0, 0) + i * 1000).toISOString()
const words = (i, n) => `${i} ` + "lorem ipsum dolor ✓ ".repeat(n)
const output = (i) => `exit 0\n${"build output line, nothing to see\n".repeat(2000 + (i % 2000))}`
let seq = 0
const codexLine = () => {
  const i = seq++
  switch (i % 4) {
    case 0: return JSON.stringify({ type: "event_msg", timestamp: at(i), payload: { type: "user_message", message: words(i, 8) } })
    case 1: return JSON.stringify({ type: "response_item", timestamp: at(i), payload: { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: `nub run build ${i}` }), call_id: `call_${i}` } })
    case 2: return JSON.stringify({ type: "response_item", timestamp: at(i), payload: { type: "function_call_output", call_id: `call_${i - 1}`, output: output(i) } })
    default: return JSON.stringify({ type: "event_msg", timestamp: at(i), payload: { type: "agent_message", message: words(i, 12) } })
  }
}
const acpLine = () => {
  const i = seq++
  switch (i % 4) {
    case 0: return JSON.stringify({ kind: "user-message", at: at(i), text: words(i, 8), synthetic: false })
    case 1: return JSON.stringify({ kind: "tool-call", at: at(i), id: `c${i}`, name: "bash", input: { command: `nub run build ${i}` }, acp: { kind: "execute", title: `build ${i}` } })
    case 2: return JSON.stringify({ kind: "tool-result", at: at(i), id: `c${i - 1}`, text: output(i) })
    default: return JSON.stringify({ kind: "assistant-text", at: at(i), text: words(i, 12), final: true, messageId: `m${i}` })
  }
}
const lines = (make, bytes) => {
  const out = []
  let n = 0
  while (n < bytes) {
    const line = make() + "\n"
    out.push(line)
    n += Buffer.byteLength(line)
  }
  return out.join("")
}

const dir = mkdtempSync(join(tmpdir(), "frizz-memory-soak-"))
const project = { cwdSlug: "-memory-soak" }
const threads = []
try {
  const stores = new Map()
  const families = [
    { kind: "acp", make: (d) => createAcpBackend({ stateDir: d }), line: acpLine },
    { kind: "opencode", make: (d) => createOpencodeBackend({ stateDir: d }), line: acpLine },
    { kind: "antigravity", make: (d) => createAntigravityBackend({ stateDir: d }), line: acpLine },
    { kind: "codex", make: (d) => createCodexBackend({ codexHome: d }), line: codexLine },
  ]
  for (const family of families) {
    const home = join(dir, family.kind)
    mkdirSync(home, { recursive: true })
    const store = createStorage(join(home, "ui.db"), family.kind)
    stores.set(family.kind, store)
    const backend = family.make(home)
    for (let t = 0; t < THREADS; t++) {
      const slug = `${family.kind}-${t}`
      const sessionId = family.kind === "codex" ? `019f4e0c-8ab2-7bc3-8b19-${String(t).padStart(12, "0")}` : `frizz-${slug}`
      store.upsertSession({ slug, session_id: sessionId, thread_name: `frizz-${slug}`, spawned_at: new Date().toISOString(), last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title: null, state: "open", meta: null, seen_at: null, transcript_id: null })
      store.setBackend(slug, family.kind)
      let path
      if (family.kind === "codex") {
        store.setAgentSession(slug, sessionId)
        const day = join(home, "sessions", "2026", "12", "01")
        mkdirSync(day, { recursive: true })
        path = join(day, `rollout-2026-12-01T12-00-00-${sessionId}.jsonl`)
        writeFileSync(path, JSON.stringify({ type: "session_meta", timestamp: at(0), payload: { id: sessionId, cwd: "/repo", timestamp: at(0) } }) + "\n")
      } else {
        path = backend.transcriptPath(sessionId)
        mkdirSync(join(path, ".."), { recursive: true })
        writeFileSync(path, "")
      }
      const size = MIN + Math.floor(((t * 7919) % 1000) / 1000 * (MAX - MIN))
      appendFileSync(path, lines(family.line, size))
      threads.push({ slug, path, store, backendFor: () => backend, line: family.line })
    }
  }

  const footprint = () => {
    if (process.platform !== "darwin") return undefined
    try {
      const out = execFileSync("vmmap", ["--summary", String(process.pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      return /Physical footprint:\s+(\S+)/.exec(out)?.[1]
    } catch {
      return undefined
    }
  }
  const mb = (n) => Math.round(n / 1024 / 1024)
  const rss = []
  const started = performance.now()
  for (let tick = 0; tick < TICKS; tick++) {
    for (const th of threads) {
      appendFileSync(th.path, lines(th.line, 4096 + (tick * 997) % 16384))
      readThreadTranscript(project, th.store, th.slug, th.backendFor)
      readLatestThreadTranscriptPage(project, th.store, th.slug, th.backendFor)
    }
    rss.push(process.memoryUsage().rss)
    if (tick % 20 === 0 || tick === TICKS - 1) {
      console.log(`tick ${tick}: rss ${mb(rss.at(-1))} MB, footprint ${footprint() ?? "n/a"}, ${((performance.now() - started) / 1000).toFixed(1)}s`)
    }
  }
  // Warm-up is the first read of every file, which folds it whole; after that only appends are read, and
  // two things must hold. The FLOOR, the least the process holds between collections, must not rise: that
  // is what something kept forever lifts. And the PEAKS must stay near the floor: what a tick costs above
  // what the process keeps is what it reads, and a reader of whole files spends the files' size on every
  // tick. The code before 2026-12-17 fails: on this load it peaked at 758 MB and 1,185 MB over floors near
  // 400 MB in two runs, and with --threads 2 --min-mb 20 --max-mb 60, the decisive load, at 4.6-4.9 GB over
  // floors near 1 GB, where this holds 750-775 MB. A climb alone would not have caught it: macOS hands its
  // cached blocks back now and then, so the old code's floor fell as often as it rose.
  const settled = rss.slice(5)
  const third = Math.max(1, Math.floor(settled.length / 3))
  const early = Math.min(...settled.slice(0, third))
  const late = Math.min(...settled.slice(-third))
  const floor = Math.min(...settled)
  const peak = Math.max(...settled)
  const floorBound = early * 1.15 + 32 * 1024 * 1024
  const peakBound = floor * 1.5 + 64 * 1024 * 1024
  console.log(`floor ${mb(early)} MB after warm-up and ${mb(late)} MB at the end (bound ${mb(floorBound)} MB); peak ${mb(peak)} MB over a floor of ${mb(floor)} MB (bound ${mb(peakBound)} MB)`)
  if (late > floorBound) {
    console.error(`✖ memory kept climbing: its floor rose from ${mb(early)} MB after warm-up to ${mb(late)} MB`)
    process.exitCode = 1
  }
  if (peak > peakBound) {
    console.error(`✖ reads cost the process ${mb(peak - floor)} MB above the ${mb(floor)} MB it keeps`)
    process.exitCode = 1
  }
  if (!process.exitCode) console.log("✔ memory levelled off")
} finally {
  rmSync(dir, { recursive: true, force: true })
}

import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { resolveDetachedDaemonEntry } from "./detached-daemons.ts"
import { frizzPaths } from "./frizz-paths.ts"
import { log as frizzLog } from "./logging.ts"
import { onMachineSettings, readMachineSettings } from "./settings.ts"
import type { AgentBackend } from "./backend/types.ts"
import type { Project } from "./project.ts"
import { sessionHistoryOf } from "./session-history.ts"
import type { Storage } from "./storage.ts"
import { threadTranscriptSource } from "./transcript.ts"
import { sourceKey, type IndexSource, type MessageSearch } from "./transcript-search-index.ts"
import type { DaemonReply, DaemonRequest } from "./transcript-search-daemon.ts"

// TRANSCRIPT SEARCH (Settings.transcriptSearch, opt-in): the server's side of the message index. One per
// machine home, whatever number of projects this server has open.
//
// While the setting is on and a project is open, it runs the indexing process (transcript-search-daemon.ts)
// and, about once a minute, hands it every open project's transcripts: each thread's (wherever its harness
// wrote it) and each outside session's. The process reads what changed and answers queries. Turned off, the
// process is stopped and the index file deleted.
//
// Each project's context attaches itself (context.ts) and detaches when it closes, so a project that is
// not open is neither indexed nor searched; its rows are kept for when it opens again.

/** How often every open project's transcripts are handed over. */
export const SYNC_EVERY_MS = 60_000
/** How long a query waits for the process before it is answered with nothing. */
const SEARCH_TIMEOUT_MS = 5_000
/** How long after an unexpected exit the process is started again, doubling each time up to RESTART_MAX_MS. */
const RESTART_FIRST_MS = 5_000
const RESTART_MAX_MS = 5 * 60_000
/** A process up this long counts as healthy, and its next restart waits RESTART_FIRST_MS again. `ready`
 *  comes before any work, so it says nothing about whether the work kills it. */
const STABLE_MS = 60_000

export interface TranscriptSearchProvider {
  projectId: string
  /** Every transcript of the project to cover. */
  sources(): Promise<IndexSource[]>
}

export interface TranscriptSearchStatus {
  state: "off" | "starting" | "indexing" | "ready"
  sources?: number
  messages?: number
  /** Transcripts the last pass left to read. */
  pending?: number
}

export interface TranscriptSearch {
  /** Whether the setting is on. */
  enabled(): boolean
  status(): TranscriptSearchStatus
  /** Undefined when the setting is off, or the index cannot answer right now. */
  search(input: { projects: string[]; query: string; limit: number; offset?: number }): Promise<MessageSearch | undefined>
  /** Hand the process every project's transcripts now rather than at the next minute. Resolves once the
   *  pass that covers them has ended, or at once when there is no process to hand them to. */
  syncNow(): Promise<void>
}

/** How long a thread's resolved transcript path is trusted before it is looked up again, spread by up to as
 *  much again so they do not all expire in one sync. A Codex rollout that was compressed is looked up at once. */
const BINDING_TTL_MS = 10 * 60_000
/** Main-thread time spent resolving threads before yielding to the event loop: one Codex lookup can walk the
 *  whole rollout tree, so a count of lookups bounds nothing. */
const RESOLVE_SLICE_MS = 8

/**
 * A project's transcripts, for the index: each registered thread's, where its page reads it
 * (threadTranscriptSource), and each outside session's, as the palette's history lists them
 * (sessionHistoryOf). That history lists no compressed Codex rollout, so an outside Codex session leaves
 * the index once Codex compresses it, as it leaves the palette's older sessions. Lookups are kept, and
 * spread over the event loop, so a minute's listing of a big board is a few stats rather than a walk of
 * every harness's directory.
 */
export function projectTranscriptSources(opts: {
  project: Project
  storage: Storage
  backendFor: (kind?: string) => AgentBackend
  tailer: Parameters<typeof sessionHistoryOf>[0]
  resolve?: typeof threadTranscriptSource
}): TranscriptSearchProvider {
  const { project, storage, backendFor, tailer } = opts
  const resolve = opts.resolve ?? threadTranscriptSource
  const bindings = new Map<string, { identity: string; until: number; source?: ReturnType<typeof threadTranscriptSource> }>()
  return {
    projectId: project.id,
    async sources() {
      const out: IndexSource[] = []
      const rows = storage.allSessions()
      const live = new Set<string>()
      let slice = performance.now()
      for (const row of rows) {
        live.add(row.slug)
        const identity = `${row.backend ?? ""}\0${row.session_id}\0${row.agent_session_id ?? ""}\0${row.transcript_id ?? ""}`
        let binding = bindings.get(row.slug)
        const now = Date.now()
        // A Codex rollout compressed in place has a new name: look it up again rather than wait out the TTL.
        const moved = binding?.source?.backend === "codex" && !binding.source.path.endsWith(".zst") && !existsSync(binding.source.path)
        if (!binding || binding.identity !== identity || now > binding.until || moved) {
          if (performance.now() - slice > RESOLVE_SLICE_MS) {
            await new Promise((r) => setImmediate(r))
            slice = performance.now()
          }
          binding = { identity, until: now + BINDING_TTL_MS * (1 + Math.random()), source: resolve(project, storage, row.slug, backendFor) }
          bindings.set(row.slug, binding)
        }
        const source = binding.source
        if (!source) continue
        out.push({ key: sourceKey(project.id, row.slug), projectId: project.id, slug: row.slug, kind: "thread", backend: source.backend, path: source.path, prefix: `${source.backend}:${source.nativeId}` })
      }
      for (const slug of bindings.keys()) if (!live.has(slug)) bindings.delete(slug)
      const history = sessionHistoryOf(tailer)
      for (const s of (await history?.list()) ?? []) {
        if (live.has(s.id)) continue
        out.push({ key: sourceKey(project.id, s.id), projectId: project.id, slug: s.id, kind: "outside", backend: s.backend, path: s.path, prefix: `${s.backend}:${s.id}` })
      }
      return out
    },
  }
}

export function transcriptIndexPath(home: string): string {
  return join(frizzPaths({ home }).data, "transcript-search.sqlite")
}

interface Engine extends TranscriptSearch {
  attach(provider: TranscriptSearchProvider): () => void
}

const engines = new Map<string, Engine>()

/** The search of this machine home, made on first use. */
export function transcriptSearchFor(home: string, opts: { daemonEntry?: string } = {}): TranscriptSearch & Pick<Engine, "attach"> {
  let engine = engines.get(home)
  if (!engine) {
    engine = createEngine(home, opts.daemonEntry)
    engines.set(home, engine)
  }
  return engine
}

/** Cover a project's transcripts while it is open. Returns the detach. */
export function attachTranscriptSearch(home: string, provider: TranscriptSearchProvider): () => void {
  return transcriptSearchFor(home).attach(provider)
}

function createEngine(home: string, daemonEntry?: string): Engine {
  const providers = new Map<string, TranscriptSearchProvider>()
  const dbPath = transcriptIndexPath(home)
  let enabled = readMachineSettings(home).transcriptSearch === true
  let child: ChildProcess | undefined
  let ready = false
  let progress: Extract<DaemonReply, { type: "progress" }> | undefined
  let syncSeq = 0
  /** syncNow calls waiting for the pass that covers their list. */
  let passWaiters: Array<{ seq: number; resolve: () => void }> = []
  const releasePasses = (upTo: number) => {
    const done = passWaiters.filter((w) => w.seq <= upTo)
    passWaiters = passWaiters.filter((w) => w.seq > upTo)
    for (const w of done) w.resolve()
  }
  let syncTimer: ReturnType<typeof setInterval> | undefined
  let restartTimer: ReturnType<typeof setTimeout> | undefined
  let restartDelay = RESTART_FIRST_MS
  let nextId = 0
  const pending = new Map<number, (search: MessageSearch | undefined) => void>()
  let unsubscribe: (() => void) | undefined

  const wanted = () => enabled && providers.size > 0

  function settle(id: number, search: MessageSearch | undefined): void {
    const resolve = pending.get(id)
    if (!resolve) return
    pending.delete(id)
    resolve(search)
  }

  function start(): void {
    if (child || restartTimer) return
    try {
      mkdirSync(join(dbPath, ".."), { recursive: true })
      const entry = daemonEntry ?? resolveDetachedDaemonEntry(import.meta.url, "transcript-search-daemon")
      // Not detached, unlike the harness daemons: it serves this server and nothing else, and its channel
      // closing (this process ending) is what ends it.
      const started = spawn(process.execPath, [entry, dbPath], { stdio: ["ignore", "ignore", "pipe", "ipc"] })
      child = started
      ready = false
      progress = undefined
      let stderr = ""
      started.stderr?.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString("utf8")).slice(-4096)
      })
      started.on("message", (reply: DaemonReply) => {
        if (child !== started) return
        if (reply.type === "ready") {
          ready = true
          void syncNow()
        } else if (reply.type === "result") settle(reply.id, reply.error ? undefined : reply.search)
        else if (reply.type === "progress") {
          progress = reply
          releasePasses(reply.seq)
        }
        else if (reply.type === "log") frizzLog.warn("transcript-search", reply.message)
      })
      const startedAt = Date.now()
      const ended = (why: string) => {
        if (child !== started) return
        child = undefined
        ready = false
        for (const id of [...pending.keys()]) settle(id, undefined)
        releasePasses(Infinity)
        if (!wanted()) return
        if (Date.now() - startedAt >= STABLE_MS) restartDelay = RESTART_FIRST_MS
        frizzLog.warn("transcript-search", `indexer ${why}; restarting in ${Math.round(restartDelay / 1000)}s${stderr.trim() ? `: ${stderr.trim().split("\n").slice(-3).join(" | ")}` : ""}`)
        restartTimer = setTimeout(() => {
          restartTimer = undefined
          if (wanted()) start()
        }, restartDelay)
        restartTimer.unref()
        restartDelay = Math.min(restartDelay * 2, RESTART_MAX_MS)
      }
      started.on("exit", (code, signal) => ended(`exited (${signal ?? code})`))
      // A spawn that fails (no file descriptors, no node) emits this and never `exit`.
      started.on("error", (error) => (started.pid === undefined ? ended(`failed to start (${error.message})`) : frizzLog.warn("transcript-search", `indexer: ${error.message}`)))
      // Never what keeps the server's process alive.
      started.unref()
      started.channel?.unref()
      syncTimer ??= setInterval(() => void syncNow(), SYNC_EVERY_MS)
      syncTimer.unref()
    } catch (error) {
      child = undefined
      frizzLog.warn("transcript-search", `indexer failed to start: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Stop the process; `then` runs once it has exited, or at once when none was running. */
  function stop(then?: () => void): void {
    if (restartTimer) clearTimeout(restartTimer)
    restartTimer = undefined
    if (syncTimer) clearInterval(syncTimer)
    syncTimer = undefined
    const running = child
    child = undefined
    ready = false
    progress = undefined
    for (const id of [...pending.keys()]) settle(id, undefined)
    releasePasses(Infinity)
    if (running && running.exitCode === null && running.signalCode === null) {
      if (then) running.once("exit", then)
      running.kill("SIGTERM")
    } else then?.()
  }

  // Off means no index on disk, not just none being kept. Only once the process has exited, which closes
  // the file and could otherwise write its journal back beside a deleted index.
  function deleteIndex(): void {
    if (enabled) return
    try {
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true })
    } catch (error) {
      frizzLog.warn("transcript-search", `could not delete the index: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function apply(): void {
    if (wanted()) start()
    else stop(enabled ? undefined : deleteIndex)
  }

  async function syncNow(): Promise<void> {
    // The setting is read again here as well as heard, so a change made by another server on this machine
    // takes effect within a minute.
    const now = readMachineSettings(home).transcriptSearch === true
    if (now !== enabled) {
      enabled = now
      apply()
    }
    const target = child
    if (!target || !ready) return
    const listed = await Promise.allSettled([...providers.values()].map(async (p) => ({ projectId: p.projectId, sources: await p.sources() })))
    const projects: string[] = []
    const sources: IndexSource[] = []
    for (const result of listed) {
      // A project whose listing failed is left out of `projects` too, so the process keeps its rows.
      if (result.status !== "fulfilled") continue
      projects.push(result.value.projectId)
      sources.push(...result.value.sources)
    }
    if (child !== target || !target.connected) return
    const seq = ++syncSeq
    const covered = new Promise<void>((resolve) => passWaiters.push({ seq, resolve }))
    target.send({ type: "sync", seq, projects, sources } satisfies DaemonRequest)
    await covered
  }

  return {
    attach(provider) {
      providers.set(provider.projectId, provider)
      unsubscribe ??= onMachineSettings(home, (next) => {
        const on = next.transcriptSearch === true
        if (on === enabled) return
        enabled = on
        apply()
      })
      apply()
      if (ready) void syncNow()
      return () => {
        if (providers.get(provider.projectId) !== provider) return
        providers.delete(provider.projectId)
        if (providers.size === 0) {
          unsubscribe?.()
          unsubscribe = undefined
          engines.delete(home)
        }
        apply()
      }
    },
    enabled: () => enabled,
    status() {
      if (!enabled) return { state: "off" }
      if (!child || !ready || !progress) return { state: "starting" }
      return { state: progress.pending > 0 ? "indexing" : "ready", sources: progress.sources, messages: progress.messages, pending: progress.pending }
    },
    search(input) {
      const target = child
      if (!enabled || !target || !ready || !target.connected) return Promise.resolve(undefined)
      const id = ++nextId
      return new Promise((resolve) => {
        const timer = setTimeout(() => settle(id, undefined), SEARCH_TIMEOUT_MS)
        timer.unref()
        pending.set(id, (search) => {
          clearTimeout(timer)
          resolve(search)
        })
        target.send({ type: "search", id, query: input.query, projects: input.projects, limit: input.limit, ...(input.offset ? { offset: input.offset } : {}) } satisfies DaemonRequest)
      })
    },
    syncNow,
  }
}


import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import type { BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import { registerProject } from "./project-registry.ts"
import { createRouter } from "./router.ts"
import { createStorage } from "./storage.ts"
import type { Tailer } from "./tailer.ts"
import type { MessageHit } from "./transcript-search-index.ts"

// ⌘K FROM A PROJECT'S PAGE SEARCHES ALL OF FRIZZ (maintainer 2026-12-23): the page searches its own board, and
// one read each of threads, older sessions and messages answers for every OTHER open project. Two real routers
// over two real registry entries, each naming its hits by the project they are in.

const ALPHA = "5d6e7f80-1a2b-4c3d-8e9f-0a1b2c3d4e5f"
const BETA = "0b1f3a52-58c4-4c6e-9d0e-7f8a2b3c4d5e"
const SESSION = { alpha: "11111111-1111-4111-8111-111111111111", beta: "22222222-2222-4222-8222-222222222222" }

type Tenant = ReturnType<NonNullable<AppContext["activeTenants"]>>[number]

function tenant(home: string, id: string, name: "alpha" | "beta", threads: Partial<ThreadView>[], asked: string[][], hits: MessageHit[]) {
  const dir = join(home, "code", name)
  const logDir = join(home, "logs", name)
  mkdirSync(dir, { recursive: true })
  mkdirSync(logDir, { recursive: true })
  registerProject({ dir, id }, home)
  writeFileSync(join(logDir, `${SESSION[name]}.jsonl`), [
    { type: "user", timestamp: "2026-11-01T00:00:00.000Z", message: { role: "user", content: "start" } },
    { type: "ai-title", aiTitle: `Keychain notes in ${name}`, sessionId: SESSION[name] },
  ].map((line) => `${JSON.stringify(line)}\n`).join(""))
  const project: Project = { dir, id, name, label: name, stateDir: dir, cwdSlug: name }
  const storage = createStorage(join(dir, "ui.db"), id)
  const snapshot = { threads } as unknown as BoardSnapshot
  const board = { refresh: () => snapshot, snapshot: async () => snapshot } as unknown as BoardManager
  const tailer = {
    get: () => ({ turn: "idle" }), foreignIds: () => [], subAgent: () => undefined, forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
    historySources: () => ({ logDir, cwds: [], codexHome: join(home, "codex") }), ownedIds: () => new Set<string>(),
  } as unknown as Tailer
  const tenants: Tenant[] = []
  const ctx = {
    project, storage, board, tailer, transcriptChange: new Emitter<string[]>(), bus: new Bus(), activeTenants: () => tenants,
    transcriptSearch: () => ({
      enabled: () => true,
      status: () => ({ state: "ready" }),
      search: async ({ projects }: { projects: string[] }) => {
        asked.push(projects)
        const found = hits.filter((hit) => projects.includes(hit.projectId))
        return { hits: found, total: found.length }
      },
    }),
  } as unknown as AppContext
  return { open: { project, board, storage, tailer } as Tenant, tenants, storage, router: createRouter(ctx) }
}

function harness(t: { after: (fn: () => void) => void }) {
  const home = mkdtempSync(join(tmpdir(), "frizz-palette-search-"))
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  const asked: string[][] = []
  const hit = (projectId: string, slug: string, kind: MessageHit["kind"] = "thread"): MessageHit =>
    ({ key: `${projectId}\0${slug}`, projectId, slug, kind, backend: "claude", role: "agent", snippet: "the keychain dialog", marks: [[4, 12]], matches: 1 })
  // Best first, the projects interleaved.
  const hits = [hit(BETA, "beta-done"), hit(ALPHA, "alpha-open"), hit(BETA, SESSION.beta, "outside"), hit(BETA, "deleted-since")]
  const row = (id: string, over: Partial<ThreadView> = {}): Partial<ThreadView> => ({ id, title: `Keychain work: ${id}`, titleAuto: false, kind: "session", runtime: "exited", spawnedAt: "2026-12-01T00:00:00Z", ...over })
  const alpha = tenant(home, ALPHA, "alpha", [row("alpha-open")], asked, hits)
  const beta = tenant(home, BETA, "beta", [row("beta-open"), row("beta-done", { state: "archived", spawnedAt: "2026-11-01T00:00:00Z" }), row("unrelated", { title: "Something else" })], asked, hits)
  for (const each of [alpha, beta]) each.tenants.push(alpha.open, beta.open)
  t.after(() => {
    alpha.storage.close()
    beta.storage.close()
    process.env.HOME = previous.HOME
    process.env.USERPROFILE = previous.USERPROFILE
    rmSync(home, { recursive: true, force: true })
  })
  return { alpha: alpha.router, asked }
}

test("searchThreads answers with every other project's threads by name, open and Done, and none of this one's", async (t) => {
  const { alpha } = harness(t)
  const found = await alpha.searchThreads.handler({ input: { query: "keychain", limit: 10 } })
  assert.deepEqual(found.threads.map((f) => [f.project, f.thread.id]), [["beta", "beta-open"], ["beta", "beta-done"]])
})

test("searchSessions finds this project's older sessions, or with `elsewhere` every other project's", async (t) => {
  const { alpha } = harness(t)
  const ask = async (elsewhere?: true) => (await alpha.searchSessions.handler({ input: { query: "keychain notes", limit: 10, elsewhere } })).sessions.map((s) => [s.project, s.id, s.title])
  assert.deepEqual(await ask(), [[undefined, SESSION.alpha, "Keychain notes in alpha"]])
  assert.deepEqual(await ask(true), [["beta", SESSION.beta, "Keychain notes in beta"]])
})

test("searchMessages asks the index for this project, or with `elsewhere` for every other, and names each hit's project", async (t) => {
  const { alpha, asked } = harness(t)
  const ask = async (elsewhere?: true) => (await alpha.searchMessages.handler({ input: { query: "keychain dialog", limit: 10, elsewhere } })).hits.map((h) => [h.project, h.slug, h.title, h.olderSession?.id])
  assert.deepEqual(await ask(), [[undefined, "alpha-open", "Keychain work: alpha-open", undefined]])
  assert.deepEqual(await ask(true), [
    ["beta", "beta-done", "Keychain work: beta-done", undefined],
    ["beta", SESSION.beta, "Keychain notes in beta", SESSION.beta],
  ], "in the index's order, the thread deleted since left out, and an outside session named by its own project's history")
  assert.deepEqual(asked, [[ALPHA], [BETA]])
})

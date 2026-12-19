import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { parseThreadMessage, type BoardSnapshot, type ThreadView } from "@frizz/shared"
import type { BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import { registerProject } from "./project-registry.ts"
import { RpcRefusal } from "@frizz/rpc/server"
import { createRouter } from "./router.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import type { Tailer } from "./tailer.ts"

// `frizzctl steer` ACROSS PROJECTS. The call lands on the sender's own project, which verifies the sender
// and finds the target; a target in another project is delivered by THAT project's router, through the
// inbox it binds on its context (AppContext.threadInbox) and the server lists per open project
// (activeTenants). Two real routers over two real storages here, wired the way index.ts wires them, so
// what is pinned is the seam itself: the receiver's own delivery path runs, against its own rows.

const NUB = "0b1f3a52-58c4-4c6e-9d0e-7f8a2b3c4d5e"
const FRIZZ = "5d6e7f80-1a2b-4c3d-8e9f-0a1b2c3d4e5f"
const ZOD = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d"

/**
 * A sandbox home the router will actually read: target resolution reaches the registry through helpers
 * that default their `home` to `homedir()`, so the sandbox has to be `$HOME` itself or the run reads the
 * maintainer's own registry. node's runner gives each test FILE its own process.
 */
function homeSandbox(t: { after: (fn: () => void) => void }): string {
  const home = mkdtempSync(join(tmpdir(), "frizz-cross-steer-"))
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  t.after(() => {
    process.env.HOME = previous.HOME
    process.env.USERPROFILE = previous.USERPROFILE
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

function row(slug: string): SessionRow {
  return {
    slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: "2026-10-26T00:00:00.000Z",
    last_read_at: null, unread: 0, exited: 1, archived: 0, rested_at: null, title_auto: 0, title: slug,
    state: "open", meta: null, seen_at: null, transcript_id: null, permission_mode: null,
  }
}

const idleTailer = {
  get: () => ({ turn: "idle" }), foreignIds: () => [], subAgent: () => undefined,
  forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
} as unknown as Tailer

/** One project's router over its own storage, with a codex app-server stub that records what it is handed. */
function tenant(home: string, id: string, name: string) {
  const dir = join(home, "code", name)
  mkdirSync(dir, { recursive: true })
  registerProject({ dir, id }, home)
  const project: Project = { dir, id, name, label: name, stateDir: dir, cwdSlug: name }
  const storage = createStorage(join(dir, "ui.db"), id)
  const snapshot = { threads: [] } as unknown as BoardSnapshot
  const board = { refresh: () => snapshot, snapshot: async () => snapshot } as unknown as BoardManager
  const sent: Array<{ threadSlug: string; sessionId: string; text: string }> = []
  const tenants: Array<ReturnType<NonNullable<AppContext["activeTenants"]>>[number]> = []
  const ctx = {
    project, storage, board, tailer: idleTailer,
    transcriptChange: new Emitter<string[]>(),
    bus: new Bus(),
    codexAppServer: {
      binding: () => ({ state: "active", currentTurnId: null }),
      turnLiveness: () => undefined,
      resumeOwnedSession: async () => {},
      followUp: async (input: { threadSlug: string; sessionId: string; text: string }) => void sent.push(input),
    },
    activeTenants: () => tenants,
  } as unknown as AppContext
  const router = createRouter(ctx)
  const thread = (slug: string, title?: string, runs: { mode?: string; backend?: "claude" | "codex" } = {}) => {
    storage.upsertSession({ ...row(slug), permission_mode: runs.mode ?? null })
    storage.setBackend(slug, runs.backend ?? "codex")
    storage.setCodexRuntime(slug, "app-server")
    if (title) storage.setTitle(slug, title)
  }
  return { project, storage, ctx, router, sent, tenants, thread }
}

/** Open every tenant in every other's view, the way the server's tenant map lists them. */
function serve(...all: Array<ReturnType<typeof tenant>>) {
  for (const t of all) {
    t.tenants.push(...all.map((o) => ({ project: o.project, board: o.ctx.board, storage: o.storage, threadInbox: o.ctx.threadInbox })))
  }
  return () => { for (const t of all) t.storage.close() }
}

test("a bare slug that lives only in another project is delivered there, by that project's router, and names the sender's project", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  const close = serve(frizz, nub)
  t.after(close)
  frizz.thread("audit-the-relay", "Audit the relay")
  nub.thread("bump-the-sdk", "Bump the SDK")

  const receipt = await frizz.router.steerThread.handler({ input: { from: "audit-the-relay", to: "bump-the-sdk", message: "The relay needs 0.3.311." } })

  assert.deepEqual(receipt, { slug: "bump-the-sdk", title: "Bump the SDK", delivery: "resting", project: "nub" })
  assert.equal(frizz.sent.length, 0, "nothing is delivered on the sender's own board")
  assert.equal(nub.sent.length, 1)
  assert.equal(nub.sent[0].sessionId, "sid-bump-the-sdk", "the target's CURRENT session, read from its own project")
  assert.deepEqual(parseThreadMessage(nub.sent[0].text), {
    slug: "audit-the-relay", title: "Audit the relay", project: "frizz", body: "The relay needs 0.3.311.",
  })
  assert.match(nub.sent[0].text, /run `frizzctl steer audit-the-relay --project frizz`\./, "the reply is addressed back across")

  // …and the reply, sent the way the guidance says, lands back on the first project's board.
  const back = await nub.router.steerThread.handler({ input: { from: "bump-the-sdk", to: "audit-the-relay", project: "frizz", message: "Bumped." } })
  assert.equal(back.project, "frizz")
  assert.equal(frizz.sent.length, 1)
  assert.equal(parseThreadMessage(frizz.sent[0].text)?.project, "nub")
})

test("this project wins a slug both have, and `project` reaches the other one by slug or by id", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("sender")
  frizz.thread("fix-tests")
  nub.thread("fix-tests")

  const local = await frizz.router.steerThread.handler({ input: { from: "sender", to: "fix-tests", message: "here" } })
  assert.equal(local.project, undefined, "the thread beside the sender, as before steer crossed projects")
  assert.equal(frizz.sent.length, 1)
  assert.equal(parseThreadMessage(frizz.sent[0].text)?.project, undefined, "a same-project message names no project")

  await frizz.router.steerThread.handler({ input: { from: "sender", to: "fix-tests", project: "nub", message: "there" } })
  await frizz.router.steerThread.handler({ input: { from: "sender", to: "fix-tests", project: NUB, message: "there, by id" } })
  assert.deepEqual(nub.sent.map((s) => parseThreadMessage(s.text)?.body), ["there", "there, by id"])

  // Naming the sender's OWN project is the local thread, and its own slug there is still itself.
  await frizz.router.steerThread.handler({ input: { from: "sender", to: "fix-tests", project: "frizz", message: "own project, named" } })
  assert.equal(frizz.sent.length, 2)
  await assert.rejects(
    frizz.router.steerThread.handler({ input: { from: "sender", to: "sender", project: "frizz", message: "me" } }),
    /That is your own thread/,
  )
  // The same slug in ANOTHER project is a different thread, not the sender.
  nub.thread("sender")
  await frizz.router.steerThread.handler({ input: { from: "sender", to: "sender", project: "nub", message: "my namesake" } })
  assert.equal(nub.sent.at(-1)?.threadSlug, "sender")
})

test("refusals name the fix: an ambiguous slug, an unknown project, a closed one, a missing thread", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  const zod = tenant(home, ZOD, "zod")
  // zod is registered but NOT open in this process: only frizz and nub are served.
  t.after(serve(frizz, nub))
  t.after(() => zod.storage.close())
  frizz.thread("sender")
  nub.thread("shared-name")
  zod.thread("shared-name")
  const other = tenant(home, "c4d5e6f7-0a1b-4c2d-9e3f-4a5b6c7d8e9f", "other")
  t.after(() => other.storage.close())
  other.thread("shared-name")
  frizz.tenants.push({ project: other.project, board: other.ctx.board, storage: other.storage, threadInbox: other.ctx.threadInbox })

  await assert.rejects(
    frizz.router.steerThread.handler({ input: { from: "sender", to: "shared-name", message: "which?" } }),
    /no thread `shared-name` in this project, and 2 other projects have one \(`nub`, `other`\), so nothing was sent\. Pass `--project <slug>`/,
  )
  await assert.rejects(
    frizz.router.steerThread.handler({ input: { from: "sender", to: "shared-name", project: "nope", message: "x" } }),
    /no project `nope` on this machine.*the projects are .*`nub`/,
  )
  await assert.rejects(
    frizz.router.steerThread.handler({ input: { from: "sender", to: "shared-name", project: "zod", message: "x" } }),
    /project `zod` is registered but not open in this Frizz/,
  )
  await assert.rejects(
    frizz.router.steerThread.handler({ input: { from: "sender", to: "no-such-thread", project: "nub", message: "x" } }),
    /no thread `no-such-thread` in project `nub`/,
  )
  await assert.rejects(
    frizz.router.steerThread.handler({ input: { from: "sender", to: "no-such-thread", message: "x" } }),
    /no thread `no-such-thread` in this project or any other open one/,
  )
  assert.equal(nub.sent.length + zod.sent.length + other.sent.length + frizz.sent.length, 0, "a refused steer reaches no worker")
})

// A worker is told about threads by name ("tell the releaser"), and a steer takes a slug. Handed a name, it
// sends nothing and says which threads the name matches, wherever they are.
test("a steer handed a thread's name instead of its slug sends nothing and names the threads it matches", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("sender")
  frizz.thread("cut-a-patch", "Releaser")
  nub.thread("ship-nub", "Releaser for nub")
  const view = (slug: string, title: string, over: Record<string, unknown> = {}) =>
    ({ id: slug, title, titleAuto: false, kind: "session", state: "open", runtime: "turn-idle", subAgents: [], bgShells: [], watches: [], questions: [], ...over }) as unknown as ThreadView
  ;(await frizz.ctx.board.snapshot()).threads.push(view("sender", "sender"), view("cut-a-patch", "Releaser", { runtime: "running" }))
  ;(await nub.ctx.board.snapshot()).threads.push(view("ship-nub", "Releaser for nub", { needsYou: true }))

  await assert.rejects(
    frizz.router.steerThread.handler({ input: { from: "sender", to: "the releaser", message: "0.15.60 is ready" } }),
    new RegExp(
      "no thread has the slug `the releaser`, so nothing was sent\\. Threads whose name matches it: " +
      "`cut-a-patch` «Releaser» \\(this project, active\\); `ship-nub` «Releaser for nub» \\(project `nub`, rested\\)\\. " +
      "Pass the slug of the one you mean",
    ),
  )
  assert.equal(frizz.sent.length + nub.sent.length, 0, "a name is never delivered on a guess")
  // A slug still goes straight through, and a name nothing matches keeps the plain refusal.
  await frizz.router.steerThread.handler({ input: { from: "sender", to: "cut-a-patch", message: "0.15.60 is ready" } })
  assert.equal(frizz.sent.length, 1)
  await assert.rejects(
    frizz.router.steerThread.handler({ input: { from: "sender", to: "nothing called this", message: "x" } }),
    /no thread `nothing called this` in this project or any other open one/,
  )
})

// A worker knows a sibling by the session id in its scratch path as often as by the slug in its link, and
// a steer handed one was refused as "no thread": most of the distinct refusals measured on 2026-11-09.
test("a thread is found by its session id where no slug matches, here or in another project, and never the sender", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("sender")
  frizz.thread("fix-tests", "Fix the tests")
  nub.thread("bump-the-sdk", "Bump the SDK")

  const local = await frizz.router.steerThread.handler({ input: { from: "sender", to: "sid-fix-tests", message: "here" } })
  assert.deepEqual(local, { slug: "fix-tests", title: "Fix the tests", delivery: "resting" })
  assert.deepEqual(frizz.sent.map((s) => [s.threadSlug, s.sessionId]), [["fix-tests", "sid-fix-tests"]], "delivered to the thread, by its slug")

  const across = await frizz.router.steerThread.handler({ input: { from: "sender", to: "sid-bump-the-sdk", message: "there" } })
  assert.deepEqual(across, { slug: "bump-the-sdk", title: "Bump the SDK", delivery: "resting", project: "nub" })
  const named = await frizz.router.steerThread.handler({ input: { from: "sender", to: "sid-bump-the-sdk", project: "nub", message: "there, named" } })
  assert.equal(named.slug, "bump-the-sdk")
  assert.deepEqual(nub.sent.map((s) => s.threadSlug), ["bump-the-sdk", "bump-the-sdk"])

  // The sender's own session id is the sender.
  await assert.rejects(
    frizz.router.steerThread.handler({ input: { from: "sender", to: "sid-sender", message: "me" } }),
    /That is your own thread/,
  )
  // A slug still wins over another thread's session id that happens to spell it.
  frizz.thread("sid-bump-the-sdk", "Named like an id")
  const slug = await frizz.router.steerThread.handler({ input: { from: "sender", to: "sid-bump-the-sdk", message: "the slug" } })
  assert.deepEqual([slug.slug, slug.project], ["sid-bump-the-sdk", undefined])
  assert.equal(frizz.sent.length, 2)
})

// What a worker is refused arrives as a refusal (HTTP 409 through the RPC mount), not as a server fault.
test("a steer that names nothing, or the sender, is refused rather than failed", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("sender")
  const refusal = (input: { to: string; project?: string }) =>
    frizz.router.steerThread.handler({ input: { from: "sender", message: "x", ...input } }).then(() => null, (err: unknown) => err)
  for (const input of [{ to: "no-such-thread" }, { to: "no-such-thread", project: "nub" }, { to: "sender" }, { to: "x", project: "nope" }]) {
    assert.ok(await refusal(input) instanceof RpcRefusal, JSON.stringify(input))
  }
})

// `frizzctl steer` runs unasked in every permission mode, so it is how a thread the human narrowed can
// ask one that asks nobody to act for it. The receiver is told, where the two modes can be compared.
test("a message from a thread in a tighter mode says so to the receiver: same harness only, on this board or across", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("narrowed", undefined, { mode: "default" })
  frizz.thread("peer", undefined, { mode: "bypassPermissions" })
  frizz.thread("open", undefined, { mode: "bypassPermissions" })
  frizz.thread("unknown")
  frizz.thread("other-harness", undefined, { mode: "default", backend: "claude" })
  nub.thread("far", undefined, { mode: "bypassPermissions" })
  const steer = async (from: string, to: string, on = frizz) => {
    await frizz.router.steerThread.handler({ input: { from, to, message: "Push the branch." } })
    return on.sent.at(-1)!.text
  }
  const mark = /That thread runs in `default` permission mode, tighter than yours \(`bypassPermissions`\)/

  assert.match(await steer("narrowed", "open"), mark)
  assert.match(await steer("narrowed", "far", nub), mark, "the sender's own project says what it runs as")
  const [item] = (await nub.router.ownInbox.handler({ input: { slug: "far" } })).items
  const reopened = await nub.router.ownInbox.handler({ input: { slug: "far", id: item.id } })
  assert.equal(reopened.message, nub.sent.at(-1)!.text, "history keeps the same permission guidance")
  assert.doesNotMatch(item.preview, /Push the branch/, "no instruction without its permission boundary")
  assert.doesNotMatch(await steer("peer", "open"), /permission mode/, "equals are colleagues")
  assert.doesNotMatch(await steer("open", "narrowed"), /permission mode/, "and so is a looser sender")
  assert.doesNotMatch(await steer("unknown", "open"), /permission mode/, "a row with no recorded mode claims nothing")
  assert.doesNotMatch(await steer("other-harness", "open"), /permission mode/, "the modes of two harnesses do not compare")
})

// A STEER IS A WAIT ON ITS REPLY (2026-12-01): the sender may name the target under `threads:` until the
// target steers back, on either board (child-threads.ts awaitedThreads). Both halves are recorded by the
// routers themselves, so this pins them across the real seam: the sender's project records the steer, and
// the reply, delivered by the sender's own router, ends it there.
test("a steer or a question to a thread a usage limit holds is queued by its own project, and the receipt says so", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("audit-the-relay", "Audit the relay")
  nub.thread("bump-the-sdk", "Bump the SDK")
  const held: Array<{ slug: string; sessionId: string; id: string; message: string; sender: string }> = []
  ;(nub.ctx as { scheduler?: unknown }).scheduler = {
    holdThreadMessage: (input: (typeof held)[number]) => { held.push(input); return "its session usage limit has not come down" },
  }

  const receipt = await frizz.router.steerThread.handler({ input: { from: "audit-the-relay", to: "bump-the-sdk", message: "The relay needs 0.3.311." } })
  assert.deepEqual(receipt, { slug: "bump-the-sdk", title: "Bump the SDK", delivery: "held", project: "nub" })
  assert.equal(nub.sent.length, 0, "nothing reached the stopped thread's runtime")
  assert.equal(held.length, 1)
  assert.equal(held[0].sessionId, "sid-bump-the-sdk")
  assert.equal(held[0].sender, "frizz/audit-the-relay")
  assert.equal(parseThreadMessage(held[0].message)?.body, "The relay needs 0.3.311.")
  const inbox = await nub.router.ownInbox.handler({ input: { slug: "bump-the-sdk" } })
  assert.deepEqual(inbox.items.map((i) => [i.id, i.acceptedAt !== null]), [[held[0].id, true]], "its inbox keeps it, accepted")

  const asked = await frizz.router.askThread.handler({ input: { from: "audit-the-relay", to: "bump-the-sdk", question: "Which version ships?" } })
  assert.equal(asked.delivery, "held")
  assert.equal(held.length, 2)
  assert.equal(parseThreadMessage(held[1].message)?.ask?.id, asked.id)
})

test("a steer is recorded as a wait on its reply, and the reply across projects ends it", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("audit-the-relay")
  frizz.thread("copywriter")
  nub.thread("bump-the-sdk")

  await frizz.router.steerThread.handler({ input: { from: "audit-the-relay", to: "bump-the-sdk", message: "Draft the note?" } })
  await frizz.router.steerThread.handler({ input: { from: "audit-the-relay", to: "copywriter", message: "And the blurb?" } })
  const waiting = () => frizz.storage.listThreadSteers("audit-the-relay").map((s) => [s.to_project, s.to_slug, s.replied_at === null])
  assert.deepEqual(waiting(), [["nub", "bump-the-sdk", true], ["frizz", "copywriter", true]])

  await nub.router.steerThread.handler({ input: { from: "bump-the-sdk", to: "audit-the-relay", project: "frizz", message: "Drafted." } })
  assert.deepEqual(waiting(), [["nub", "bump-the-sdk", false], ["frizz", "copywriter", true]], "only the thread that answered")
  assert.deepEqual(nub.storage.listThreadSteers("bump-the-sdk").map((s) => [s.to_project, s.to_slug]), [["frizz", "audit-the-relay"]], "the reply is a steer of its own")

  await frizz.router.steerThread.handler({ input: { from: "copywriter", to: "audit-the-relay", message: "Here it is." } })
  assert.deepEqual(waiting(), [["nub", "bump-the-sdk", false], ["frizz", "copywriter", false]], "a reply on the same board ends its wait too")
})

test("a steer to a thread another project's thread took over waits on, and is answered by, the one that took it", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("audit-the-relay")
  nub.thread("bump-the-sdk")
  nub.thread("bump-the-sdk-on-codex")
  // `frizzctl takeover`: the second thread continues the first, which is Done.
  nub.storage.setState("bump-the-sdk", "archived")
  nub.storage.takeOverThread({ from: "bump-the-sdk", to: "bump-the-sdk-on-codex", atMs: Date.now() })

  const receipt = await frizz.router.steerThread.handler({ input: { from: "audit-the-relay", to: "bump-the-sdk", project: "nub", message: "Draft the note?" } })
  assert.equal(receipt.slug, "bump-the-sdk-on-codex")
  assert.deepEqual(nub.sent.map((s) => s.threadSlug), ["bump-the-sdk-on-codex"])
  assert.equal(nub.storage.getSession("bump-the-sdk")?.state, "archived", "the old thread is never reopened")
  const waiting = () => frizz.storage.listThreadSteers("audit-the-relay").map((s) => [s.to_project, s.to_slug, s.replied_at === null])
  assert.deepEqual(waiting(), [["nub", "bump-the-sdk-on-codex", true]], "the wait is on the thread that will answer")

  await nub.router.steerThread.handler({ input: { from: "bump-the-sdk-on-codex", to: "audit-the-relay", project: "frizz", message: "Drafted." } })
  assert.deepEqual(waiting(), [["nub", "bump-the-sdk-on-codex", false]], "its reply ends the wait")
})

// ORCHESTRATOR / GOD-MODE THREAD CONTROLS (`controlThread`) — real routers over real SQLite,
// locally and across projects. Pins self-archive (without a done card), cross-project archiving,
// reopening, pinning, renaming, snoozing/waking, cross-thread goals, answering/dismissing question
// cards, ticking human steps, profile/permission changes, interaction approve/deny, stop/compact/
// forget/stop-op, and the privilege-escalation guards.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { RpcRefusal } from "@frizz/rpc/server"
import { type AskedQuestion, type BoardSnapshot, type Settings, type ThreadView } from "@frizz/shared"
import { registeredDoneFence, type BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import { registerProject } from "./project-registry.ts"
import { createRouter } from "./router.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import type { SessionTelemetry, Tailer } from "./tailer.ts"
import { rowSnooze } from "./thread-snooze.ts"

const FRIZZ = "5d6e7f80-1a2b-4c3d-8e9f-0a1b2c3d4e5f"
const NUB = "0b1f3a52-58c4-4c6e-9d0e-7f8a2b3c4d5e"

function homeSandbox(t: { after: (fn: () => void) => void }): string {
  const home = mkdtempSync(join(tmpdir(), "frizz-thread-control-"))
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

function row(slug: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: "2026-12-08T00:00:00.000Z",
    last_read_at: null, unread: 0, exited: 1, archived: 0, rested_at: "2026-12-08T01:00:00.000Z",
    title_auto: 0, title: slug, state: "open", meta: null, seen_at: null, transcript_id: null,
    permission_mode: "bypassPermissions", ...over,
  }
}

function tenant(home: string, id: string, name: string) {
  const dir = join(home, "code", name)
  mkdirSync(dir, { recursive: true })
  registerProject({ dir, id }, home)
  const project: Project = { dir, id, name, label: name, stateDir: dir, cwdSlug: name }
  const storage = createStorage(join(dir, "ui.db"), id)
  const interactions = storage.interactions
  const teleBySlug = new Map<string, Partial<SessionTelemetry>>()
  const extraViews = new Map<string, Partial<ThreadView>>()
  const compacted: string[] = []
  const retired: string[] = []
  let kicked = 0

  const buildSnapshot = (): BoardSnapshot => {
    const threads: ThreadView[] = storage.allSessions().map((s) => {
      const tele = teleBySlug.get(s.slug)
      const extra = extraViews.get(s.slug)
      return {
        id: s.slug,
        sessionId: s.session_id,
        title: s.title ?? s.slug,
        status: "active",
        mechanism: null,
        humanBlocked: false,
        ready: false,
        dependsOn: [],
        externalDeps: [],
        agents: [],
        errors: [],
        warnings: [],
        runtime: tele?.turn === "in-flight" ? "running" : s.exited === 1 ? "exited" : "turn-idle",
        unread: false,
        archived: s.state === "archived" || s.archived === 1,
        hasPlan: false,
        subAgents: tele?.subAgents ?? [],
        bgShells: tele?.bgShells ?? [],
        watches: [],
        questions: [],
        pendingQuestion: false,
        kind: "session",
        state: s.state ?? "open",
        pinnedAt: s.pinned_at ?? undefined,
        snooze: rowSnooze(s, Date.now()),
        ...extra,
      } as ThreadView
    })
    return { projectDir: dir, projectName: name, projectLabel: name, threads, errors: [], warnings: [] }
  }

  const board = {
    snapshot: async () => buildSnapshot(),
    currentSeq: () => 0,
    deltasSince: () => null,
    snapshotState: async () => ({ board: buildSnapshot(), seq: 0 }),
    rebuild: async () => buildSnapshot(),
    refresh: () => buildSnapshot(),
    start: async () => {},
    stop: async () => {},
  } as unknown as BoardManager

  const tailer: Tailer = {
    get: (slug: string) => teleBySlug.get(slug) as SessionTelemetry | undefined,
    foreignIds: () => [],
    subAgent: () => undefined,
    forget: () => {},
    start: () => {},
    stop: () => {},
    tick: () => {},
  }
  const bus = new Bus()
  const enders: (() => void)[] = []
  const tenants: Array<ReturnType<NonNullable<AppContext["activeTenants"]>>[number]> = []
  const ctx = {
    project, storage, interactions, board, tailer, bus,
    transcriptChange: new Emitter<string[]>(),
    endWithContext: (fn: () => void) => { enders.push(fn) },
    getSettings: () => ({ permissionMode: "bypassPermissions" }) as unknown as Settings,
    scheduler: { kick: () => { kicked++ } },
    claudeBroker: {
      isDaemonAlive: () => false,
      stopDaemon: async () => true,
      releaseSession: () => {},
      retireDaemon: (req: { threadSlug: string }) => { retired.push(req.threadSlug); return true },
      followUp: async (req: { threadSlug: string; text: string }) => { if (req.text === "/compact") compacted.push(req.threadSlug) },
    },
    activeTenants: () => tenants,
  } as unknown as AppContext

  const router = createRouter(ctx)

  const thread = (slug: string, opts: Partial<SessionRow> & { turn?: "idle" | "in-flight"; view?: Partial<ThreadView> } = {}) => {
    const { turn, view, ...over } = opts
    storage.upsertSession(row(slug, { backend: "claude", claude_runtime: "broker", ...over }))
    storage.setBackend(slug, over.backend ?? "claude")
    if ((over.backend ?? "claude") === "claude") storage.setClaudeRuntime(slug, "broker")
    if (over.permission_mode) storage.setPermissionMode(slug, over.permission_mode)
    if ((turn ?? "idle") === "idle") storage.setRestedAt(slug, over.rested_at ?? "2026-12-08T01:00:00.000Z")
    teleBySlug.set(slug, { turn: turn ?? "idle", subAgents: [], bgShells: [] })
    if (view) extraViews.set(slug, view)
  }

  const rest = async (slug: string, at: Date) => {
    const tele = teleBySlug.get(slug) ?? { subAgents: [], bgShells: [] }
    tele.turn = "idle"
    tele.lastAssistantAt = at.toISOString()
    teleBySlug.set(slug, tele)
    bus.publish({ type: "notify", slug, kind: "turn-done", title: slug })
    await new Promise((r) => setTimeout(r, 30))
  }

  return {
    project, storage, interactions, ctx, router, tenants, teleBySlug, extraViews, compacted, retired,
    getKicked: () => kicked,
    thread, rest,
    close: () => { for (const end of enders) end(); storage.close() },
  }
}

function serve(...all: Array<ReturnType<typeof tenant>>) {
  for (const t of all) {
    t.tenants.push(...all.map((o) => ({
      project: o.project,
      board: o.ctx.board,
      storage: o.storage,
      threadInbox: o.ctx.threadInbox,
      threadReader: o.ctx.threadReader,
      threadController: o.ctx.threadController,
    })))
  }
}

test("bare self-archive schedules turn-end archive without drawing an empty Done card, and cleans up", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  t.after(() => frizz.close())
  serve(frizz)

  frizz.thread("worker", { turn: "in-flight", exited: 0 })
  const res = await frizz.router.controlThread.handler({
    input: { from: "worker", command: { action: "archive" } },
  })
  assert.equal(res.ok, true)
  assert.equal(res.self, true)
  assert.equal(res.scheduledAtRest, true)
  assert.equal(frizz.storage.getSession("worker")?.state, "open", "mid-turn: stays open until rest")
  // An empty-body self-archive sentinel must NOT draw an empty Done card on the board.
  assert.equal(registeredDoneFence(frizz.storage.getThreadDone("worker"), undefined), undefined)

  await frizz.rest("worker", new Date(Date.now() + 1_000))
  const after = frizz.storage.getSession("worker")!
  assert.equal(after.state, "archived")
  assert.equal(after.archived, 1)
  assert.equal(frizz.storage.getThreadDone("worker"), undefined, "empty sentinel row removed after archiving")
  assert.deepEqual(frizz.storage.listHumanInteractions("worker").map((i) => i.kind), ["done"])
})

test("bare self-archive refuses open questions/watches unless --force drops them", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  t.after(() => frizz.close())
  serve(frizz)

  frizz.thread("worker", { turn: "in-flight", exited: 0 })
  const q: AskedQuestion = { question: "Ship it?", handle: "ship-it", kind: "question", options: [{ label: "Yes" }, { label: "No" }] }
  await frizz.router.ask.handler({ input: { slug: "worker", questions: [q] } })
  frizz.storage.armThreadWatch({ id: "wch_1", slug: "worker", kind: "shell", target: "sh_1", createdAtMs: Date.now(), expiresAtMs: Date.now() + 3_600_000 })

  const blocked = await frizz.router.controlThread.handler({
    input: { from: "worker", target: "self", command: { action: "archive" } },
  })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.blockingQuestions?.length, 1)
  assert.equal(blocked.blockingWatches?.length, 1)

  const forced = await frizz.router.controlThread.handler({
    input: { from: "worker", target: "self", command: { action: "archive", force: true } },
  })
  assert.equal(forced.ok, true)
  assert.equal(forced.scheduledAtRest, true)
  assert.equal(frizz.storage.listThreadQuestions("worker", { openOnly: true }).length, 0)
  assert.equal(frizz.storage.listThreadWatches("worker", { armedOnly: true }).length, 0)

  await frizz.rest("worker", new Date(Date.now() + 1_000))
  assert.equal(frizz.storage.getSession("worker")?.state, "archived")
})

// "UNTIL ACTIVITY" HAS TWO AUTHORS (2026-12-23). The human's goes at the top of their Snoozed list, on any rested
// thread. An agent's is refused where nothing could wake the thread, is marked as an agent's, and never replaces
// the human's. The human's ends when they answer what the thread asked.
test("the human snoozes any rested thread until activity; an agent's is marked as its own and leaves the human's standing", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  t.after(() => frizz.close())
  serve(frizz)
  frizz.thread("orch")
  frizz.thread("parked")
  frizz.thread("busy", { turn: "in-flight", exited: 0 })
  frizz.thread("finished", { state: "archived", archived: 1 })
  frizz.thread("watching", { view: { wakesOnItsOwn: true } })
  const at = (slug: string) => frizz.storage.getSession(slug)!.indefinite_snooze_at
  const park = (slug: string) => frizz.router.snoozeAwaitingBackground.handler({ input: { slug, sessionId: `sid-${slug}` } })

  const control = (command: Record<string, unknown>, target = "parked") => ({ from: "orch", target, command: { action: "snooze", ...command } })
  const author = (slug: string) => frizz.storage.getSession(slug)!.undated_snooze_by_agent === 1 ? "an agent" : "the human"

  // Nothing would ever wake this thread, so only the human may park it.
  await assert.rejects(frizz.router.controlThread.handler({ input: control({ untilActivity: true }) as never }), /Nothing can wake/)
  assert.equal(at("parked"), null)
  await park("parked")
  assert.ok(at("parked"))
  assert.equal(author("parked"), "the human")
  await frizz.router.controlThread.handler({ input: control({ untilActivity: true }, "watching") as never })
  assert.ok(at("watching"))
  assert.equal(author("watching"), "an agent")
  await park("watching")
  assert.equal(author("watching"), "the human", "the human's replaces an agent's")
  await assert.rejects(park("busy"), /working/)
  await assert.rejects(park("finished"), /Reopen/)
  assert.deepEqual([at("busy"), at("finished")], [null, null])

  const since = at("parked")
  await frizz.router.controlThread.handler({ input: control({ until: new Date(Date.now() + 3_600_000).toISOString() }) as never })
  await frizz.router.controlThread.handler({ input: control({ untilActivity: true }) as never })
  const row = frizz.storage.getSession("parked")!
  assert.deepEqual([row.indefinite_snooze_at, row.snoozed_until, author("parked")], [since, null, "the human"], "no snooze of an agent's replaces the human's")
  await frizz.router.controlThread.handler({ input: control({ until: null }) as never })
  assert.equal(at("parked"), null, "waking it goes through")

  const q: AskedQuestion = { question: "Ship it?", handle: "ship-it", kind: "question", options: [{ label: "Yes" }, { label: "No" }] }
  await frizz.router.ask.handler({ input: { slug: "parked", questions: [q] } })
  await park("parked")
  const asked = frizz.storage.listThreadQuestions("parked", { openOnly: true })[0]!
  await frizz.router.answerQuestions.handler({ input: { slug: "parked", answers: [{ questionId: asked.id, question: "Ship it?", chosen: ["Yes"] }] } })
  assert.equal(at("parked"), null, "answering it is coming back to it")
})

test("orchestrator archives (with confirmation hold & --force), reopens, pins, renames, snoozes, and sets goals across projects", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(() => { frizz.close(); nub.close() })
  serve(frizz, nub)

  frizz.thread("orch", { permission_mode: "bypassPermissions" })
  nub.thread("busy", { title: "Busy work", turn: "in-flight", exited: 0, permission_mode: "auto" })
  nub.thread("idle-one", { title: "Idle work", turn: "idle", exited: 1, permission_mode: "auto", view: { wakesOnItsOwn: true } })

  // Pin & unpin across projects
  const pinned = await frizz.router.controlThread.handler({
    input: { from: "orch", target: "idle-one", project: "nub", command: { action: "pin", pinned: true } },
  })
  assert.equal(pinned.ok, true)
  assert.equal(pinned.project, "nub")
  assert.ok(nub.storage.getSession("idle-one")?.pinned_at)

  await frizz.router.controlThread.handler({
    input: { from: "orch", target: "idle-one", project: "nub", command: { action: "pin", pinned: false } },
  })
  assert.equal(nub.storage.getSession("idle-one")?.pinned_at, null)

  // Rename across projects (human-level title)
  await frizz.router.controlThread.handler({
    input: { from: "orch", target: "idle-one", command: { action: "rename", title: "Renamed by orchestrator" } },
  })
  assert.equal(nub.storage.getSession("idle-one")?.title, "Renamed by orchestrator")

  // Snooze with scheduled prompt, then until-activity, then wake now
  const future = new Date(Date.now() + 3_600_000).toISOString()
  await frizz.router.controlThread.handler({
    input: { from: "orch", target: "idle-one", project: "nub", command: { action: "snooze", until: future, prompt: "Check CI" } },
  })
  assert.equal(nub.storage.getSession("idle-one")?.snoozed_until, future)
  assert.equal(nub.storage.getSession("idle-one")?.snooze_prompt, "Check CI")

  await frizz.router.controlThread.handler({
    input: { from: "orch", target: "idle-one", project: "nub", command: { action: "snooze", untilActivity: true } },
  })
  assert.equal(nub.storage.getSession("idle-one")?.snoozed_until, null)
  assert.ok(nub.storage.getSession("idle-one")?.indefinite_snooze_at)

  await frizz.router.controlThread.handler({
    input: { from: "orch", target: "idle-one", project: "nub", command: { action: "snooze", until: null, prompt: null } },
  })
  assert.equal(nub.storage.getSession("idle-one")?.snoozed_until, null)
  assert.equal(nub.storage.getSession("idle-one")?.indefinite_snooze_at, null)

  // Goal start, get, stop across projects
  const armed = await frizz.router.controlThread.handler({
    input: {
      from: "orch", target: "idle-one", project: "nub",
      command: { action: "goal", subaction: "start", prompt: "Keep going until green", stopHook: true, heartbeat: false, postCompaction: false },
    },
  })
  assert.equal(armed.ok, true)
  assert.equal(armed.recurringPrompt?.prompt, "Keep going until green")

  const readGoal = await frizz.router.controlThread.handler({
    input: { from: "orch", target: "idle-one", project: "nub", command: { action: "goal", subaction: "get" } },
  })
  assert.equal(readGoal.recurringPrompt?.prompt, "Keep going until green")

  await frizz.router.controlThread.handler({
    input: { from: "orch", target: "idle-one", project: "nub", command: { action: "goal", subaction: "stop" } },
  })
  const afterStop = await frizz.router.controlThread.handler({
    input: { from: "orch", target: "idle-one", project: "nub", command: { action: "goal", subaction: "get" } },
  })
  assert.equal(afterStop.recurringPrompt, null)

  // Archive live thread: refused without --force, succeeds with --force + --leave-pinned
  const holdRes = await frizz.router.controlThread.handler({
    input: { from: "orch", target: "busy", project: "nub", command: { action: "archive" } },
  })
  assert.equal(holdRes.ok, false)
  assert.equal(holdRes.needsConfirmation, true)
  assert.equal(holdRes.hold?.turnInFlight, true)
  assert.equal(nub.storage.getSession("busy")?.state, "open")

  const forceRes = await frizz.router.controlThread.handler({
    input: { from: "orch", target: "busy", project: "nub", command: { action: "archive", force: true, leavePinned: true } },
  })
  assert.equal(forceRes.ok, true)
  assert.equal(nub.storage.getSession("busy")?.state, "archived")
  assert.ok(nub.storage.getSession("busy")?.leave_pinned_at)

  // Reopen archived thread
  const reopenRes = await frizz.router.controlThread.handler({
    input: { from: "orch", target: "busy", project: "nub", command: { action: "reopen" } },
  })
  assert.equal(reopenRes.ok, true)
  assert.equal(nub.storage.getSession("busy")?.state, "open")
})

test("orchestrator answers & dismisses question cards (with danger/secret gates) and checks human steps", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  t.after(() => frizz.close())
  serve(frizz)

  frizz.thread("orch", { permission_mode: "bypassPermissions" })
  frizz.thread("worker", {
    permission_mode: "auto",
    view: { humanTodos: [{ id: "step_1", text: "Verify deploy", done: false, staged: false }] },
  })

  const storeQ: AskedQuestion = {
    handle: "store",
    question: "SQLite or JSON?",
    kind: "question",
    options: [
      { label: "SQLite", recommended: true, followUps: [{ handle: "path", question: "Where?", kind: "question", options: [{ label: "Local" }, { label: "Temp" }] }] },
      { label: "JSON" },
    ],
  }
  const dangerQ: AskedQuestion = {
    handle: "wipe",
    question: "Drop table?",
    kind: "question",
    danger: true,
    options: [{ label: "Drop it" }, { label: "Keep it" }],
  }
  const secretQ: AskedQuestion = {
    handle: "otp",
    question: "Paste npm OTP",
    kind: "question",
    secret: true,
  }
  await frizz.router.ask.handler({ input: { slug: "worker", questions: [storeQ, dangerQ, secretQ] } })

  // Answer with option + follow-up by fence handle (case-insensitive option matching)
  const ans = await frizz.router.controlThread.handler({
    input: {
      from: "orch", target: "worker",
      command: {
        action: "answer",
        answers: [{ questionId: "store", chosen: ["sqlite"], followUps: [{ questionId: "path", chosen: ["Local"] }] }],
      },
    },
  })
  assert.equal(ans.ok, true)
  assert.equal(ans.answered?.length, 1)
  assert.ok(frizz.getKicked() >= 1)

  // Secret question is always refused
  await assert.rejects(
    frizz.router.controlThread.handler({
      input: { from: "orch", target: "worker", command: { action: "answer", answers: [{ questionId: "otp", text: "123456" }] } },
    }),
    (err) => err instanceof RpcRefusal && /secret request/.test(err.message),
  )

  // Danger question cannot be dismissed, and requires --danger to answer
  await assert.rejects(
    frizz.router.controlThread.handler({
      input: { from: "orch", target: "worker", command: { action: "dismiss", ids: ["wipe"] } },
    }),
    (err) => err instanceof RpcRefusal && /marked danger/.test(err.message),
  )
  await assert.rejects(
    frizz.router.controlThread.handler({
      input: { from: "orch", target: "worker", command: { action: "answer", answers: [{ questionId: "wipe", chosen: ["Keep it"] }] } },
    }),
    (err) => err instanceof RpcRefusal && /--danger/.test(err.message),
  )
  const dangerOk = await frizz.router.controlThread.handler({
    input: { from: "orch", target: "worker", command: { action: "answer", answers: [{ questionId: "wipe", chosen: ["Keep it"] }], allowDanger: true } },
  })
  assert.equal(dangerOk.ok, true)

  // Check human step by 1-based index
  const stepOk = await frizz.router.controlThread.handler({
    input: { from: "orch", target: "worker", command: { action: "step", id: "1", done: true } },
  })
  assert.equal(stepOk.ok, true)
  assert.equal(frizz.storage.humanTodoTicksBySlug().get("worker")?.find((s) => s.item_id === "step_1")?.done_at != null, true)
})

test("privilege-escalation guards block narrowed threads from mutating looser threads, escalating permission, or approving prompts", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  t.after(() => frizz.close())
  serve(frizz)

  frizz.thread("narrow", { permission_mode: "plan" })
  frizz.thread("auto-orch", { permission_mode: "auto" })
  frizz.thread("bypass-orch", { permission_mode: "bypassPermissions" })
  frizz.thread("target", { permission_mode: "auto" })

  // Tighter thread cannot mutate looser thread
  await assert.rejects(
    frizz.router.controlThread.handler({
      input: { from: "narrow", target: "target", command: { action: "pin", pinned: true } },
    }),
    (err) => err instanceof RpcRefusal && /tighter than the target/.test(err.message),
  )
  // But read-only `goal get` is allowed
  const readOnly = await frizz.router.controlThread.handler({
    input: { from: "narrow", target: "target", command: { action: "goal", subaction: "get" } },
  })
  assert.equal(readOnly.ok, true)

  // Auto thread cannot escalate target (or self) to bypassPermissions
  await assert.rejects(
    frizz.router.controlThread.handler({
      input: { from: "auto-orch", target: "target", command: { action: "permission", mode: "bypassPermissions" } },
    }),
    (err) => err instanceof RpcRefusal && /tighter `auto` mode/.test(err.message),
  )
  await assert.rejects(
    frizz.router.controlThread.handler({
      input: { from: "auto-orch", command: { action: "permission", mode: "bypassPermissions" } },
    }),
    (err) => err instanceof RpcRefusal && /tighter `auto` mode/.test(err.message),
  )

  // Bypass orchestrator CAN change target's permission mode & profile & compact & approve permission prompts
  const permOk = await frizz.router.controlThread.handler({
    input: { from: "bypass-orch", target: "target", command: { action: "permission", mode: "bypassPermissions" } },
  })
  assert.equal(permOk.ok, true)
  assert.equal(frizz.storage.getSession("target")?.permission_mode, "bypassPermissions")

  const profOk = await frizz.router.controlThread.handler({
    input: { from: "bypass-orch", target: "target", command: { action: "profile", model: "opus", effort: "high" } },
  })
  assert.equal(profOk.ok, true)
  assert.equal(frizz.storage.getSession("target")?.model, "opus")
  assert.equal(frizz.storage.getSession("target")?.effort, "high")

  const compactOk = await frizz.router.controlThread.handler({
    input: { from: "bypass-orch", target: "target", command: { action: "compact" } },
  })
  assert.equal(compactOk.ok, true)
  assert.deepEqual(frizz.compacted, ["target"])

  // Pending permission interaction: auto thread refused, bypass orchestrator approves!
  const created = frizz.interactions.create({
    protocolVersion: 1,
    contentFormat: "plain-text",
    source: { kind: "tool", id: "bash", label: "Bash" },
    providerRequestId: "req-1",
    provider: { kind: "claude" },
    owner: { projectId: FRIZZ, threadSlug: "target", sessionId: "sid-target", turnId: "turn-1", itemId: "item-1", sessionEpoch: 1, capabilityRevision: 1 },
    allowedDecisions: [
      { id: "allow", semantic: "approve", label: "Allow once" },
      { id: "deny", semantic: "deny", label: "Deny" },
    ],
    payload: { kind: "command-approval", title: "Run tests", command: { summary: "npm test", preview: "npm test", redacted: true } },
    expiresAt: null,
  })
  const interactionId = created.interaction.id
  await assert.rejects(
    frizz.router.controlThread.handler({
      input: { from: "auto-orch", target: "target", command: { action: "approve", interactionId } },
    }),
    (err) => err instanceof RpcRefusal && /bypassPermissions|tighter/.test(err.message),
  )
  const approved = await frizz.router.controlThread.handler({
    input: { from: "bypass-orch", target: "target", command: { action: "approve", interactionId } },
  })
  assert.equal(approved.ok, true)
  assert.equal(frizz.interactions.get({ projectId: FRIZZ, threadSlug: "target", sessionId: "sid-target" }, interactionId)?.lifecycle, "resolved")

  // Forget exited phantom thread
  frizz.thread("phantom", { exited: 1 })
  const forgot = await frizz.router.controlThread.handler({
    input: { from: "bypass-orch", target: "phantom", command: { action: "forget" } },
  })
  assert.equal(forgot.ok, true)
  assert.equal(frizz.storage.getSession("phantom"), undefined)
})

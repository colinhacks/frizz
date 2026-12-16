#!/usr/bin/env node
// Delivery gate for a question one thread asks another (`frizzctl ask-thread`, `frizzctl reply`,
// packages/server/src/thread-asks.ts), driven through the real path: a worker's own `frizzctl` → the RPC →
// the other PROJECT's inbox → the broker daemon → the other worker's next turn → its rest → the scheduler.
//
// thread-asks.test.ts pins every rule on two routers and two schedulers with a recorded inbox. What it cannot
// show is the seam: that the commands exist on a worker's PATH, that the question and the reminder ARRIVE in
// another project's transcript, that a rest folded by the real tailer is what the scheduler reads, and that the
// answer wakes the thread parked on it. Only the model is replaced here (scripts/scripted-claude.mjs).
//
//   A. Asked across projects. The asker parks on the question's id and leaves the queue. The thread asked
//      tries `frizzctl done` (refused, exit 2), rests on a done fence without answering, is sent back with the
//      question, steers the asker instead (the receipt says that answered nothing), rests again, is sent back
//      again, and replies. The answer wakes the asker, and no reminder follows.
//   B. It never answers. Three reminders and no fourth; the asker is told no answer is coming.
//   C. `--later` lets it rest: no reminder, the asker told, the question still open; then the answer settles it.
//   D. The human marks the thread asked done: the asker is told within the grace and a tick.
//   E. `frizzctl unask` before it rests: it owes nothing and no reminder comes; a late `reply` is refused.
//   F. A rest on work of its own (`status: working`) is let through; the rest after it is not.
//
// Boot a stack with two projects, the scripted worker and the scheduler armed, from a shell with no Frizz
// worker variables in it, then:
//   nub scripts/adhoc-stack.mjs --port=NNNN --wakers --project=/abs/repo-a --also-project=/abs/repo-b \
//     --claude-bin=/abs/path/to/scripts/scripted-claude.mjs
//   nub scripts/verify-thread-asks.mjs --home=/abs/temp-home --port=NNNN [--only=A,C] [--run=2]
// Dispatched workers are DETACHED: kill each by pid when done.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createRpcClient } from "./lib/rpc-client.mjs"
import { THREAD_ASK_REMINDER_LEAD } from "../packages/shared/src/index.ts"

const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => a.replace(/^--/, "").split("=")))
const { home, port, run = "1" } = flags
if (!home || !port) {
  console.error("usage: nub scripts/verify-thread-asks.mjs --home=/abs/temp-home --port=NNNN [--only=A,C] [--run=N]")
  process.exit(1)
}
const TICK_MS = 10_000 // scheduler.ts `tickMs`
const WAKE_MS = 60_000 // the fold, a tick or two, and a loaded machine
const END_GRACE_MS = 30_000 // thread-asks.ts ASK_END_GRACE_MS

// (The registry also holds Home, the sandbox HOME itself.)
const projects = JSON.parse(readFileSync(join(home, ".frizz", "registry.json"), "utf8")).projects.filter((p) => p.slug !== "home")
if (projects.length !== 2) throw new Error(`this needs a stack with two projects; the registry has ${projects.length}`)
const apis = projects.map((p) => createRpcClient(`http://127.0.0.1:${port}/`, p.id))
if (!(await apis[0].waitForHealth())) throw new Error("the stack never answered /health")
const scratch = join(home, "thread-asks")
mkdirSync(scratch, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`
async function until(what, probe, timeoutMs = WAKE_MS) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const got = await probe()
    if (got) return got
    if (Date.now() > deadline) throw new Error(`timed out after ${secs(timeoutMs)} waiting for ${what}`)
    await sleep(100)
  }
}

const FIRST = "[script file=" // the dispatch prompt
const REMINDER = THREAD_ASK_REMINDER_LEAD
const QUESTION = 'ask-kind="question"'
const DONE_REST = "```done\n- Fixed the resolver in `src/resolver.ts`.\n```"

function caseContext(key) {
  const t = {
    failures: 0, lines: [], workers: [],
    check(label, ok, detail) {
      t.lines.push(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`)
      if (!ok) t.failures++
    },
    note: (text) => t.lines.push(`      ${text}`),
    file: (name) => join(scratch, `${key}-${run}.${name}`),
    /** Dispatch one scripted thread on project 0 (the one that asks) or 1 (the one asked). */
    async worker(project, name, turns) {
      const slug = `${name}-${key.toLowerCase()}${run}`
      const file = t.file(`${name}.json`)
      writeFileSync(file, JSON.stringify({ think: 150, turns, otherwise: { name: "unscripted", text: "Nothing was scripted for that message." } }, null, 1))
      const { sessionId } = await apis[project].mutate("dispatch", { prompt: `[script file=${file}] ${name}`, backend: "claude", slug, title: `${name === "asker" ? "Digest job" : "Resolver fix"} ${key}` })
      const w = handle(project, slug, sessionId, file)
      t.workers.push(w)
      return w
    },
  }
  return t
}

function handle(project, slug, sessionId, file) {
  const path = join(home, ".claude", "projects", projects[project].path.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`)
  const records = () => !existsSync(path) ? [] : readFileSync(path, "utf8").split("\n").flatMap((line, index) => {
    try { return line ? [{ index, ...JSON.parse(line) }] : [] } catch { return [] } // a last line caught mid-write
  })
  const starts = () => records().filter((r) => r.type === "user" && typeof r.message?.content === "string")
    .map((r) => ({ index: r.index, at: Date.parse(r.timestamp), text: r.message.content }))
  const rests = () => records().filter((r) => r.type === "assistant" && r.message?.stop_reason === "end_turn")
    .map((r) => ({ index: r.index, at: Date.parse(r.timestamp) }))
  const w = {
    slug, sessionId, project, starts, rests,
    start: (needle, { after = -1, timeoutMs } = {}) => until(`${slug}: a message carrying “${needle}”`, () => starts().find((s) => s.index > after && s.text.includes(needle)), timeoutMs),
    restAfter: (start, timeoutMs) => until(`${slug}: the rest after line ${start.index}`, () => rests().find((r) => r.index > start.index), timeoutMs),
    count: (needle) => starts().filter((s) => s.text.includes(needle)).length,
    board: async () => (await apis[project].query("board")).threads.find((x) => x.id === slug),
    activity: () => apis[project].mutate("listOwnThreadActivity", { slug }),
    /** What a command the worker ran printed, and how it exited. */
    tool(needle) {
      const all = records()
      const call = all.flatMap((r) => (r.type === "assistant" ? r.message.content.filter((b) => b.type === "tool_use") : [])).findLast((c) => c.input.command.includes(needle))
      const result = call && all.flatMap((r) => (r.type === "user" && Array.isArray(r.message?.content) ? r.message.content : [])).find((b) => b.tool_use_id === call.id)
      const output = typeof result?.content === "string" ? result.content : ""
      return { output, exit: result ? Number(/^Exit code (\d+)/.exec(output)?.[1] ?? 0) : undefined }
    },
    strays: () => (existsSync(`${file}.log`) ? readFileSync(`${file}.log`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []).filter((c) => c.entry === "otherwise" || c.entry === "generated"),
    digest: () => records().flatMap((r) => {
      const c = r.message?.content
      const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b.text ?? (b.type === "tool_use" ? `$ ${b.input?.command}` : b.type === "tool_result" ? `→ ${b.content}` : "")).join(" ") : ""
      return r.type === "user" || r.type === "assistant" ? [`  ${r.timestamp}  ${r.type.padEnd(9)} ${text.replace(/\s+/g, " ").slice(0, 400)}`] : []
    }),
  }
  return w
}

/** The asker's first turn: the real `ask-thread`, then a park on the id it printed. */
function asks(t, target, question) {
  const rest = t.file("park.md")
  return {
    name: "asks and parks", on: FIRST, textFile: rest,
    tools: [
      `frizzctl ask-thread ${target.slug} --project ${slugOf(target.project)} --question-file - <<'EOF' | tee ${t.file("receipt")}\n${question}\nEOF`,
      `id=$(grep -o 'ask_[0-9a-f]*' ${t.file("receipt")} | head -1); printf '%s' "$id" > ${t.file("id")}; printf '\`\`\`awaiting\nthreads: [%s]\nstatus: watching\nfor: 2h\n\`\`\`\n' "$id" > ${rest}`,
    ],
  }
}
/** A board's URL slug, as `--project` takes it. */
const slugOf = (project) => projects[project].slug
const replyWith = (t, answer, ...more) => ({ command: `frizzctl reply "$(cat ${t.file("id")})" ${more.join(" ")} --answer-file - <<'EOF'\n${answer}\nEOF`, description: "Answering the other thread" })
const idOf = (t) => readFileSync(t.file("id"), "utf8")
const settle = () => sleep(2 * TICK_MS + 2_000)

const CASES = {
  async A(t) {
    const target = await t.worker(1, "target", [
      { name: "finishes its own work", on: FIRST, text: DONE_REST },
      { name: "tries to finish without answering", on: QUESTION, tools: ["frizzctl done --body 'Fixed the resolver.'", "frizzctl activity"], text: DONE_REST },
      { name: "steers instead of replying", on: REMINDER, tools: [`frizzctl steer asker-a${run} --project ${slugOf(0)} --message 'It keeps the scope.'`], text: DONE_REST },
      { name: "replies", on: REMINDER, tools: [replyWith(t, "Yes: `@acme/app` stays `@acme/app`."), "frizzctl done --body 'Fixed the resolver.'"], text: "Answered, and my own work stands." },
    ])
    await target.restAfter(await target.start(FIRST))
    const asker = await t.worker(0, "asker", [
      asks(t, target, "Does your fix keep the scope in `normalizeId`?"),
      { name: "reads the steer", on: 'It keeps the scope.', textFile: t.file("park.md") },
      { name: "reads the answer", on: 'ask-kind="answer"', tools: ["frizzctl activity"], text: DONE_REST },
    ])
    const parked = await asker.restAfter(await asker.start(FIRST))
    const id = idOf(t)
    t.check("ask-thread prints an id and the asker rests on it", /^ask_[0-9a-f]{12}$/.test(id), asker.tool("ask-thread").output.split("\n")[0])
    const waiting = await until("the asker's park on the board", async () => {
      const b = await asker.board()
      return b?.runtime === "turn-idle" && b.lastAssistantAt && Date.parse(b.lastAssistantAt) >= parked.at ? b : undefined
    })
    t.check("…and leaves the human's queue", waiting.needsYou !== true, `needsYou ${waiting.needsYou}`)

    const asked = await target.start(QUESTION)
    t.check("the question arrives on the other project, naming the reply command", asked.text.includes(`frizzctl reply ${id}`) && asked.text.includes("normalizeId"))
    const unanswered = await target.restAfter(asked)
    const refused = target.tool("frizzctl done")
    t.check("`frizzctl done` is refused while it owes the answer", refused.exit === 2 && refused.output.includes(id), `exit ${refused.exit}`)
    t.check("`frizzctl activity` lists the answer it owes", target.tool("frizzctl activity").output.includes(id))

    const first = await target.start(REMINDER, { after: unanswered.index })
    t.note(`the first reminder came ${secs(first.at - unanswered.at)} after that rest`)
    t.check("the rest without an answer is sent back with the question in it", first.text.includes(id) && first.text.includes("normalizeId"))
    const steered = await target.restAfter(first)
    const steer = target.tool("frizzctl steer")
    t.check("a steer's receipt says it answered nothing", steer.exit === 0 && steer.output.includes("THIS DID NOT ANSWER") && steer.output.includes(id))
    const second = await target.start(REMINDER, { after: steered.index })
    await target.restAfter(second)
    const reply = target.tool("frizzctl reply")
    t.check("`frizzctl reply` settles it", reply.exit === 0 && reply.output.includes("is settled"), reply.output.split("\n")[0])
    t.check("…and then `frizzctl done` is taken", target.tool("frizzctl done").exit === 0)

    const answer = await asker.start('ask-kind="answer"')
    t.check("the answer wakes the asker, with its question restated", answer.text.includes("stays `@acme/app`") && answer.text.includes("> Does your fix keep the scope"))
    await asker.restAfter(answer)
    t.check("…and nothing is waited on any more", !asker.tool("frizzctl activity").output.includes(id))
    await settle()
    t.check("exactly two reminders", target.count(REMINDER) === 2, `${target.count(REMINDER)}`)
  },

  async B(t) {
    const target = await t.worker(1, "target", [
      { name: "finishes its own work", on: FIRST, text: DONE_REST },
      { name: "ignores it", times: 0, text: DONE_REST },
    ])
    await target.restAfter(await target.start(FIRST))
    const asker = await t.worker(0, "asker", [
      asks(t, target, "Which commit has the migration?"),
      { name: "is told nothing is coming", on: 'ask-kind="unanswered"', text: DONE_REST },
    ])
    const told = await asker.start('ask-kind="unanswered"', { timeoutMs: 4 * WAKE_MS })
    t.check("three reminders, then the asker is told no answer is coming", target.count(REMINDER) === 3 && told.text.includes("3 reminders"), `${target.count(REMINDER)} reminders`)
    await settle()
    t.check("no fourth reminder, and the asker is told once", target.count(REMINDER) === 3 && asker.count('ask-kind="unanswered"') === 1)
    t.check("neither thread holds it any more", !(await target.activity()).asks?.length && !(await asker.activity()).activity.some((o) => o.id === idOf(t)))
  },

  async C(t) {
    const target = await t.worker(1, "target", [
      { name: "finishes its own work", on: FIRST, text: DONE_REST },
      { name: "cannot know yet", on: QUESTION, textFile: t.file("timer.md"), tools: [
        replyWith(t, "The nightly run decides it.", "--later"),
        `id=$(frizzctl timer set --in-seconds 40 --description 'The nightly run' --prompt 'The nightly run passed.' | grep -o 'tmr_[0-9a-f]*' | head -1); printf '\`\`\`awaiting\ntimers: [%s]\nstatus: watching\nfor: 2h\n\`\`\`\n' "$id" > ${t.file("timer.md")}`,
      ] },
      { name: "answers once it knows", on: "The nightly run passed", tools: [replyWith(t, "Ship the new index.")], text: DONE_REST },
    ])
    await target.restAfter(await target.start(FIRST))
    const asker = await t.worker(0, "asker", [
      asks(t, target, "Old index or new?"),
      { name: "hears it is coming later", on: 'ask-kind="later"', textFile: t.file("park.md") },
      { name: "reads the answer", on: 'ask-kind="answer"', text: DONE_REST },
    ])
    const later = await asker.start('ask-kind="later"')
    t.check("the asker hears what the answer waits on", later.text.includes("nightly run decides"))
    await asker.restAfter(later)
    await settle()
    t.check("a deferred question holds no rest", target.count(REMINDER) === 0)
    t.check("…and stays owed", (await target.activity()).asks?.[0]?.deferred === true)
    t.check("the asker's park on it still stands", asker.strays().length === 0, asker.strays().map((s) => s.message).join(" | "))
    const answer = await asker.start('ask-kind="answer"')
    t.check("the answer settles it", answer.text.includes("Ship the new index."))
  },

  async D(t) {
    const target = await t.worker(1, "target", [
      { name: "finishes its own work", on: FIRST, text: DONE_REST },
      { name: "busy", on: QUESTION, tools: [{ command: `while [ ! -e ${t.file("go")} ]; do sleep 0.1; done`, timeout: 300_000 }], text: DONE_REST },
      { name: "anything", times: 0, text: DONE_REST },
    ])
    await target.restAfter(await target.start(FIRST))
    const asker = await t.worker(0, "asker", [
      asks(t, target, "Is the flag still read?"),
      { name: "is told nothing is coming", on: 'ask-kind="unanswered"', text: DONE_REST },
    ])
    await target.start(QUESTION)
    await asker.restAfter(await asker.start(FIRST))
    const at = Date.now()
    await apis[1].mutate("archiveThread", { slug: target.slug })
    const told = await asker.start('ask-kind="unanswered"', { timeoutMs: END_GRACE_MS + WAKE_MS })
    t.check("marking the thread asked done tells the asker", told.text.includes("marked done without answering"), `after ${secs(told.at - at)}`)
    writeFileSync(t.file("go"), "")
  },

  async E(t) {
    const target = await t.worker(1, "target", [
      { name: "finishes its own work", on: FIRST, text: DONE_REST },
      { name: "busy while it is withdrawn", on: QUESTION, tools: [{ command: `while [ ! -e ${t.file("go")} ]; do sleep 0.1; done`, timeout: 300_000 }, replyWith(t, "Too late.")], text: DONE_REST },
    ])
    await target.restAfter(await target.start(FIRST))
    const asker = await t.worker(0, "asker", [
      asks(t, target, "Is the old key still used?"),
      { name: "withdraws it", on: "Never mind", tools: [`frizzctl unask "$(cat ${t.file("id")})"`], text: DONE_REST },
    ])
    const asked = await target.start(QUESTION)
    await asker.restAfter(await asker.start(FIRST))
    await apis[0].mutate("followUp", { slug: asker.slug, sessionId: asker.sessionId, message: "Never mind that question." })
    await asker.restAfter(await asker.start("Never mind"))
    t.check("`frizzctl unask` withdraws it", asker.tool("frizzctl unask").output.includes("Withdrawn"), asker.tool("frizzctl unask").output.split("\n")[0])
    writeFileSync(t.file("go"), "")
    await target.restAfter(asked)
    t.check("a late reply is refused, saying why", target.tool("frizzctl reply").exit !== 0 && target.tool("frizzctl reply").output.includes("withdrew"), target.tool("frizzctl reply").output.replace(/\s+/g, " ").slice(0, 140))
    await settle()
    t.check("no reminder comes", target.count(REMINDER) === 0)
  },

  async F(t) {
    const target = await t.worker(1, "target", [
      { name: "finishes its own work", on: FIRST, text: DONE_REST },
      { name: "rests on a sub-agent", on: QUESTION, agents: [{ description: "Reading the resolver", ms: 30_000, steps: 2, result: "It keeps the scope." }], textFile: t.file("work.md"), tools: [`printf '%s' 'Waiting on the reader.' > ${t.file("work.md")}; id=$(frizzctl activity | grep -oE 'agents: \\[[^]]*\\]' | head -1); printf '\`\`\`awaiting\n%s\nstatus: working\nfor: 1h\n\`\`\`\n' "$id" > ${t.file("work.md")}`] },
      { name: "answers when sent back", on: REMINDER, tools: [replyWith(t, "It keeps the scope.")], text: DONE_REST },
      { name: "the sub-agent returned", times: 0, text: DONE_REST },
    ])
    await target.restAfter(await target.start(FIRST))
    const asker = await t.worker(0, "asker", [
      asks(t, target, "Does it keep the scope?"),
      { name: "reads the answer", on: 'ask-kind="answer"', text: DONE_REST },
    ])
    const asked = await target.start(QUESTION)
    const working = await target.restAfter(asked)
    await sleep(2 * TICK_MS)
    t.check("a rest on running work is let through", target.count(REMINDER) === 0, readFileSync(t.file("work.md"), "utf8").split("\n")[1])
    const back = await until("the sub-agent's return", () => target.rests().find((r) => r.index > working.index), WAKE_MS)
    const reminder = await target.start(REMINDER, { after: back.index })
    t.check("the rest after it is sent back", reminder !== undefined, `${secs(reminder.at - back.at)} after it`)
    await asker.start('ask-kind="answer"')
  },
}

const only = flags.only?.split(",")
const keys = Object.keys(CASES).filter((k) => !only || only.includes(k))
const results = await Promise.all(keys.map(async (key) => {
  const t = caseContext(key)
  try {
    await CASES[key](t)
    for (const w of t.workers) t.check(`${w.slug}: every message it received was one the script expected`, w.strays().length === 0, w.strays().map((s) => s.message.replace(/\s+/g, " ").slice(0, 100)).join(" | "))
  } catch (error) {
    t.check("ran to its end", false, error instanceof Error ? error.message : String(error))
  }
  return { key, t }
}))
let failures = 0
for (const { key, t } of results) {
  console.log(`\n== ${key} ==`)
  for (const line of t.lines) console.log(line)
  failures += t.failures
  if (t.failures) for (const w of t.workers) console.log(`\n  ${w.slug}:\n${w.digest().join("\n")}`)
}
console.log(`\n${failures ? `${failures} FAILED` : "ALL PASS"}`)
process.exit(failures ? 1 : 0)

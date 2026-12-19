// The wall hold (scheduler.ts THE WALL HOLD), driven through the real path: two scripted threads in two
// projects on one server, their timers armed by the worker's own `frizzctl`, the account walled for a few
// minutes, and every input the workers take counted off their own log.
//
// The worker is scripts/scripted-claude.mjs under the real broker daemon. Its turn file names the account's
// wall (`wall`: every turn started inside it ends on the synthetic 429 record and spends no entry), and
// thread A's first turn arms three timers and then hits the limit itself. Thread B, in another project,
// arms two timers and rests normally: the account's wall is the only thing between it and a refusal. The
// stack serves FRIZZ_QUOTA_FIXTURE=claude-5h-full, the reading a spent 5-hour window gives.
//
// B also sends A a message with `frizzctl steer` while A is stopped, which A's project queues behind the limit.
//
// What it reports, per thread: the processes the worker started (`launch` lines), the turns the wall
// refused, and the messages that reached the transcript. With the hold, A takes ONE more message after its
// stop, the recovery, carrying all three timers, and B takes its two timers only after the stated reset;
// neither is refused again and neither starts a second process. `--expect-hold` fails the run otherwise.
//
//   FRIZZ_QUOTA_FIXTURE=claude-5h-full nub scripts/adhoc-stack.mjs --port=NNNN --wakers --prime \
//     --project=/abs/repo-a --also-project=/abs/repo-b --claude-bin=$PWD/scripts/scripted-claude.mjs \
//     > /abs/stack.log 2>&1
//   nub scripts/verify-limit-wall-hold.mjs --home=/abs/temp-home --port=NNNN --a=/abs/repo-a --b=/abs/repo-b [--expect-hold]
//
// The workers are DETACHED broker daemons: kill each by pid when the stack goes.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createRpcClient } from "./lib/rpc-client.mjs"

const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => { const [k, ...v] = a.slice(2).split("="); return [k, v.join("=") || true] }))
const { home, port, a: dirA, b: dirB } = flags
if (!home || !port || !dirA || !dirB) {
  console.error("usage: nub scripts/verify-limit-wall-hold.mjs --home=/abs/temp-home --port=NNNN --a=/abs/repo-a --b=/abs/repo-b [--expect-hold]")
  process.exit(1)
}
const registry = JSON.parse(readFileSync(join(home, ".frizz", "registry.json"), "utf8"))
const projectOf = (dir) => registry.projects.find((p) => p.path === dir) ?? (() => { throw new Error(`${dir} is not registered in ${home}`) })()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const scratch = join(home, "limit-wall")
mkdirSync(scratch, { recursive: true })

// The reset: a whole minute at least two and a half minutes out, stated the way Claude Code states a
// 5-hour reset (usage-limit.ts parseLimitResetClock), in UTC so the clock reads the same anywhere.
const resetMs = Math.ceil((Date.now() + 150_000) / 60_000) * 60_000
const reset = new Date(resetMs)
const h12 = reset.getUTCHours() % 12 || 12
const clock = `${h12}:${String(reset.getUTCMinutes()).padStart(2, "0")}${reset.getUTCHours() < 12 ? "am" : "pm"}`
const limitText = `You've hit your 5-hour limit · resets ${clock} (UTC)`
const wall = { from: Date.now() + 12_000, until: resetMs, text: limitText }
const DONE = "Carried on.\n\n```done\n- ok\n```"
const timer = (s, label) => `frizzctl timer set --in-seconds ${s} --description '${label}' --prompt '${label}.'`

async function dispatch(dir, name, turns) {
  const api = createRpcClient(`http://127.0.0.1:${port}/`, projectOf(dir).id)
  if (!(await api.waitForHealth())) throw new Error("the stack never answered /health")
  const file = join(scratch, `${name}.turns.json`)
  writeFileSync(file, JSON.stringify({ think: 150, wall, turns, otherwise: { name: "after", text: DONE } }, null, 1))
  const slug = `limit-wall-${name.toLowerCase()}`
  const { sessionId } = await api.mutate("dispatch", { prompt: `[script file=${file}] ${name}`, backend: "claude", slug, title: `Limit wall ${name}` })
  const transcript = join(home, ".claude", "projects", dir.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`)
  return { name, slug, file, transcript, api }
}

const A = await dispatch(dirA, "A", [{ name: "work", tools: [timer(20, "Event one for A"), timer(60, "Event two for A"), timer(100, "Event three for A")], limit: limitText }])
// B also messages A across projects once A has stopped: `frizzctl steer`, which reaches A's project's router.
const steerA = `sleep 15 && printf 'A note from B for A.' | frizzctl steer limit-wall-a --project ${projectOf(dirA).id} --message-file -`
const B = await dispatch(dirB, "B", [{ name: "rest", tools: [timer(30, "Event one for B"), timer(80, "Event two for B"), steerA], text: DONE }])
console.log(`wall until ${reset.toISOString()} (“${limitText}”); A=${A.slug} B=${B.slug}`)

const logOf = (w) => existsSync(`${w.file}.process.log`) ? readFileSync(`${w.file}.process.log`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []
const startsOf = (w) => !existsSync(w.transcript) ? [] : readFileSync(w.transcript, "utf8").split("\n").flatMap((l) => {
  try { const r = JSON.parse(l); return r.type === "user" && typeof r.message?.content === "string" ? [{ at: r.timestamp, text: r.message.content }] : [] } catch { return [] }
})
// Every timer has fired and been delivered: the last event is in each transcript, a turn past the reset.
const deadline = resetMs + 4 * 60_000
for (;;) {
  const done = [A, B].every((w) => startsOf(w).some((s) => s.text.includes(`Event ${w === A ? "three" : "two"} for ${w.name}`)))
  if (done || Date.now() > deadline) break
  await sleep(2_000)
}
await sleep(15_000)

let failures = 0
const check = (label, ok) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) failures++ }
for (const w of [A, B]) {
  const log = logOf(w)
  const launches = log.filter((l) => l.launch).length
  const refused = log.filter((l) => l.wall).length
  const starts = startsOf(w)
  const events = ["one", "two", "three"].filter((n) => starts.some((s) => s.text.includes(`Event ${n} for ${w.name}`)))
  console.log(`${w.name}: ${launches} process launch(es), ${refused} turn(s) refused by the wall, ${starts.length} message(s) in the transcript, events delivered: ${events.join(", ") || "none"}`)
  for (const s of starts.slice(1)) console.log(`   ${s.at}  ${s.text.replace(/\s+/g, " ").slice(0, 110)}`)
  if (flags["expect-hold"]) {
    check(`${w.name}: no turn refused by the wall`, refused === 0)
    check(`${w.name}: one process`, launches === 1)
    check(`${w.name}: nothing reached it before the reset`, starts.slice(1).every((s) => Date.parse(s.at) >= resetMs))
    check(`${w.name}: every event delivered`, events.length === (w === A ? 3 : 2))
  }
}
if (flags["expect-hold"]) {
  const afterStop = startsOf(A).slice(1)
  check("A: its recovery is its first message after the stop, and carries all three events and B's message", afterStop.length >= 1 && /interrupted you has reset/.test(afterStop[0].text) && ["one", "two", "three"].every((n) => afterStop[0].text.includes(`Event ${n} for A`)) && afterStop[0].text.includes("A note from B for A."))
  const receipt = readFileSync(B.transcript, "utf8").includes("Queued for «Limit wall A»")
  check("B: its steer's receipt says the message was queued behind A's limit", receipt)
}
process.exit(failures ? 1 : 0)

// `frizzctl done --archive` end to end: a scripted worker behind the REAL broker runs the command, and the
// thread must leave the queue and land in Done exactly as one the human marks done with the button.
//
//   nub scripts/adhoc-stack.mjs --port=NNNN --keep --project=/abs/throwaway-repo \
//     --claude-bin=/abs/path/to/scripts/scripted-claude.mjs > /abs/stack.log 2>&1
//   nub scripts/verify-self-archive.mjs --home=/abs/temp-home --port=NNNN [--cwd=/abs/throwaway-repo]
//
// Three threads, side by side:
//   self     runs `frizzctl done --archive`, then signs off. Archived at the rest, by nothing but the command.
//   button   runs plain `frizzctl done`. Stays in the queue until this script presses Mark as done
//            (the `completeThread` RPC the button calls), and then must read the same as `self`.
//   refused  arms a timer, then runs `frizzctl done --archive`. Refused (exit 2), nothing recorded, never archived.
// Dispatched workers are DETACHED broker daemons: kill any left over by pid when done.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createRpcClient } from "./lib/rpc-client.mjs"

const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => a.replace(/^--/, "").split("=")))
const { home, port } = flags
if (!home || !port) {
  console.error("usage: nub scripts/verify-self-archive.mjs --home=/abs/temp-home --port=NNNN [--cwd=/abs/project]")
  process.exit(1)
}
const registry = JSON.parse(readFileSync(join(home, ".frizz", "registry.json"), "utf8"))
const cwd = flags.cwd ?? registry.projects[0].path
const project = registry.projects.find((p) => p.path === cwd)
if (!project) throw new Error(`${cwd} is not registered in ${home}/.frizz/registry.json`)
const jsonlDir = join(home, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"))
const scratch = join(home, "self-archive")
mkdirSync(scratch, { recursive: true })

const api = createRpcClient(`http://127.0.0.1:${port}/`, project.id)
if (!(await api.waitForHealth())) throw new Error("the stack never answered /health")

// A fresh suffix per run, so the verifier can run again on the same stack.
const RUN = Date.now().toString(36).slice(-5)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const threadOf = async (slug) => (await api.query("board")).threads.find((t) => t.id === slug)
async function until(what, probe, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const got = await probe()
    if (got) return got
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(100)
  }
}
let failures = 0
const check = (label, ok, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`)
  if (!ok) failures++
}

async function worker(name, tools) {
  const slug = `sa-${name}-${RUN}`
  const file = join(scratch, `${slug}.turns.json`)
  writeFileSync(file, JSON.stringify({
    think: 150,
    turns: [{ name: "finish", tools, text: `**Fixed** — the ${name} thread finished its work.` }],
    otherwise: { name: "unscripted", text: "Nothing was scripted for that message." },
  }))
  const { sessionId } = await api.mutate("dispatch", { prompt: `[script file=${file}] ${name}`, backend: "claude", slug, title: `Self-archive: ${name}` })
  const path = join(jsonlDir, `${sessionId}.jsonl`)
  const records = () => (existsSync(path) ? readFileSync(path, "utf8").split("\n").flatMap((l) => { try { return l ? [JSON.parse(l)] : [] } catch { return [] } }) : [])
  const rested = () => records().some((r) => r.type === "assistant" && r.message?.stop_reason === "end_turn")
  const toolResults = () => records().flatMap((r) => (r.type === "user" && Array.isArray(r.message?.content) ? r.message.content.filter((b) => b.type === "tool_result") : []))
  return { name, slug, sessionId, rested, toolResults }
}

const self = await worker("self", ["frizzctl done --archive --body '- **Fixed** the self thread.'"])
const button = await worker("button", ["frizzctl done --body '- **Fixed** the button thread.'"])
const refused = await worker("refused", [
  "frizzctl timer set --prompt 'check back' --description 'Check back' --in-seconds 3600",
  "frizzctl done --archive --body '- **Fixed** the refused thread.'",
])

for (const w of [self, button, refused]) await until(`${w.slug} to rest`, w.rested)

// SELF: archived by the command alone, at the rest.
const selfDone = await until(`${self.slug} in Done`, async () => { const t = await threadOf(self.slug); return t?.archived ? t : undefined }, 20_000).catch(() => undefined)
check("self: the thread lands in Done with no click", !!selfDone)
check("self: the command reported the archive to the worker", self.toolResults().some((b) => JSON.stringify(b.content).includes("When this turn ends, Frizz marks the thread done")))

// BUTTON: a plain done stays in the queue; the button press then archives it.
await sleep(6_000)
const buttonBefore = await threadOf(button.slug)
check("button: a plain done is not archived at its rest", buttonBefore && !buttonBefore.archived, `archived=${buttonBefore?.archived}`)
const pressed = await api.mutate("completeThread", { slug: button.slug, sessionId: button.sessionId })
check("button: Mark as done needs no confirmation at rest", pressed.needsConfirmation === false)
const buttonDone = await until(`${button.slug} in Done`, async () => { const t = await threadOf(button.slug); return t?.archived ? t : undefined }, 20_000).catch(() => undefined)
check("button: the thread lands in Done", !!buttonDone)

// The two Done rows must read the same, apart from what is each thread's own.
const own = new Set(["id", "title", "slug", "sessionId", "spawnedAt", "lastAssistantAt", "lastActivityAt", "archivedAt", "restedAt", "lastLine", "summary", "fence", "transcriptPath", "seenAt", "lastReadAt", "doneAt", "retiredAt", "threadName", "cost", "tokens", "usage", "createdAt", "updatedAt", "lastUserAt", "contextTokens", "rolloutPath", "path",
  // The worker's own words, which name the thread on purpose; the fence's SHAPE is compared below.
  "lastAssistant", "lastAssistantLine", "lastFence"])
if (selfDone && buttonDone) {
  const diff = Object.keys({ ...selfDone, ...buttonDone }).filter((k) => !own.has(k) && JSON.stringify(selfDone[k]) !== JSON.stringify(buttonDone[k]))
  check("self and button read the same on the board", diff.length === 0, diff.map((k) => `${k}: ${JSON.stringify(selfDone[k])} vs ${JSON.stringify(buttonDone[k])}`).join("; ").slice(0, 600))
  check("both rest on the registered done card", [selfDone, buttonDone].every((t) => t.lastFence?.kind === "done" && t.lastFence?.registered === true))
  check("both carry an archive time", !!selfDone.archivedAt && !!buttonDone.archivedAt)
}
for (const w of [self, button]) {
  const page = await api.query("threadTranscript", { slug: w.slug })
  check(`${w.name}: the transcript draws "Marked as done"`, page.messages.some((m) => m.kind === "event" && m.humanInteraction === "done" && m.text === "Marked as done"))
}

// REFUSED: the gate holds, nothing is recorded, nothing archives.
check("refused: the command was refused", refused.toolResults().some((b) => b.is_error && JSON.stringify(b.content).includes("NOT marked done")))
await sleep(6_000)
const refusedAfter = await threadOf(refused.slug)
check("refused: the thread is not archived", refusedAfter && !refusedAfter.archived, `archived=${refusedAfter?.archived}`)

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)

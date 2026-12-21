// Seed a disposable adhoc stack with SIMULATED workers for the phone board's four tabs: a Queue that mixes
// asks (a ```question fence at rest), finished reports (a ```done fence at rest) and plain rests,
// interleaved in time, plus running, snoozed and done threads, and pinned threads for the Queue's Pinned
// shelf. Written 2026-12-02 for phoneBoardTabs.e2e.test.ts (colinhacks/frizz#175), which tells an ask from a
// plain rest by its slug: asks are `ask-<n>`, finished reports `finished-<n>`, plain rests `resting-<n>`,
// and the rest `running-<n>`, `snoozed-<n>` and `done-<n>`.
//
// The seed-console-bands.mjs recipe, per thread: a broker-runtime session row, a broker liveness record
// naming one live stand-in daemon, and a JSONL the REAL tailer folds. A pin is the row's own `pinned_at`.
//
// Boot a stack with a tenant, then pass each project as <id>=<dir>=<mix> from its json line, the mix being
// <asks>,<finished>,<resting>,<running>,<snoozed>,<done>:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<repo a> --also-project=<repo b> > stack.log 2>&1
//   nub scripts/seed-phone-board.mjs --home=<home> --project=<launcher.id>=<launcher.dir>=4,3,5,4,3,12 \
//     --project=<tenants[0].id>=<tenants[0].dir>=2,1,0,1,0,3 --pin=ask-1,resting-2,running-1
// `--pin` pins those slugs in the FIRST project, top first (a `done-<n>` too). It prints the pid of the one stand-in daemon
// every row points at; kill it with the stack.
import { spawn, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { resolveSandboxDb, sessionProjectColumns } from "./lib/sandbox-db.mjs"

const args = process.argv.slice(2)
const opt = (k) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const home = opt("home")
const pins = (opt("pin") ?? "").split(",").filter(Boolean)
const projects = args.filter((a) => a.startsWith("--project=")).map((a) => {
  const [id, dir, mix = ""] = a.slice("--project=".length).split("=")
  const [asks, finished, resting, running, snoozed, done] = mix.split(",").map(Number)
  return { id, dir, asks, finished, resting, running, snoozed, done }
})
if (!home || projects.length === 0 || projects.some((p) => !p.id || !p.dir || [p.asks, p.finished, p.resting, p.running, p.snoozed, p.done].some((n) => !Number.isInteger(n)))) {
  console.error("usage: nub scripts/seed-phone-board.mjs --home=<home> --project=<id>=<dir>=<asks>,<finished>,<resting>,<running>,<snoozed>,<done> [--project=…] [--pin=<slug>,…]")
  process.exit(1)
}

const sandbox = resolveSandboxDb(home)
// ONE stand-in daemon for every seeded thread: its only job is to own a pid that answers `kill -0`.
const daemon = spawn("sleep", ["14400"], { detached: true, stdio: "ignore" })
daemon.unref()

const NOW = Date.now()
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString()
const LATER = new Date(NOW + 6 * 3_600_000).toISOString()
let n = 0
const uuid = () => `00000000-0000-4000-9000-${String(++n).padStart(12, "0")}`
const sql = (v) => (v === null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`)

const ASK_TITLES = ["Pick a name for the export flag", "Approve the schema migration", "Choose the retry backoff", "Decide on the cache eviction policy", "Confirm the API deprecation date", "Pick the default theme for new boards", "Choose between SQLite and a JSON file", "Approve the release notes wording", "Decide whether to drop Node 20", "Pick the icon for the Snoozed band", "Confirm the rate limit for the relay", "Choose the copy for the empty state", "Approve rotating the mail key", "Pick the merge strategy for the fork", "Decide on the toast duration"]
const DONE_TITLES = ["Fix the cache collision", "Kill the tailer flake", "Align the composer icons", "Refactor the pricing parser", "Trim the Done band's render", "Rename the launch variable", "Document the release steps", "Pin the codex runtime", "Drop the legacy fence keys", "Shorten the toast copy", "Cap the running rows", "Sort Running by entry time", "Move the house link", "Repair the registry on boot"]
const REST_TITLES = ["Investigate the slow restart", "Read through the auth middleware", "Look into the flaky upload", "Survey the open lint warnings", "Explain the board fold timing", "Audit the worker prompt length", "Check the iOS keyboard bug", "Trace the duplicate digest send", "Compare the two scroll anchors", "Measure the cold boot", "Review the contributor's diff", "Map the settings keys", "Profile the transcript parser", "Summarize the quota spikes", "List the stale worktrees", "Read the Linux install report", "Look at the relay logs", "Explain the 504 on optimize deps", "Check the font fallback", "Look into the wake drift", "Survey the e2e timeouts", "Diff the two lockfiles"]
const RUN_TITLES = ["Run the driver matrix", "Bisect the slow restart", "Rebuild the release notes", "Audit the auth middleware", "Profile the board fold"]
const SNOOZE_TITLES = ["Watch the deploy error rate", "Re-run the quota estimator", "Check the nightly bench", "Follow up on the flaky upload"]

const askText = (i) => `I narrowed it to two options; one call is yours.\n\n\`\`\`question\nid: q${i}\nkind: choice\nquestion: Which way should this go?\noptions:\n  - label: The first option\n    description: Matches what ships today\n    recommended: true\n  - label: The second option\n    description: Smaller, but changes the default\n\`\`\``
const doneText = "**Fixed** — landed on main.\n\n```done\n- Fixed it on `main`; tests green.\n```"
const restText = "I looked into it. The cause is in the fold, not the parser; the details are in the scratch notes."

function seed(project, { slug, title, closing, minutesAgo, snoozedUntil = null, archived = false, running = false, pinnedAt = null }) {
  const { cols, vals } = sessionProjectColumns({ ...sandbox, projectId: project.id })
  const stateDir = join(home, ".frizz", "projects", project.id)
  const jsonlDir = join(home, ".claude", "projects", project.dir.replace(/[/.]/g, "-"))
  mkdirSync(jsonlDir, { recursive: true })
  mkdirSync(join(stateDir, "claude-broker"), { recursive: true })
  const sessionId = `${createHash("sha256").update(`${project.id}/${slug}`).digest("hex").slice(0, 8)}-0000-4000-9000-000000000000`
  const records = [
    { parentUuid: null, isSidechain: false, type: "user", uuid: uuid(), timestamp: at(minutesAgo + 3), session_id: sessionId, cwd: project.dir, message: { role: "user", content: `TASK:\n${title}.` } },
    {
      parentUuid: null, isSidechain: false, type: "assistant", uuid: uuid(), timestamp: at(minutesAgo), session_id: sessionId, cwd: project.dir,
      // A running thread is mid tool call, with no result yet, under the live stand-in daemon.
      message: running
        ? { model: "claude-opus-5", id: `msg_${slug}`, type: "message", role: "assistant", content: [{ type: "tool_use", id: `toolu_${slug}`, name: "Bash", input: { command: "nub run test", description: "Running the tests" } }], stop_reason: "tool_use", usage: { input_tokens: 2, output_tokens: 40 } }
        : { model: "claude-opus-5", id: `msg_${slug}`, type: "message", role: "assistant", content: [{ type: "text", text: closing }], stop_reason: "end_turn", usage: { input_tokens: 2, output_tokens: 40 } },
    },
  ]
  writeFileSync(join(jsonlDir, `${sessionId}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const record = join(stateDir, "claude-broker", `${createHash("sha256").update(sessionId).digest("hex").slice(0, 16)}.json`)
  writeFileSync(record, JSON.stringify({ sessionId, daemonPid: daemon.pid, socketPath: join(stateDir, "claude-broker", `${slug}.sock`) }))
  // A busy timeout: the stack's server writes the same database, and a bare sqlite3 fails "database is locked".
  execFileSync("sqlite3", [
    "-cmd", ".timeout 10000",
    sandbox.db,
    `INSERT OR REPLACE INTO session (${cols}slug, session_id, thread_name, spawned_at, title, backend, claude_runtime, model, effort, permission_mode, rested_at, archived, state, snoozed_until, archived_at, pinned_at)
     VALUES (${vals}${sql(slug)}, ${sql(sessionId)}, ${sql(`frizz-${slug}`)}, ${sql(at(minutesAgo + 3))}, ${sql(title)}, 'claude', 'broker', 'opus', 'high', 'default', ${running ? "NULL" : sql(at(minutesAgo))}, ${archived ? 1 : 0}, ${sql(archived ? "archived" : "active")}, ${sql(snoozedUntil)}, ${sql(archived ? at(minutesAgo - 1) : null)}, ${sql(pinnedAt)})`,
  ])
}

projects.forEach((project, p) => {
  // The first --pin is the newest pin, which the Pinned shelf puts on top.
  const pinnedAt = (slug) => (p === 0 && pins.includes(slug) ? at(pins.indexOf(slug)) : null)
  // Interleave the three Queue kinds in time: every rest gets its own minute, round-robin by kind.
  const kinds = []
  const left = { ask: project.asks, finished: project.finished, resting: project.resting }
  while (left.ask + left.finished + left.resting > 0) {
    for (const k of ["resting", "ask", "resting", "finished"]) if (left[k] > 0) { kinds.push(k); left[k]-- }
  }
  const counter = { ask: 0, finished: 0, resting: 0 }
  kinds.forEach((kind, i) => {
    const j = counter[kind]++
    const minutesAgo = 20 + i * 17
    if (kind === "ask") seed(project, { slug: `ask-${j}`, title: ASK_TITLES[j % ASK_TITLES.length], closing: askText(j), minutesAgo, pinnedAt: pinnedAt(`ask-${j}`) })
    if (kind === "finished") seed(project, { slug: `finished-${j}`, title: DONE_TITLES[j % DONE_TITLES.length], closing: doneText, minutesAgo, pinnedAt: pinnedAt(`finished-${j}`) })
    if (kind === "resting") seed(project, { slug: `resting-${j}`, title: REST_TITLES[j % REST_TITLES.length], closing: restText, minutesAgo, pinnedAt: pinnedAt(`resting-${j}`) })
  })
  for (let i = 0; i < project.running; i++) seed(project, { slug: `running-${i}`, title: RUN_TITLES[i % RUN_TITLES.length], closing: "", minutesAgo: 5 + i, running: true, pinnedAt: pinnedAt(`running-${i}`) })
  for (let i = 0; i < project.snoozed; i++) seed(project, { slug: `snoozed-${i}`, title: SNOOZE_TITLES[i % SNOOZE_TITLES.length], closing: "Parked until later.", minutesAgo: 400 + i, snoozedUntil: LATER })
  // A done thread can be pinned too: the pin outranks Done, so it stands on the Pinned shelf.
  for (let i = 0; i < project.done; i++) seed(project, { slug: `done-${i}`, title: DONE_TITLES[(i + 3) % DONE_TITLES.length], closing: doneText, minutesAgo: 600 + i * 11, archived: true, pinnedAt: pinnedAt(`done-${i}`) })
  console.log(`seeded ${project.id}: ${JSON.stringify(project)}`)
})
console.log(JSON.stringify({ daemonPid: daemon.pid }))

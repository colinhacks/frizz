import assert from "node:assert/strict"
import test from "node:test"
import type { ThreadView } from "@frizz/shared"
import { startTranscriptWarm, type TranscriptWarm, type TranscriptWarmDeps, type WarmBoard } from "./transcript-warm.ts"

const thread = (id: string, over: Partial<ThreadView> = {}): ThreadView => {
  const view: Partial<ThreadView> = { kind: "session", id, state: "open", runtime: "running", needsYou: false, ...over }
  return view as ThreadView
}
const queued = (id: string) => thread(id, { needsYou: true, runtime: "turn-idle" })
const done = (id: string) => thread(id, { state: "archived", runtime: "exited" })

/** Runs `passes` whole passes over `boards`, then stops at the wait between passes. */
async function warmed(boards: () => WarmBoard[], over: Partial<TranscriptWarmDeps> = {}, passes = 1): Promise<number[]> {
  const waits: number[] = []
  let run: TranscriptWarm
  let left = passes
  run = startTranscriptWarm({
    open: boards,
    delay: async (ms) => {
      waits.push(ms)
      if (ms === 60_000 && --left === 0) run.stop()
    },
    log: () => {},
    ...over,
  })
  await run.done
  return waits
}

test("the queue is read first across every project, then the running threads, and nothing done", async () => {
  const read: string[] = []
  const logged: string[] = []
  const board = (threads: ThreadView[]): WarmBoard => ({
    board: { snapshot: async () => ({ threads }) },
    warm: async (slug) => (read.push(slug), true),
  })
  await warmed(() => [board([thread("a-running"), done("a-done"), queued("a-queued")]), board([queued("b-queued"), thread("b-running")])], { log: (line) => logged.push(line) }, 2)
  assert.deepEqual(read.slice(0, 4), ["a-queued", "b-queued", "a-running", "b-running"])
  assert.equal(logged.length, 1, "only the first pass is worth a line in the log")
})

test("a pass waits as long as each fold took, up to a bound, and one turn of the event loop after a thread already warm", async () => {
  let clock = 0
  const cost: Record<string, number> = { quick: 40, warm: 0, slow: 90_000 }
  const waits = await warmed(() => [{
    board: { snapshot: async () => ({ threads: Object.keys(cost).map(queued) }) },
    warm: async (slug) => ((clock += cost[slug]!), cost[slug]! > 0),
  }], { monotonicNow: () => clock })
  assert.deepEqual(waits, [40, 0, 5_000, 60_000])
})

test("a closing board and a thread that cannot be read do not stop the others, and each pass reads the projects afresh", async () => {
  const read: string[] = []
  let pass = 0
  await warmed(() => {
    pass++
    return [
      { board: { snapshot: async () => { throw new Error("stopped") } }, warm: async () => true },
      {
        board: { snapshot: async () => ({ threads: [queued("broken"), queued(`later-${pass}`)] }) },
        warm: async (slug) => {
          if (slug === "broken") throw new Error("unreadable")
          read.push(slug)
          return true
        },
      },
    ]
  }, {}, 2)
  assert.deepEqual(read, ["later-1", "later-2"])
})

test("nothing is read until the other projects are open, nor after a stop", async () => {
  const read: string[] = []
  let opened!: () => void
  const run: TranscriptWarm = startTranscriptWarm({
    after: new Promise<void>((resolve) => { opened = resolve }),
    open: () => [{
      board: { snapshot: async () => ({ threads: [queued("one"), queued("two")] }) },
      warm: async (slug) => (read.push(slug), run.stop(), true),
    }],
    log: () => {},
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(read, [])
  opened()
  await run.done
  assert.deepEqual(read, ["one"])
})

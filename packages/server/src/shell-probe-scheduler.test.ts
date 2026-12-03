import { test } from "node:test"
import assert from "node:assert/strict"
import { createShellProbeScheduler, SHELL_PROBE_WINDOW_MS, type ShellProbeClient } from "./shell-probe-scheduler.ts"

// A clock and timers the test moves by hand, so a run's timing is read off the schedule rather than
// waited for. Probes answer on a resolved promise, which `advance` lets settle after every timer.
function fakeTime() {
  let ms = 0
  const timers: Array<{ at: number; fn: () => void }> = []
  const flush = () => new Promise((r) => setImmediate(r))
  return {
    now: () => ms,
    setTimer: (fn: () => void, wait: number) => {
      timers.push({ at: ms + wait, fn })
      return {}
    },
    async advance(by: number) {
      const end = ms + by
      for (;;) {
        await flush()
        timers.sort((a, b) => a.at - b.at)
        const next = timers[0]
        if (!next || next.at > end) break
        timers.shift()
        ms = Math.max(ms, next.at)
        next.fn()
      }
      ms = end
      await flush()
    },
  }
}

type Shell = { outputFile: string }

/** A client standing in for one tailer: what it queues is taken by the next run, and what it was told
 *  is recorded per file. */
function client() {
  const wanted = new Set<string>()
  const answered = new Map<string, boolean | undefined>()
  const c: ShellProbeClient<Shell, boolean> & { wanted: Set<string>; answered: typeof answered } = {
    wanted,
    answered,
    take() {
      const batch = [...wanted].map((outputFile) => ({ outputFile }))
      wanted.clear()
      return batch
    },
    settle(batch, verdicts) {
      for (const { outputFile } of batch) answered.set(outputFile, verdicts.get(outputFile))
    },
  }
  return c
}

// THE RATE IS BOUNDED BY THE CLOCK, NOT BY HOW MANY SHELLS THERE ARE (2026-12-02). Forty tailers, each
// with a shell falling due every 30s at its own offset, is the shape that ran `lsof` once per shell on
// the maintainer's Mac: 12 runs in 15 seconds. Here every one of them is answered, and the probe runs at
// most once per window.
async function staggeredDues(minIntervalMs?: number) {
  const time = fakeTime()
  const runs: Array<{ at: number; files: string[] }> = []
  const scheduler = createShellProbeScheduler<Shell, boolean>({
    probe: async (shells) => {
      runs.push({ at: time.now(), files: shells.map((s) => s.outputFile) })
      return new Map(shells.map((s) => [s.outputFile, true]))
    },
    ...(minIntervalMs !== undefined ? { minIntervalMs } : {}),
    now: time.now,
    setTimer: time.setTimer,
  })
  const tailers = Array.from({ length: 40 }, () => client())
  for (const t of tailers) scheduler.register(t)
  const asked = new Set<string>()
  for (let at = 0; at < 5 * 60_000; at += 250) {
    tailers.forEach((t, i) => {
      // Tailer i's shell falls due every 30s, starting at its own offset.
      if (at >= i * 750 && (at - i * 750) % 30_000 === 0) {
        const file = `/tasks/t${i}-${at}.output`
        t.wanted.add(file)
        asked.add(file)
        scheduler.request()
      }
    })
    await time.advance(250)
  }
  await time.advance(SHELL_PROBE_WINDOW_MS)
  const answered = new Set(tailers.flatMap((t) => [...t.answered.keys()]))
  return { runs, unanswered: [...asked].filter((f) => !answered.has(f)) }
}

// THE RATE IS BOUNDED BY THE CLOCK, NOT BY HOW MANY SHELLS THERE ARE (2026-12-02). Forty tailers, each
// with a shell falling due every 30s at its own offset, is the shape that ran `lsof` once per shell on
// the maintainer's Mac: 12 runs in 15 seconds. Here every one of them is answered, and the probe runs at
// most once per window.
test("shell probe scheduler: shells falling due at staggered moments across many tailers share one run per window", async () => {
  const bound = 5 * 6 + 1 // five minutes at one run per 10s window
  const { runs, unanswered } = await staggeredDues()
  assert.ok(runs.length <= bound, `${runs.length} runs in five minutes; the window allows ${bound}`)
  for (let i = 1; i < runs.length; i++) {
    assert.ok(runs[i]!.at - runs[i - 1]!.at >= SHELL_PROBE_WINDOW_MS, `runs at ${runs[i - 1]!.at} and ${runs[i]!.at} are inside one window`)
  }
  assert.deepEqual(unanswered, [], "every shell that fell due was answered")
  assert.ok(runs.some((r) => new Set(r.files.map((f) => f.split("-")[0])).size > 1), "a run carries more than one tailer's shells")

  // Negative control: the same schedule with no window is one run per due shell, as it was per tailer.
  const unwindowed = await staggeredDues(0)
  assert.equal(unwindowed.runs.length, 400, "forty shells, each due ten times in five minutes, each its own run")
})

test("shell probe scheduler: the first request after a quiet window runs at once; one made mid-run waits for the window", async () => {
  const time = fakeTime()
  const runs: number[] = []
  let land!: () => void
  const scheduler = createShellProbeScheduler<Shell, boolean>({
    probe: (shells) => {
      runs.push(time.now())
      return new Promise((resolve) => { land = () => resolve(new Map(shells.map((s) => [s.outputFile, true]))) })
    },
    now: time.now,
    setTimer: time.setTimer,
  })
  const a = client()
  scheduler.register(a)

  a.wanted.add("/a1")
  scheduler.request()
  await time.advance(0)
  assert.deepEqual(runs, [0], "nothing ran recently, so it runs on a zero timer")

  a.wanted.add("/a2")
  scheduler.request()
  await time.advance(3_000)
  assert.equal(runs.length, 1, "one run at a time")
  land()
  await time.advance(0)
  assert.equal(a.answered.get("/a1"), true)
  assert.equal(runs.length, 1, "landing early does not shorten the window")
  await time.advance(SHELL_PROBE_WINDOW_MS - 3_000)
  assert.deepEqual(runs, [0, SHELL_PROBE_WINDOW_MS], "the shell queued mid-run is asked when the window ends")
  land()
  await time.advance(0)
  assert.equal(a.answered.get("/a2"), true)

  // Quiet for longer than a window: the next request runs at once again.
  await time.advance(5 * SHELL_PROBE_WINDOW_MS)
  a.wanted.add("/a3")
  scheduler.request()
  await time.advance(0)
  assert.equal(runs.at(-1), time.now())
})

test("shell probe scheduler: a file two tailers want is asked once and answered to both; a failed probe answers nobody", async () => {
  const time = fakeTime()
  const asked: string[][] = []
  let fail = false
  const scheduler = createShellProbeScheduler<Shell, boolean>({
    probe: async (shells) => {
      asked.push(shells.map((s) => s.outputFile))
      if (fail) throw new Error("lsof could not run")
      return new Map(shells.map((s) => [s.outputFile, false]))
    },
    now: time.now,
    setTimer: time.setTimer,
  })
  const a = client()
  const b = client()
  const unregisterB = scheduler.register(b)
  scheduler.register(a)
  a.wanted.add("/shared")
  b.wanted.add("/shared")
  b.wanted.add("/b")
  scheduler.request()
  await time.advance(0)
  assert.deepEqual(asked, [["/shared", "/b"]])
  assert.equal(a.answered.get("/shared"), false)
  assert.equal(b.answered.get("/shared"), false)

  fail = true
  a.wanted.add("/a")
  scheduler.request()
  await time.advance(SHELL_PROBE_WINDOW_MS)
  assert.ok(a.answered.has("/a") && a.answered.get("/a") === undefined, "a probe that threw is an unknown, filed as one")

  unregisterB()
  b.wanted.add("/gone")
  a.wanted.add("/a2")
  scheduler.request()
  await time.advance(SHELL_PROBE_WINDOW_MS)
  assert.deepEqual(asked.at(-1), ["/a2"], "an unregistered tailer is no longer asked")
})

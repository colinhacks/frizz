import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { keepThreadPoolAwake } from "./thread-pool.ts"

test("every round gives each pool thread a job, and a pool that stops answering gets no more of them and one warning", (t) => {
  mock.timers.enable({ apis: ["setInterval"] })
  t.after(() => mock.timers.reset())
  const waiting: Array<() => void> = []
  const warnings: string[] = []
  const pool = keepThreadPoolAwake({ platform: "darwin", everyMs: 1_000, warn: (message) => warnings.push(message), job: (done) => waiting.push(done) })
  t.after(() => pool.stop())
  const threads = Number(process.env.UV_THREADPOOL_SIZE) || 4

  mock.timers.tick(1_000)
  const round = waiting.length
  assert.ok(round >= threads, `${round} jobs for ${threads} threads`)
  mock.timers.tick(5_000)
  assert.equal(waiting.length, round, "a round is not queued on top of one still waiting")
  assert.equal(warnings.length, 1)

  for (const done of waiting.splice(0)) done()
  mock.timers.tick(1_000)
  assert.equal(waiting.length, round, "a pool that answers again gets its rounds again")
  mock.timers.tick(1_000)
  assert.equal(warnings.length, 2, "and a second freeze is said again")
})

test("only macOS gets the rounds", (t) => {
  mock.timers.enable({ apis: ["setInterval"] })
  t.after(() => mock.timers.reset())
  let jobs = 0
  keepThreadPoolAwake({ platform: "linux", everyMs: 1_000, warn: () => {}, job: () => { jobs++ } })
  mock.timers.tick(10_000)
  assert.equal(jobs, 0)
})

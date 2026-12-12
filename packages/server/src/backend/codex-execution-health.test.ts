import assert from "node:assert/strict"
import { test } from "node:test"
import { CodexExecutionHealth, MACOS_SERVICE_PROBE, MACOS_SERVICE_PROBE_TIMEOUT_MS } from "./codex-execution-health.ts"

test("macOS probes the backend context with a bounded local command, never DNS", async () => {
  const health = new CodexExecutionHealth("darwin", async () => { throw new Error("healthy backend must not probe parent") })
  await health.check({ request: async (method, params, timeout) => {
    assert.equal(method, "command/exec")
    assert.deepEqual(params, { command: MACOS_SERVICE_PROBE, cwd: "/", timeoutMs: MACOS_SERVICE_PROBE_TIMEOUT_MS, sandboxPolicy: { type: "dangerFullAccess" } })
    assert.equal(timeout, 4_000)
    return { exitCode: 0, stdout: "system/com.apple.configd = {\n state = running\n}", stderr: "" }
  } }, "project test, backend PID 123")
})

test("failure is attributed to backend or parent without treating protocol success as health", async () => {
  for (const hostHealthy of [true, false]) {
    for (const result of [{ exitCode: 141 }, { exitCode: 0, stdout: "" }, null]) {
      const health = new CodexExecutionHealth("darwin", async () => hostHealthy)
      let attempts = 0
      await assert.rejects(health.check({ request: async () => {
        attempts++
        return result
      } }, "project test, backend PID 123"), (error: Error) => {
        assert.match(error.message, /backend PID 123/)
        assert.match(error.message, /existing work and conversation history were not changed/)
        assert.match(error.message, hostHealthy ? /host context is healthy/ : /host context also failed/)
        return true
      })
      assert.equal(attempts, 1)
    }
  }
})

test("a missing probe reply gets one shared second chance, not a diagnosis of a dead login session", async () => {
  let hostChecks = 0
  const health = new CodexExecutionHealth("darwin", async () => { hostChecks++; return true })
  let attempts = 0
  const connection = { request: async () => {
    if (++attempts === 2) return { exitCode: 0, stdout: "system/com.apple.configd = {" }
    throw new Error("untrusted wire detail")
  } }
  await Promise.all([health.check(connection, "test"), health.check(connection, "test")])
  assert.equal(attempts, 2)
  await assert.rejects(health.check(connection, "test"), (error: Error) => {
    assert.match(error.message, /probe/i)
    assert.doesNotMatch(error.message, /untrusted|replac|restart/i)
    return true
  })
  assert.equal(attempts, 4)
  assert.equal(hostChecks, 0, "no launchctl result to compare")
})

test("concurrent admissions share a probe but later admissions recheck", async () => {
  let finish!: (value: unknown) => void
  let probes = 0
  const connection = { request: async () => { probes++; return new Promise((resolve) => { finish = resolve }) } }
  const health = new CodexExecutionHealth("darwin", async () => true)
  const first = health.check(connection, "test")
  const second = health.check(connection, "test")
  assert.equal(first, second)
  finish({ exitCode: 0, stdout: "system/com.apple.configd = {" })
  await first
  const failed = health.check(connection, "test")
  finish({ exitCode: 141 })
  await assert.rejects(failed, /launchctl exited 141/)
  assert.equal(probes, 2)
})

test("Linux and Windows do not run the macOS probe", async () => {
  for (const platform of ["linux", "win32"] as const) {
    await new CodexExecutionHealth(platform).check({ request: async () => { assert.fail("unexpected probe") } }, "test")
  }
})

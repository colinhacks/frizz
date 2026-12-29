import { test } from "node:test"
import assert from "node:assert/strict"
import { assertMutationAllowedDuringControlPlaneTransition, CONTROL_PLANE_RESTARTING_MESSAGE, isKeptDeliveryError, isRefusedInput, isRetryableRpcError, isUnreachableRpcError, LOST_ANSWER_MESSAGE, parseRpcResponse, queryPriority, routeCall, UNSENT_MESSAGE } from "./rpc.ts"
import { store } from "../store.ts"
import { RELAY_BOARD_OFFLINE_TEXT, RELAY_OWNERSHIP_CHANGED_TEXT } from "@frizz/shared"

test("RPC response: a stale server's plain-text missing route asks for a server restart", async () => {
  await assert.rejects(
    parseRpcResponse(new Response("404 Not Found", { status: 404 }), "setThreadPermission"),
    /Frizz server restart required/,
  )
})

test("RPC priority: a card's own reads yield to the board and the project poll", () => {
  for (const name of ["threadTranscript", "threadSettledQuestions", "threadProfileOptions", "mcpStatus", "resolveLocalPaths", "githubRefPreview"]) {
    assert.equal(queryPriority(name), "low", name)
  }
  for (const name of ["boardState", "projectsRailCounts", "projectsList"]) assert.equal(queryPriority(name), "auto", name)
})

test("RPC transition guard holds writes locally while preserving query access", () => {
  const previous = store.controlPlaneState
  try {
    store.controlPlaneState = "restarting"
    assert.throws(
      () => assertMutationAllowedDuringControlPlaneTransition("mutation"),
      new RegExp(CONTROL_PLANE_RESTARTING_MESSAGE),
    )
    assert.doesNotThrow(() => assertMutationAllowedDuringControlPlaneTransition("query"))
  } finally {
    store.controlPlaneState = previous
  }
})

test("RPC response: valid server errors and successful envelopes keep their normal semantics", async () => {
  await assert.rejects(
    parseRpcResponse(new Response(JSON.stringify({ error: "specific failure" }), { status: 500 }), "x"),
    /specific failure/,
  )
  assert.deepEqual(
    await parseRpcResponse(new Response(JSON.stringify({ result: { effect: "next-resume" } }), { status: 200 }), "x"),
    { effect: "next-resume" },
  )
})

// `kept`: the server holds a failed follow-up as a failed bubble (server/src/router.ts
// keepFailedFollowUp). It rides beside `retryable`, and neither implies the other.
test("a kept follow-up failure is readable on the thrown error", async () => {
  const kept = await parseRpcResponse(new Response(JSON.stringify({ error: "cold resume failed", kept: true }), { status: 500 }), "followUp").then(() => null, (e: unknown) => e)
  assert.equal(isKeptDeliveryError(kept), true)
  assert.equal(isRetryableRpcError(kept), false)
  assert.equal((kept as Error).message, "cold resume failed")
  const plain = await parseRpcResponse(new Response(JSON.stringify({ error: "stale tab" }), { status: 500 }), "followUp").then(() => null, (e: unknown) => e)
  assert.equal(isKeptDeliveryError(plain), false)
})

test("input the server refused before running the call is told from a failure of the call", async () => {
  const thrown = (status: number) => parseRpcResponse(new Response(JSON.stringify({ error: "no" }), { status }), "threadTranscript").then(() => null, (e: unknown) => e)
  assert.equal(isRefusedInput(await thrown(400)), true)
  assert.equal(isRefusedInput(await thrown(500)), false)
  assert.equal(isRefusedInput(new TypeError("Failed to fetch")), false)
})

// ── THE CONSOLE'S ROUTING (routeCall) ─────────────────────────────────────────────────────────────
// The Console names no project, so every call must carry one: a thread procedure by its key, a project
// procedure through rpcFor. The negative cases are the point — on the Console a forgotten project used
// to mean the LAUNCHING project's `/_frizz`, which reads and writes a stranger's state and looks fine.

test("a thread key routes to its project with the real slug, from any page", () => {
  for (const page of ["/console", "/console/thread/nub~fix", "/project/frizz", "/"]) {
    assert.deepEqual(routeCall("threadTranscript", { slug: "nub~fix-auth", limit: 5 }, undefined, page), {
      base: "/_frizz/nub",
      input: { slug: "fix-auth", limit: 5 },
      project: "nub",
    }, page)
  }
})

test("a project procedure goes to the project rpcFor names", () => {
  assert.deepEqual(routeCall("dispatch", { prompt: "x" }, "reylo", "/console"), { base: "/_frizz/reylo", input: { prompt: "x" }, project: "reylo" })
  // A bare slug riding WITH a named project is that project's slug.
  assert.deepEqual(routeCall("dispatch", { prompt: "x", slug: "fix" }, "reylo", "/console"), { base: "/_frizz/reylo", input: { prompt: "x", slug: "fix" }, project: "reylo" })
  assert.throws(() => routeCall("followUp", { slug: "nub~fix" }, "reylo", "/console"), /not a thread of reylo/)
})

test("on the Console, a call that names no project is refused rather than sent to the launching project", () => {
  assert.throws(() => routeCall("threadTranscript", { slug: "fix-auth" }, undefined, "/console"), /names no project/)
  assert.throws(() => routeCall("dispatch", { prompt: "x" }, undefined, "/console"), /needs a project on the Console/)
  assert.throws(() => routeCall("localFile", { path: "/a" }, undefined, "/console/thread/nub~x"), /needs a project/)
})

test("machine-wide calls and project pages are unchanged", () => {
  assert.deepEqual(routeCall("projectsList", undefined, undefined, "/console"), { base: "/_frizz", input: undefined })
  // threadLocate searches every project for a REAL slug — machine-wide by design.
  assert.deepEqual(routeCall("threadLocate", { slug: "fix" }, undefined, "/console"), { base: "/_frizz", input: { slug: "fix" } })
  assert.deepEqual(routeCall("threadTranscript", { slug: "fix" }, undefined, "/project/nub/thread/fix"), { base: "/_frizz/nub", input: { slug: "fix" } })
  assert.deepEqual(routeCall("dispatch", { prompt: "x" }, undefined, "/"), { base: "/_frizz", input: { prompt: "x" } })
})

// ── THE CONSOLE'S RE-KEYING IS DECIDED WHEN THE CALL IS SENT ──────────────────────────────────────
// A dispatch can take seconds to answer (the server waits out session start), and the operator can
// leave the Console meanwhile. The answer's slug still names a thread in the project the call went to,
// so it must come back keyed: a bare `fix-auth` handed to the toast's "Open thread" on another project's
// page opens THAT project's same-named thread.
test("a Console call answered after the page left the Console still comes back keyed", async () => {
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
  const previousFetch = globalThis.fetch
  const page = { pathname: "/console", origin: "http://frizz.test" }
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: page })
  const sent: string[] = []
  globalThis.fetch = (async (url: string | URL | Request) => {
    sent.push(String(url))
    // The operator moves to another project's board while the server is still answering.
    page.pathname = "/project/docs-site"
    return new Response(JSON.stringify({ result: { slug: "fix-auth", sessionId: "s" } }), { status: 200 })
  }) as typeof fetch
  try {
    const { rpcFor } = await import("./rpc.ts")
    const res = await rpcFor("billing").dispatch({ prompt: "x" } as never)
    assert.deepEqual(sent, ["/_frizz/billing/rpc/dispatch"])
    assert.equal(res.slug, "billing~fix-auth")
    // The negative control: the same call made from a project's page is that page's, and stays bare.
    page.pathname = "/project/billing"
    const own = await rpcFor("billing").dispatch({ prompt: "x" } as never)
    assert.equal(own.slug, "fix-auth")
  } finally {
    globalThis.fetch = previousFetch
    if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation)
    else Reflect.deleteProperty(globalThis, "location")
  }
})

test("an answer the relay gave for a board it could not reach is marked unreachable, and the board's own failures are not", async () => {
  // A board's connection drops and comes back within seconds, so these are worth asking again; one left a
  // query failed for good under the app's no-retry defaults, and the phone's Console on "Loading…".
  const failure = (res: Response) => parseRpcResponse(res, "projectsList").then(() => null, (e: unknown) => e)
  for (const status of [502, 503, 504]) {
    assert.equal(isUnreachableRpcError(await failure(new Response("The board did not answer: the board disconnected", { status }))), true, `${status}`)
  }
  assert.equal(isUnreachableRpcError(await failure(new Response("Internal Server Error", { status: 500 }))), false)
  assert.equal(isUnreachableRpcError(await failure(new Response("refused", { status: 403 }))), false)
  assert.equal(isUnreachableRpcError(await failure(new Response(JSON.stringify({ error: "no such thread" }), { status: 502 }))), false, "the board answered")
})

test("a fork started on the Console comes back keyed to its project, so the page can open it", async () => {
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
  const previousFetch = globalThis.fetch
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { pathname: "/console", origin: "http://frizz.test" } })
  const sent: string[] = []
  globalThis.fetch = (async (url: string | URL | Request) => {
    sent.push(String(url))
    return new Response(JSON.stringify({ result: { slug: "retry-policy-fork", sessionId: "s" } }), { status: 200 })
  }) as typeof fetch
  try {
    const { rpc } = await import("./rpc.ts")
    const res = await rpc.forkThread({ slug: "billing~retry-policy", at: "claude:s:10#rest", prompt: "x" } as never)
    assert.deepEqual(sent, ["/_frizz/billing/rpc/forkThread"])
    assert.equal(res.slug, "billing~retry-policy-fork")
  } finally {
    globalThis.fetch = previousFetch
    if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation)
    else Reflect.deleteProperty(globalThis, "location")
  }
})

test("an aside is read from its thread's project on the Console", () => {
  assert.deepEqual(routeCall("asideRun", { slug: "billing~retry-policy", id: "a1" }, undefined, "/console"), { base: "/_frizz/billing", input: { slug: "retry-policy", id: "a1" }, project: "billing" })
})

// A write the board never answered may have landed: an update restart drops it mid-flight and the relay answers
// 504 for it, and a push reported as failed had gone through (2026-12-07). The relay's line names the cause.
test("a write the board never answered says it may have gone through, with what the relay said", async () => {
  const failure = (res: Response, name: string) => parseRpcResponse(res, name).then(() => null, (e: unknown) => e as Error)
  const relay = (status: number) => new Response("The board did not answer: the board disconnected", { status, headers: { "content-type": "text/plain; charset=utf-8" } })
  const write = await failure(relay(504), "dispatch")
  assert.equal(write?.message, `${LOST_ANSWER_MESSAGE} (HTTP 504: The board did not answer: the board disconnected)`)
  assert.equal(isUnreachableRpcError(write), true)
  // A read keeps naming its procedure, and gains the reason.
  assert.equal((await failure(relay(504), "projectsList"))?.message, "RPC projectsList returned a non-JSON response (HTTP 504: The board did not answer: the board disconnected)")
  // A proxy's HTML page is not repeated, and a write the board itself failed is not a lost answer.
  assert.equal((await failure(new Response("<html><body>Bad gateway</body></html>", { status: 502, headers: { "content-type": "text/html" } }), "dispatch"))?.message, `${LOST_ANSWER_MESSAGE} (HTTP 502)`)
  assert.equal((await failure(new Response("Internal Server Error", { status: 500, headers: { "content-type": "text/plain" } }), "dispatch"))?.message, "RPC dispatch returned a non-JSON response (HTTP 500: Internal Server Error)")
})

test("a write whose connection dropped says it may have gone through; a read keeps the browser's error", async () => {
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
  const previousFetch = globalThis.fetch
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { pathname: "/project/app", origin: "http://frizz.test" } })
  globalThis.fetch = (async () => { throw new TypeError("Load failed") }) as typeof fetch
  try {
    const { rpc } = await import("./rpc.ts")
    const write = await rpc.dispatch({ prompt: "x" } as never).then(() => null, (e: unknown) => e as Error)
    assert.equal(write?.message, LOST_ANSWER_MESSAGE)
    assert.equal(isUnreachableRpcError(write), true)
    const read = await rpc.projectsList().then(() => null, (e: unknown) => e as Error)
    assert.ok(read instanceof TypeError, "the read's own error")
    assert.equal(isUnreachableRpcError(read), true)
  } finally {
    globalThis.fetch = previousFetch
    if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation)
    else Reflect.deleteProperty(globalThis, "location")
  }
})

// The relay's offline and ownership answers come before it forwards anything (relay worker.ts), so a write that
// got one did not happen, and is safe to send again (Pullfrog on colinhacks/frizz#254).
test("a write the relay refused before forwarding it says it didn't go through, and may be sent again", async () => {
  const failure = (res: Response, name: string) => parseRpcResponse(res, name).then(() => null, (e: unknown) => e as Error)
  const plain = { "content-type": "text/plain; charset=utf-8" }
  for (const [status, text] of [[502, RELAY_BOARD_OFFLINE_TEXT], [503, RELAY_OWNERSHIP_CHANGED_TEXT]] as const) {
    const write = await failure(new Response(text, { status, headers: plain }), "dispatch")
    assert.equal(write?.message, `${UNSENT_MESSAGE} (HTTP ${status}: ${text})`)
    assert.equal(isRetryableRpcError(write), true)
    assert.equal(isUnreachableRpcError(write), true)
  }
  // "The board did not answer" can follow a request the board took: still uncertain, and not replayable.
  const lost = await failure(new Response("The board did not answer: the board disconnected", { status: 504, headers: plain }), "dispatch")
  assert.equal(isRetryableRpcError(lost), false)
})

test("an answer cut off after its headers is a lost answer for a write, and a caller's abort stays an abort", async () => {
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
  const previousFetch = globalThis.fetch
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { pathname: "/project/app", origin: "http://frizz.test" } })
  const cut = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError("network error")) }), { status: 200 })
  globalThis.fetch = (async () => cut()) as typeof fetch
  try {
    const { rpc } = await import("./rpc.ts")
    const write = await rpc.dispatch({ prompt: "x" } as never).then(() => null, (e: unknown) => e as Error)
    assert.equal(write?.message, LOST_ANSWER_MESSAGE)
    assert.equal(isUnreachableRpcError(write), true)
    const aborted = new AbortController()
    aborted.abort()
    const caller = await (rpc.dispatch as unknown as (input: unknown, opts: { signal: AbortSignal }) => Promise<unknown>)({ prompt: "x" }, { signal: aborted.signal }).then(() => null, (e: unknown) => e as Error)
    assert.equal(isUnreachableRpcError(caller), false, "the caller's own abort")
  } finally {
    globalThis.fetch = previousFetch
    if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation)
    else Reflect.deleteProperty(globalThis, "location")
  }
})

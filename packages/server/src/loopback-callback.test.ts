import { test } from "node:test"
import assert from "node:assert/strict"
import { deliverLoopbackCallback, loopbackRedirect, loopbackTargets } from "./loopback-callback.ts"

const AUTH = `https://auth.example/authorize?redirect_uri=${encodeURIComponent("http://127.0.0.1:1455/auth/callback")}&state=abc`

test("loopbackRedirect reads the port, path and state of a loopback redirect, and nothing else", () => {
  assert.deepEqual(loopbackRedirect(AUTH), { port: 1455, path: "/auth/callback", state: "abc" })
  assert.equal(loopbackRedirect("https://auth.example/authorize?redirect_uri=https%3A%2F%2Fapp.example%2Fcb"), undefined)
  assert.equal(loopbackRedirect("https://auth.example/authorize?redirect_uri=http%3A%2F%2F10.0.0.2%3A1455%2Fcb"), undefined)
  assert.equal(loopbackRedirect(undefined), undefined)
})

test("a paste is delivered only to loopback, on the expected port, path and state", () => {
  const expected = loopbackRedirect(AUTH)
  const targets = loopbackTargets("  http://localhost:1455/auth/callback?code=c&state=abc  ", expected)
  assert.deepEqual(targets.map(String), ["http://127.0.0.1:1455/auth/callback?code=c&state=abc", "http://[::1]:1455/auth/callback?code=c&state=abc"])
  for (const pasted of [
    "not an address",
    "http://localhost:1455/auth/callback?code=c&state=abc http://evil.example/",
    "https://localhost:1455/auth/callback?code=c&state=abc",
    "http://evil.example:1455/auth/callback?code=c&state=abc",
    "http://localhost.evil.example:1455/auth/callback?code=c&state=abc",
    "http://127.0.0.2:1455/auth/callback?code=c&state=abc",
    "http://a:b@localhost:1455/auth/callback?code=c&state=abc",
    "http://localhost:6379/auth/callback?code=c&state=abc",
    "http://localhost:1455/admin?code=c&state=abc",
    "http://localhost:1455/auth/callback?code=c&state=other",
    "http://localhost:1455/auth/callback?state=abc",
  ]) assert.throws(() => loopbackTargets(pasted, expected), Error, pasted)
  assert.throws(() => loopbackTargets("http://localhost:1455/auth/callback?code=c", undefined), /different sign-in/)
})

test("with only a port expected, any path and query on that port is carried over", () => {
  assert.equal(String(loopbackTargets("http://localhost:61234/callback?code=c", { port: 61234 })[0]), "http://127.0.0.1:61234/callback?code=c")
})

test("delivery stops at the first listener that answers, and reports its refusal", async () => {
  const asked: string[] = []
  const answering = (async (url: URL) => { asked.push(String(url)); return new Response("State mismatch\nmore", { status: 400 }) }) as unknown as typeof fetch
  await assert.rejects(deliverLoopbackCallback("http://localhost:9/cb?code=c", { port: 9 }, answering), /answered 400: State mismatch$/)
  assert.deepEqual(asked, ["http://127.0.0.1:9/cb?code=c"], "the other address family is not tried once one answered")

  asked.length = 0
  const ipv6Only = (async (url: URL) => {
    asked.push(String(url))
    if (url.hostname === "127.0.0.1") throw new Error("ECONNREFUSED")
    return new Response(null, { status: 302 })
  }) as unknown as typeof fetch
  await deliverLoopbackCallback("http://localhost:9/cb?code=c", { port: 9 }, ipv6Only)
  assert.deepEqual(asked, ["http://127.0.0.1:9/cb?code=c", "http://[::1]:9/cb?code=c"])

  const nobody = (async () => { throw new Error("ECONNREFUSED") }) as unknown as typeof fetch
  await assert.rejects(deliverLoopbackCallback("http://localhost:9/cb?code=c", { port: 9 }, nobody), /Couldn't deliver it: ECONNREFUSED/)
})

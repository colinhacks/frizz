import { test } from "node:test"
import assert from "node:assert/strict"
import { deliverLoopbackCallback, loopbackRedirect, loopbackTargets } from "./loopback-callback.ts"

const AUTH = `https://auth.example/authorize?redirect_uri=${encodeURIComponent("http://127.0.0.1:1455/auth/callback")}&state=abc`

test("loopbackRedirect reads the port, path, origin and state of a loopback redirect, and nothing else", () => {
  assert.deepEqual(loopbackRedirect(AUTH), { port: 1455, path: "/auth/callback", origin: "http://127.0.0.1:1455", state: "abc" })
  assert.equal(loopbackRedirect("https://auth.example/authorize?redirect_uri=https%3A%2F%2Fapp.example%2Fcb"), undefined)
  assert.equal(loopbackRedirect("https://auth.example/authorize?redirect_uri=http%3A%2F%2F10.0.0.2%3A1455%2Fcb"), undefined)
  assert.equal(loopbackRedirect(`${AUTH}&redirect_uri=${encodeURIComponent("http://127.0.0.1:9393/")}`), undefined, "two redirects: neither is trusted")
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

test("followTo takes one hop back to the same listener on that path, and no other redirect", async () => {
  const redirecting = (location: string) => {
    const asked: string[] = []
    const fetchImpl = (async (url: URL, init?: RequestInit) => {
      asked.push(String(url))
      assert.equal(init?.redirect, "manual", "automatic redirects stay off")
      return asked.length === 1 ? new Response(null, { status: 302, headers: { location } }) : new Response("ok")
    }) as unknown as typeof fetch
    return { asked, fetchImpl }
  }
  const pasted = "http://localhost:1455/auth/callback?code=c&state=abc"
  const expected = loopbackRedirect(AUTH)

  const same = redirecting("http://localhost:1455/success?id_token=x")
  await deliverLoopbackCallback(pasted, expected, same.fetchImpl, { followTo: "/success" })
  assert.deepEqual(same.asked, ["http://127.0.0.1:1455/auth/callback?code=c&state=abc", "http://127.0.0.1:1455/success?id_token=x"], "sent to the listener that answered")

  for (const location of [
    "http://127.0.0.1:1456/success",
    "https://127.0.0.1:1455/success",
    "http://evil.example:1455/success",
    "http://127.0.0.1:1455/elsewhere",
    "http://a:b@127.0.0.1:1455/success",
    "https://chatgpt.com/codex/success",
  ]) {
    const other = redirecting(location)
    await deliverLoopbackCallback(pasted, expected, other.fetchImpl, { followTo: "/success" })
    assert.equal(other.asked.length, 1, `not followed: ${location}`)
  }

  // Without followTo, which is how the MCP sign-in calls it, nothing is followed.
  const mcp = redirecting("http://localhost:1455/success")
  await deliverLoopbackCallback("http://localhost:1455/callback?code=c", { port: 1455 }, mcp.fetchImpl)
  assert.equal(mcp.asked.length, 1)
})

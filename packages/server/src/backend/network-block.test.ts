import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cachedProbe, isNetworkBlockRecord, NETWORK_BLOCK_MAX_BOUNCES, networkBlockAutoResumes, networkBlockIsStale, networkContinueNotBefore, probeAnthropicReachable, claudeRouteDiffers, noProxyCovers } from "./network-block.ts"

const NO_MANAGED = "/nonexistent/managed"

// The record Claude Code 2.1.330 wrote on 2026-12-04, verbatim.
export const BLOCKED_TEXT = "API Error: Request blocked before it reached Anthropic's API (HTTP 403) · the network this request came from isn't allowed: usually an unsupported region, or a VPN, proxy or hosting network · signing in again won't change this · check your VPN or network and retry · supported regions: https://anthropic.com/supported-countries"

test("network block: the real 403 record is one, and other API errors are not", () => {
  assert.equal(isNetworkBlockRecord({ isApiErrorMessage: true, apiErrorStatus: 403 }, BLOCKED_TEXT), true)
  assert.equal(isNetworkBlockRecord({ isApiErrorMessage: true, apiErrorStatus: 400 }, BLOCKED_TEXT), false, "a 400 is not the block")
  assert.equal(isNetworkBlockRecord({ isApiErrorMessage: true, apiErrorStatus: 403 }, "API Error: 403 forbidden"), false, "another 403 is not the block")
  assert.equal(isNetworkBlockRecord({ apiErrorStatus: 403 }, BLOCKED_TEXT), false, "only the synthetic record counts, never quoted text")
})

test("network block: the CLI's own code decides, whatever the wording", () => {
  assert.equal(isNetworkBlockRecord({ isApiErrorMessage: true, apiError: "network_edge_blocked" }, "Reworded by a later CLI"), true)
  assert.equal(isNetworkBlockRecord({ isApiErrorMessage: true, apiError: "network_edge_blocked", apiErrorStatus: 403 }, BLOCKED_TEXT), true)
  assert.equal(isNetworkBlockRecord({ isApiErrorMessage: true, apiError: "api_key_auth_disabled", apiErrorStatus: 403 }, "API Error: 403 API key authentication is disabled"), false, "a disabled key is not the network")
  assert.equal(isNetworkBlockRecord({ apiError: "network_edge_blocked" }, BLOCKED_TEXT), false, "only the synthetic record counts")
})

test("network block: older than a day is stale", () => {
  const at = "2026-12-04T09:53:11.180Z"
  assert.equal(networkBlockIsStale(at, Date.parse(at) + 23 * 3_600_000), false)
  assert.equal(networkBlockIsStale(at, Date.parse(at) + 25 * 3_600_000), true)
})

test("network block: Frizz stops continuing an outage that refuses its continues, and backs off between them", () => {
  const since = "2026-12-04T09:00:00.000Z"
  const at = "2026-12-04T09:10:00.000Z"
  const now = Date.parse(at) + 1_000
  assert.equal(networkBlockAutoResumes({ since, bounces: 0 }, now), true)
  assert.equal(networkBlockAutoResumes({ since, bounces: NETWORK_BLOCK_MAX_BOUNCES - 1 }, now), true)
  assert.equal(networkBlockAutoResumes({ since, bounces: NETWORK_BLOCK_MAX_BOUNCES }, now), false)
  assert.equal(networkBlockAutoResumes({ since, bounces: 0 }, Date.parse(since) + 25 * 3_600_000), false, "the age runs from the outage's first block")
  assert.equal(networkContinueNotBefore({ at, bounces: 0 }), 0, "the first block continues as soon as the API answers")
  assert.equal(networkContinueNotBefore({ at, bounces: 1 }), Date.parse(at) + 60_000)
  assert.equal(networkContinueNotBefore({ at, bounces: 3 }), Date.parse(at) + 4 * 60_000)
})

function response(status: number, headers: Record<string, string> = {}): Response {
  return new Response("{}", { status, headers })
}

test("probe: a reply from the API is reachable, a bare 403 is blocked, anything else is unknown", async () => {
  assert.equal(await probeAnthropicReachable(async () => response(401, { "request-id": "req_1" })), true)
  assert.equal(await probeAnthropicReachable(async () => response(403)), false)
  assert.equal(await probeAnthropicReachable(async () => response(502)), undefined)
  assert.equal(await probeAnthropicReachable(async () => { throw new Error("offline") }), undefined)
})

test("probe cache: reuses an answer inside the interval, but never one measured before the block", async () => {
  let clock = 1_000
  let calls = 0
  let value: boolean | undefined = true
  const probe = cachedProbe(async () => { calls++; return value }, 20_000, () => clock)
  assert.equal(await probe(0), true)
  clock += 5_000
  assert.equal(await probe(0), true)
  assert.equal(calls, 1, "inside the interval")
  value = false
  assert.equal(await probe(clock), false, "a block newer than the cached answer measures again")
  assert.equal(calls, 2)
  clock += 25_000
  value = true
  assert.equal(await probe(0), true, "past the interval")
  assert.equal(calls, 3)
  const measuredAt = clock
  clock += 5_000
  assert.deepEqual(await probe.observe(0), { value: true, startedAt: measuredAt }, "a cached answer keeps the time it was measured")
})

test("probe cache: an older probe that finishes last answers with the newer probe's reading", async () => {
  let clock = 1_000
  const pending: ((value: boolean) => void)[] = []
  const probe = cachedProbe(() => new Promise<boolean>((resolve) => pending.push(resolve)), 20_000, () => clock)
  const older = probe.observe(0)
  clock += 1_000
  const newer = probe.observe(clock - 1)
  pending[1]!(false)
  assert.deepEqual(await newer, { value: false, startedAt: 2_000 })
  pending[0]!(true)
  assert.deepEqual(await older, { value: false, startedAt: 2_000 }, "its own reachable answer predates the newer blocked one")
  assert.deepEqual(probe.latest(), { value: false, startedAt: 2_000 })
})

test("probe cache: of two probes started in the same millisecond, the later request's reading stands", async () => {
  const clock = 1_000
  const pending: ((value: boolean) => void)[] = []
  const probe = cachedProbe(() => new Promise<boolean>((resolve) => pending.push(resolve)), 20_000, () => clock)
  const older = probe.observe(0)
  const newer = probe.observe(clock)
  pending[1]!(false)
  await newer
  pending[0]!(true)
  assert.equal((await older).value, false)
  assert.equal(probe.latest()?.value, false)
})

test("route: a proxy in the environment or in any Claude settings file the worker loads makes the probe's answer not the worker's", () => {
  const root = mkdtempSync(join(tmpdir(), "nb-route-"))
  const user = join(root, "user"), project = join(root, "project")
  mkdirSync(user, { recursive: true })
  mkdirSync(join(project, ".claude"), { recursive: true })
  const env = { CLAUDE_CONFIG_DIR: user }
  assert.equal(claudeRouteDiffers(project, env, NO_MANAGED), false, "no proxy anywhere")
  assert.equal(claudeRouteDiffers(project, { ...env, https_proxy: "http://127.0.0.1:7890" }, NO_MANAGED), true, "the inherited environment")
  writeFileSync(join(project, ".claude", "settings.local.json"), JSON.stringify({ env: { FOO: "bar" } }))
  assert.equal(claudeRouteDiffers(project, env, NO_MANAGED), false, "other settings are not a route")
  writeFileSync(join(user, "settings.json"), JSON.stringify({ env: { HTTPS_PROXY: "http://proxy:3128" } }))
  assert.equal(claudeRouteDiffers(project, env, NO_MANAGED), true, "user settings")
  writeFileSync(join(user, "settings.json"), "{}")
  writeFileSync(join(project, ".claude", "settings.json"), JSON.stringify({ env: { HTTP_PROXY: "http://127.0.0.1:1080" } }))
  assert.equal(claudeRouteDiffers(project, env, NO_MANAGED), true, "project settings")
})

test("route: NO_PROXY covering the API host is the direct route again, and the managed settings file counts", () => {
  const root = mkdtempSync(join(tmpdir(), "nb-route-"))
  const user = join(root, "user"), project = join(root, "project"), managed = join(root, "managed-settings.json")
  mkdirSync(user, { recursive: true })
  mkdirSync(project, { recursive: true })
  const proxied = { CLAUDE_CONFIG_DIR: user, HTTPS_PROXY: "http://proxy:3128" }
  for (const list of ["api.anthropic.com", ".anthropic.com", "anthropic.com", "*", "localhost, api.anthropic.com:443"]) {
    assert.equal(claudeRouteDiffers(project, { ...proxied, NO_PROXY: list }, NO_MANAGED), false, list)
  }
  assert.equal(claudeRouteDiffers(project, { ...proxied, no_proxy: "localhost,example.com" }, NO_MANAGED), true, "a bypass for other hosts")
  assert.equal(noProxyCovers("notanthropic.com", "api.anthropic.com"), false)
  writeFileSync(join(user, "settings.json"), JSON.stringify({ env: { NO_PROXY: "api.anthropic.com" } }))
  assert.equal(claudeRouteDiffers(project, proxied, NO_MANAGED), false, "a bypass from settings over a proxy from the environment")
  writeFileSync(managed, JSON.stringify({ env: { NO_PROXY: "" } }))
  assert.equal(claudeRouteDiffers(project, proxied, root), true, "the managed file has the last word")
  writeFileSync(managed, JSON.stringify({ env: { HTTPS_PROXY: "http://corp:8080" } }))
  assert.equal(claudeRouteDiffers(project, { CLAUDE_CONFIG_DIR: join(root, "empty") }, root), true, "a proxy from managed settings alone")
})

test("route: each proxy variable keeps its own value, and a NO_PROXY port must be the probe's", () => {
  const root = mkdtempSync(join(tmpdir(), "nb-route-"))
  const user = join(root, "user"), project = join(root, "project")
  mkdirSync(user, { recursive: true })
  mkdirSync(join(project, ".claude"), { recursive: true })
  writeFileSync(join(project, ".claude", "settings.json"), JSON.stringify({ env: { HTTP_PROXY: "" } }))
  assert.equal(claudeRouteDiffers(project, { CLAUDE_CONFIG_DIR: user, HTTPS_PROXY: "http://proxy:3128" }, NO_MANAGED), true, "an empty HTTP_PROXY does not hide HTTPS_PROXY")
  const proxied = { CLAUDE_CONFIG_DIR: user, HTTPS_PROXY: "http://proxy:3128" }
  assert.equal(claudeRouteDiffers(project, { ...proxied, NO_PROXY: "api.anthropic.com:8443" }, NO_MANAGED), true, "a bypass for another port")
  assert.equal(claudeRouteDiffers(project, { ...proxied, NO_PROXY: "api.anthropic.com:443" }, NO_MANAGED), false, "a bypass for the probe's port")
})

test("route: no_proxy and NO_PROXY stay two variables, lowercase first; a gateway is another route; drop-ins count", () => {
  const root = mkdtempSync(join(tmpdir(), "nb-route-"))
  const user = join(root, "user"), project = join(root, "project")
  mkdirSync(user, { recursive: true })
  mkdirSync(project, { recursive: true })
  const proxied = { CLAUDE_CONFIG_DIR: user, HTTPS_PROXY: "http://proxy:3128" }
  assert.equal(claudeRouteDiffers(project, { ...proxied, no_proxy: "api.anthropic.com:443", NO_PROXY: "api.anthropic.com:8443" }, NO_MANAGED), false, "the lowercase bypass applies")
  assert.equal(claudeRouteDiffers(project, { ...proxied, https_proxy: "" }, NO_MANAGED), false, "an empty lowercase proxy means none, as Claude reads it")
  assert.equal(claudeRouteDiffers(project, { CLAUDE_CONFIG_DIR: user, ANTHROPIC_BASE_URL: "https://gateway.corp.example/anthropic" }, NO_MANAGED), true, "a gateway")
  assert.equal(claudeRouteDiffers(project, { CLAUDE_CONFIG_DIR: user, ANTHROPIC_BASE_URL: "https://api.anthropic.com" }, NO_MANAGED), false, "the API itself is not a gateway")
  mkdirSync(join(root, "managed-settings.d"))
  writeFileSync(join(root, "managed-settings.d", "10-network.json"), JSON.stringify({ env: { HTTPS_PROXY: "http://corp:8080" } }))
  writeFileSync(join(root, "managed-settings.d", ".hidden.json"), JSON.stringify({ env: { HTTPS_PROXY: "" } }))
  assert.equal(claudeRouteDiffers(project, { CLAUDE_CONFIG_DIR: user }, root), true, "a managed drop-in")
})

test("route: a base URL is the probe's route only as the API's own origin with no path", () => {
  const user = mkdtempSync(join(tmpdir(), "nb-route-"))
  const differs = (base: string) => claudeRouteDiffers(user, { CLAUDE_CONFIG_DIR: user, ANTHROPIC_BASE_URL: base }, NO_MANAGED)
  assert.equal(differs("https://api.anthropic.com"), false)
  assert.equal(differs("https://api.anthropic.com/"), false)
  assert.equal(differs("https://api.anthropic.com:443"), false, "the default port is the same origin")
  assert.equal(differs("https://api.anthropic.com:8443"), true, "another port")
  assert.equal(differs("https://api.anthropic.com/gateway"), true, "a path prefix")
  assert.equal(differs("http://api.anthropic.com"), true, "another scheme")
  assert.equal(differs("https://api.anthropic.com/#fragment"), true, "a fragment")
  assert.equal(differs("https://api.anthropic.com/?"), true, "a bare query")
})

test("route: a cloud provider selected for Claude is another endpoint, and an explicitly disabled one is not", () => {
  const user = mkdtempSync(join(tmpdir(), "nb-route-"))
  const differs = (env: Record<string, string>) => claudeRouteDiffers(user, { CLAUDE_CONFIG_DIR: user, ...env }, NO_MANAGED)
  for (const name of ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]) {
    assert.equal(differs({ [name]: "1" }), true, `${name}=1`)
    assert.equal(differs({ [name]: "true" }), true, `${name}=true`)
    assert.equal(differs({ [name]: "0" }), false, `${name}=0`)
    assert.equal(differs({ [name]: "false" }), false, `${name}=false`)
    assert.equal(differs({ [name]: "" }), false, `${name} empty`)
  }
  writeFileSync(join(user, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: "1" } }))
  assert.equal(differs({}), true, "selected in settings")
})

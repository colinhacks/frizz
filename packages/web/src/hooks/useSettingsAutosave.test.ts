import assert from "node:assert/strict"
import test from "node:test"
import { QueryClient } from "@tanstack/react-query"
import type { Settings } from "@frizz/shared"
import { projectScopedQueryKeyHash } from "../lib/queryKeyScope.ts"
import { mayReplaySave, SaveSequence, settingsQuery, writeSettings, writeTarget } from "./useSettingsAutosave.tsx"
import { parseRpcResponse } from "../api/rpc.ts"

// WHOSE SETTINGS A SURFACE EDITS. The agent settings behind the prompt box's gear (permissions, the
// prompt cache tier, the compaction windows) are stored per project, and a dispatch runs under its own
// project's. On the Console the prompt box belongs to the project its chip names (ProjectScope), so its
// gear must read and write THAT project — it used to read and rewrite the launching project's, so the
// permission it showed was not the one the thread ran under, and a pick rewrote a stranger's settings.

async function onPage<T>(pathname: string, body: (sent: { method: string; path: string; body?: string }[]) => Promise<T>): Promise<T> {
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
  const previousFetch = globalThis.fetch
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { pathname, origin: "http://frizz.test" } })
  const sent: { method: string; path: string; body?: string }[] = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ method: init?.method ?? "GET", path: new URL(String(url), "http://frizz.test").pathname, body: init?.body as string | undefined })
    return new Response(JSON.stringify({ result: { permissionMode: "auto" } }), { status: 200 })
  }) as typeof fetch
  try {
    return await body(sent)
  } finally {
    globalThis.fetch = previousFetch
    if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation)
    else Reflect.deleteProperty(globalThis, "location")
  }
}

test("on the Console, a scoped surface reads and writes its own project's settings", async () => {
  await onPage("/console", async (sent) => {
    await settingsQuery("billing").queryFn()
    await writeSettings({ project: "billing", settings: { permissionMode: "auto" } as Settings })
    assert.deepEqual(sent.map((s) => `${s.method} ${s.path}`), ["GET /_frizz/billing/rpc/settingsGet", "POST /_frizz/billing/rpc/settingsSet"])
    assert.equal(JSON.parse(sent[1]!.body!).permissionMode, "auto")
  })
})

test("each project's settings are their own cache entry on the Console, and a page's own key is unchanged", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { queryKeyHashFn: projectScopedQueryKeyHash } } })
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location")
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { pathname: "/console" } })
  try {
    qc.setQueryData(settingsQuery("billing").queryKey, { permissionMode: "bypassPermissions" })
    assert.equal(qc.getQueryData(settingsQuery("docs-site").queryKey), undefined, "docs-site must not read billing's settings")
    assert.equal(qc.getQueryData(settingsQuery(undefined).queryKey), undefined, "nor the launching project's")
  } finally {
    if (previous) Object.defineProperty(globalThis, "location", previous)
    else Reflect.deleteProperty(globalThis, "location")
  }
  // Unscoped is the bare key every other reader of the page's settings shares (App's notifications
  // mirror, lib/projectRail.ts), so a save from the drawer still lands where they look.
  assert.deepEqual(settingsQuery(undefined).queryKey, ["settingsGet"])
})

test("with no scope the call is the page's, as before: the project page's own, or the launching project's on the Console", async () => {
  await onPage("/project/billing", async (sent) => {
    await settingsQuery(undefined).queryFn()
    assert.deepEqual(sent.map((s) => s.path), ["/_frizz/billing/rpc/settingsGet"])
  })
  // The Settings drawer edits only machine keys (notifications, the file opener, the rail), which any
  // project answers alike, so on the Console it stays where it was.
  await onPage("/console", async (sent) => {
    await settingsQuery(undefined).queryFn()
    assert.deepEqual(sent.map((s) => s.path), ["/_frizz/rpc/settingsGet"])
  })
})

// A save refused before it reached the board is sent again, but never once a newer save was queued after it:
// the replay would land last and undo the newer value (Pullfrog on colinhacks/frizz#254).
test("a refused save is replayed only while nothing newer was queued after it", async () => {
  const refused = await parseRpcResponse(new Response("This Frizz board is not running right now.", { status: 502, headers: { "content-type": "text/plain" } }), "settingsSet").then(() => null, (e: unknown) => e)
  assert.equal(mayReplaySave(refused, { superseded: false, retries: 0 }), true)
  assert.equal(mayReplaySave(refused, { superseded: true, retries: 0 }), false, "a newer save is queued")
  assert.equal(mayReplaySave(refused, { superseded: false, retries: 6 }), false, "out of tries")
  const lost = await parseRpcResponse(new Response("The board did not answer: the board disconnected", { status: 504, headers: { "content-type": "text/plain" } }), "settingsSet").then(() => null, (e: unknown) => e)
  assert.equal(mayReplaySave(lost, { superseded: false, retries: 0 }), false, "it may have landed")
})

// The Console keeps one autosave while the prompt box's chip moves between projects, so a save to another
// project must leave this one's retry owed (Pullfrog on colinhacks/frizz#254).
test("a save supersedes only an earlier save of its own project", () => {
  const sequence = new SaveSequence()
  const billing = sequence.begin("billing")
  const docs = sequence.begin("docs-site")
  assert.equal(sequence.isNewest("billing", billing), true, "a save to docs-site leaves billing's retry owed")
  assert.equal(sequence.isNewest("docs-site", docs), true)
  sequence.begin("billing")
  assert.equal(sequence.isNewest("billing", billing), false, "a newer billing save supersedes it")
  const page = sequence.begin(undefined)
  assert.equal(sequence.isNewest(undefined, page), true, "the page's own project is a project too")
})

// A write for "this page's" project is fixed to that project when it is queued: a retry that fires after the
// page moved to another project posted one project's whole settings to the other (Pullfrog on colinhacks/frizz#254).
test("a write goes to the project it was queued on, whatever page is open when it is sent", async () => {
  await onPage("/project/billing", async () => {
    assert.equal(writeTarget(undefined), "billing", "the page's project")
    assert.equal(writeTarget("docs-site"), "docs-site", "a scope wins")
  })
  await onPage("/console", async () => assert.equal(writeTarget(undefined), null, "the Console's own"))
  await onPage("/project/docs-site", async (sent) => {
    await writeSettings({ project: undefined, settings: { permissionMode: "auto" } as Settings, where: "billing" })
    assert.deepEqual(sent.map((s) => `${s.method} ${s.path}`), ["POST /_frizz/billing/rpc/settingsSet"])
  })
  // The Console's own, retried after the page opened a project, still goes to the launching project.
  await onPage("/project/docs-site", async (sent) => {
    await writeSettings({ project: undefined, settings: { permissionMode: "auto" } as Settings, where: null })
    assert.deepEqual(sent.map((s) => `${s.method} ${s.path}`), ["POST /_frizz/rpc/settingsSet"])
  })
})

// The launching project's saves come from the Console's bare routes and from its own named page, and they are one
// project: a Console retry overwrote a newer save made on the launching project's page (Pullfrog on colinhacks/frizz#254).
test("once the launching project is known, its Console saves and its own page's saves supersede each other", () => {
  const sequence = new SaveSequence()
  const consoleSave = sequence.begin(undefined)
  sequence.setLauncher("frizz")
  assert.equal(sequence.isNewest(undefined, consoleSave), true, "a save numbered before it was known carries over")
  const named = sequence.begin("frizz")
  assert.equal(sequence.isNewest(undefined, consoleSave), false, "the launching project's page saved after it")
  assert.equal(sequence.isNewest("frizz", named), true)
  assert.equal(sequence.same(undefined, "frizz"), true)
  assert.equal(sequence.same(undefined, "docs-site"), false)
  const later = sequence.begin(undefined)
  assert.equal(sequence.isNewest("frizz", named), false, "and the other way round")
  assert.equal(sequence.isNewest(undefined, later), true)
})

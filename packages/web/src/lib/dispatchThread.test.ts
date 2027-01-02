import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import { store, topThreadSlug } from "../store.ts"
import { draftKey, draftStore } from "./drafts.ts"
import { dispatchAuthStore, runThreadDispatch } from "./dispatchThread.ts"
import { parseAccountPick } from "./threadAccounts.ts"

function setBoard(projectSlug: string, ...ids: string[]): void {
  store.board = {
    projectSlug,
    threads: ids.map((id) => ({ id, title: id, runtime: "running" }) as unknown as ThreadView),
    errors: [],
  } as unknown as BoardSnapshot
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  store.view = "todos"
  store.drawers = []
  store.paneSlug = null
  store.toast = null
  dispatchAuthStore.pending = null
  draftStore.clear("dispatch:acme")
  setBoard("acme", "existing-1")
})

test("openOnSuccess=false (mobile) keeps the human on their screen and raises a Thread started toast with link", async () => {
  const rpc = deferred<{ slug: string; sessionId: string }>()
  const done = runThreadDispatch({
    project: undefined,
    promptKey: "dispatch:acme",
    input: { prompt: "Audit cache keys", backend: "claude", model: "opus" },
    submittedDraft: "Audit cache keys",
    openOnSuccess: false,
    rpcClient: {
      dispatch: () => rpc.promise,
      runtimeDownloads: async () => ({}),
    },
  })

  assert.equal(store.toast?.text, "Starting thread…")
  assert.equal(store.toast?.spinner, true)
  assert.equal(store.toast?.sticky, true)

  setBoard("acme", "existing-1", "new-slug")
  rpc.resolve({ slug: "new-slug", sessionId: "sid-1" })
  await done

  assert.equal(topThreadSlug(), null, "mobile dispatch does not auto-open the started thread")
  assert.equal(store.toast?.text, "Thread started")
  assert.deepEqual(store.toast?.link, { label: "Open", slug: "new-slug", project: "acme" })
  assert.equal(store.toast?.sticky, undefined)
})

test("openOnSuccess=true (desktop) opens the thread and clears the spinning toast when the screen has not moved", async () => {
  const rpc = deferred<{ slug: string; sessionId: string }>()
  const done = runThreadDispatch({
    project: undefined,
    promptKey: "dispatch:acme",
    input: { prompt: "Check build script", backend: "claude", model: "opus" },
    submittedDraft: "Check build script",
    openOnSuccess: true,
    rpcClient: {
      dispatch: () => rpc.promise,
      runtimeDownloads: async () => ({}),
    },
  })

  setBoard("acme", "existing-1", "desk-slug")
  rpc.resolve({ slug: "desk-slug", sessionId: "sid-2" })
  await done

  assert.equal(topThreadSlug(), "desk-slug")
  assert.equal(store.toast, null)
})

test("openOnSuccess=true falls back to the Thread started toast when the human moved to another thread", async () => {
  const rpc = deferred<{ slug: string; sessionId: string }>()
  const done = runThreadDispatch({
    project: undefined,
    promptKey: "dispatch:acme",
    input: { prompt: "Check build script", backend: "claude", model: "opus" },
    submittedDraft: "Check build script",
    openOnSuccess: true,
    rpcClient: {
      dispatch: () => rpc.promise,
      runtimeDownloads: async () => ({}),
    },
  })

  store.drawers.push({ id: 42, kind: "thread", slug: "existing-1", openedAt: 42 })
  setBoard("acme", "existing-1", "desk-slug-2")
  rpc.resolve({ slug: "desk-slug-2", sessionId: "sid-3" })
  await done

  assert.equal(topThreadSlug(), "existing-1")
  assert.equal(store.toast?.text, "Thread started")
  assert.deepEqual(store.toast?.link, { label: "Open", slug: "desk-slug-2", project: "acme" })
})

test("a failed dispatch restores the draft only when empty and raises a failure toast", async () => {
  const rpc = deferred<{ slug: string; sessionId: string }>()
  let errorSeen: string | null = null
  const done = runThreadDispatch({
    project: undefined,
    promptKey: "dispatch:acme",
    input: { prompt: "Trimmed task", backend: "claude", model: "opus" },
    submittedDraft: "  Trimmed task  ",
    openOnSuccess: false,
    onError: (e) => { errorSeen = e.message },
    rpcClient: {
      dispatch: () => rpc.promise,
      runtimeDownloads: async () => ({}),
    },
  })

  rpc.reject(new Error("broker unavailable"))
  await done

  assert.equal(draftStore.get("dispatch:acme"), "  Trimmed task  ")
  assert.equal(errorSeen, "broker unavailable")
  assert.equal(store.toast?.text, "Dispatch failed: broker unavailable")
})

test("a failed start gives back the account with the words, and never onto a draft typed since", async () => {
  const picked = { id: "b", name: "research@example.com" }
  const key = draftKey.dispatchAccount("dispatch:acme")
  const fail = async (typedSince: string) => {
    draftStore.clear("dispatch:acme")
    draftStore.clear(key)
    const rpc = deferred<{ slug: string; sessionId: string }>()
    const done = runThreadDispatch({
      project: undefined,
      promptKey: "dispatch:acme",
      input: { prompt: "Audit the parser", backend: "claude", model: "opus", account: picked.id },
      submittedDraft: "Audit the parser",
      submittedAccount: picked,
      openOnSuccess: false,
      rpcClient: { dispatch: () => rpc.promise, runtimeDownloads: async () => ({}) },
    })
    if (typedSince) draftStore.set("dispatch:acme", typedSince)
    rpc.reject(new Error("Could not sign in"))
    await done
    return [draftStore.get("dispatch:acme"), parseAccountPick(draftStore.get(key))]
  }
  assert.deepEqual(await fail(""), ["Audit the parser", picked])
  assert.deepEqual(await fail("Something else"), ["Something else", undefined])
  draftStore.clear(key)
})

test("a server-side AUTH_REQUIRED after the modal unmounted stashes the dispatch for DispatchSignInHost", async () => {
  const rpc = deferred<{ slug: string; sessionId: string }>()
  const done = runThreadDispatch({
    project: "beta",
    promptKey: "dispatch:@console",
    input: { prompt: "Investigate test flake", backend: "claude", model: "opus" },
    submittedDraft: "Investigate test flake",
    openOnSuccess: false,
    onAuthRequired: () => false,
    rpcClient: {
      dispatch: () => rpc.promise,
      runtimeDownloads: async () => ({}),
    },
  })

  rpc.reject(new Error("AUTH_REQUIRED:claude"))
  await done

  assert.equal(store.toast?.text, "Signed out of Claude")
  assert.equal(dispatchAuthStore.pending?.backend, "claude")
  assert.equal(dispatchAuthStore.pending?.project, "beta")
  assert.equal(dispatchAuthStore.pending?.input.prompt, "Investigate test flake")
  assert.equal(dispatchAuthStore.pending?.openOnSuccess, false)
  assert.equal(draftStore.get("dispatch:@console"), "Investigate test flake")
  draftStore.clear("dispatch:@console")
})

test("runtime download progress updates the sticky toast while in flight and stops when dispatch settles", async () => {
  const rpc = deferred<{ slug: string; sessionId: string }>()
  let polls = 0
  const done = runThreadDispatch({
    project: undefined,
    promptKey: "dispatch:acme",
    input: { prompt: "Start opencode task", backend: "opencode", model: "opencode:demo/model" },
    submittedDraft: "Start opencode task",
    openOnSuccess: false,
    rpcClient: {
      dispatch: () => rpc.promise,
      runtimeDownloads: async () => {
        polls += 1
        return { opencode: "downloading" }
      },
    },
  })

  await new Promise((r) => setTimeout(r, 20))
  assert.ok(polls >= 1)
  assert.match(store.toast?.text ?? "", /Downloading OpenCode/i)
  assert.equal(store.toast?.sticky, true)

  rpc.resolve({ slug: "oc-1", sessionId: "sid-oc" })
  await done
  assert.equal(store.toast?.text, "Thread started")
  assert.equal(store.toast?.link?.slug, "oc-1")
})

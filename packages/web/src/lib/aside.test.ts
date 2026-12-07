import { test } from "node:test"
import assert from "node:assert/strict"
import { askAside } from "./aside.ts"
import { store } from "../store.ts"

// Each askAside call's reply, answered when the test says so: the order the server answers in is the point.
function heldServer() {
  const replies: ((answer: { id: string } | { refuse: string }) => void)[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    const answer = await new Promise<{ id: string } | { refuse: string }>((resolve) => replies.push(resolve))
    return "id" in answer
      ? new Response(JSON.stringify({ result: { id: answer.id } }), { status: 200, headers: { "content-type": "application/json" } })
      : new Response(JSON.stringify({ error: answer.refuse }), { status: 409, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  return { replies, restore: () => { globalThis.fetch = realFetch } }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

test("a passage question the server refuses leaves the /btw answer on screen to be named", async () => {
  const server = heldServer()
  try {
    store.aside = null
    const btw = askAside("t", "why 100ms?")
    const passage = askAside("t", "> the cut\n\nwhy here?", { whenTaken: true })
    await settle()
    assert.deepEqual(store.aside, { slug: "t", question: "why 100ms?" }, "the /btw answer shows as it is asked; the held one does not")
    server.replies[0]({ id: "a1" })
    assert.equal(await btw, true)
    assert.deepEqual(store.aside, { slug: "t", question: "why 100ms?", id: "a1" }, "the answer on screen is named, and can be polled")
    server.replies[1]({ refuse: "3 asides are already running on this thread" })
    assert.equal(await passage, false)
    assert.deepEqual(store.aside, { slug: "t", question: "why 100ms?", id: "a1" }, "a refused held question changes nothing on screen")
  } finally {
    server.restore()
    store.aside = null
    store.toast = null
  }
})

test("a held question the server takes replaces the answer on screen, and an older reply never comes back over it", async () => {
  const server = heldServer()
  try {
    store.aside = null
    const btw = askAside("t", "why 100ms?")
    const passage = askAside("t", "> the cut\n\nwhy here?", { whenTaken: true })
    await settle()
    server.replies[1]({ id: "p1" })
    assert.equal(await passage, true)
    assert.deepEqual(store.aside, { slug: "t", question: "> the cut\n\nwhy here?", id: "p1" })
    server.replies[0]({ id: "a1" })
    assert.equal(await btw, true)
    assert.deepEqual(store.aside, { slug: "t", question: "> the cut\n\nwhy here?", id: "p1" }, "the earlier ask's late reply leaves it")
  } finally {
    server.restore()
    store.aside = null
    store.toast = null
  }
})

test("a held question asked before a /btw never replaces its answer when it is taken later", async () => {
  const server = heldServer()
  try {
    store.aside = null
    const passage = askAside("t", "> the cut\n\nwhy here?", { whenTaken: true })
    const btw = askAside("t", "why 100ms?")
    await settle()
    server.replies[1]({ id: "a1" })
    assert.equal(await btw, true)
    server.replies[0]({ id: "p1" })
    assert.equal(await passage, true)
    assert.deepEqual(store.aside, { slug: "t", question: "why 100ms?", id: "a1" }, "the newer answer stays")
  } finally {
    server.restore()
    store.aside = null
    store.toast = null
  }
})

test("a held question taken after a newer /btw was refused shows its answer", async () => {
  const server = heldServer()
  try {
    store.aside = null
    const passage = askAside("t", "> the cut\n\nwhy here?", { whenTaken: true })
    const btw = askAside("t", "why 100ms?")
    await settle()
    server.replies[1]({ refuse: "3 asides are already running on this thread" })
    assert.equal(await btw, false)
    assert.equal(store.aside, null)
    server.replies[0]({ id: "p1" })
    assert.equal(await passage, true)
    assert.deepEqual(store.aside, { slug: "t", question: "> the cut\n\nwhy here?", id: "p1" })
  } finally {
    server.restore()
    store.aside = null
    store.toast = null
  }
})

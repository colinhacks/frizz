import assert from "node:assert/strict"
import test from "node:test"
import {
  clearRecentPicks,
  parseRecentPicks,
  pushRecentPick,
  readRecentPicks,
  RECENT_PICKS_STORAGE_KEY,
  RECENT_STORED,
  recordRecentPicks,
} from "./recentModelPicks.ts"

// THE PHONE MODEL SHEET'S RECENT PICKS: per browser, most recent first, distinct, and never a reason for
// the sheet to fail when storage is missing or throws.

function withStorage(storage: unknown, run: () => void) {
  return () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage })
    try {
      run()
    } finally {
      if (previous) Object.defineProperty(globalThis, "localStorage", previous)
      else Reflect.deleteProperty(globalThis, "localStorage")
    }
  }
}

function mapStorage() {
  const stored = new Map<string, string>()
  return {
    stored,
    storage: {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => void stored.set(k, v),
      removeItem: (k: string) => void stored.delete(k),
    },
  }
}

const opus = { provider: "claude", model: "opus", effort: "high" }
const luna = { provider: "codex", model: "gpt-6-luna", effort: "medium" }
const step = { provider: "opencode", model: "opencode:opencode-go/step-5", effort: "" }

test("a pick goes to the front, and an earlier copy of it is dropped rather than repeated", () => {
  let list = pushRecentPick([], opus)
  list = pushRecentPick(list, luna)
  list = pushRecentPick(list, step)
  assert.deepEqual(list, [step, luna, opus])
  assert.deepEqual(pushRecentPick(list, opus), [opus, step, luna])
  // The same model at another effort is another pick.
  assert.deepEqual(pushRecentPick(list, { ...opus, effort: "max" }).length, 4)
})

test("the store keeps a bounded list", () => {
  let list: ReturnType<typeof pushRecentPick> = []
  for (let i = 0; i < 20; i++) list = pushRecentPick(list, { provider: "claude", model: `m${i}`, effort: "high" })
  assert.equal(list.length, RECENT_STORED)
  assert.equal(list[0]!.model, "m19")
})

test("anything malformed in storage reads as no picks, never as an error", () => {
  assert.deepEqual(parseRecentPicks(null), [])
  assert.deepEqual(parseRecentPicks("not json"), [])
  assert.deepEqual(parseRecentPicks("{\"provider\":\"claude\"}"), [])
  assert.deepEqual(
    parseRecentPicks(JSON.stringify([opus, null, 3, { provider: "claude" }, { provider: "", model: "x", effort: "" }, opus, luna])),
    [opus, luna],
  )
})

test("recorded picks are read back, most recent first", withStorage(mapStorage().storage, () => {
  clearRecentPicks()
  assert.deepEqual(readRecentPicks(), [])
  // The sheet records the value it is leaving and then the new one, so the old one is a tap away.
  recordRecentPicks(opus, luna)
  assert.deepEqual(readRecentPicks(), [luna, opus])
  recordRecentPicks(luna, step)
  assert.deepEqual(readRecentPicks(), [step, luna, opus])
}))

test("storage that is missing reads empty and writes nothing", withStorage(undefined, () => {
  assert.deepEqual(readRecentPicks(), [])
  assert.deepEqual(recordRecentPicks(opus), [opus])
  clearRecentPicks()
}))

test("storage that throws on every call is survived", withStorage({
  getItem: () => { throw new Error("SecurityError") },
  setItem: () => { throw new Error("QuotaExceededError") },
  removeItem: () => { throw new Error("SecurityError") },
}, () => {
  assert.deepEqual(readRecentPicks(), [])
  assert.deepEqual(recordRecentPicks(opus, luna), [luna, opus])
  clearRecentPicks()
}))

test("the key is versioned, so a later shape can start clean", () => {
  const { stored, storage } = mapStorage()
  withStorage(storage, () => {
    recordRecentPicks(opus)
    assert.deepEqual([...stored.keys()], [RECENT_PICKS_STORAGE_KEY])
    assert.match(RECENT_PICKS_STORAGE_KEY, /\.v1$/)
  })()
})

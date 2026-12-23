import assert from "node:assert/strict"
import { test } from "node:test"
import { childThreadFooter, DISPATCH_TASK_BANNER_MARKER, humanTypedMessagesIn, isHumanTypedMessage, promptSpawner, spawnedThreadFooter, splitSpawnFooter } from "./index.ts"

// Each footer is written by one function and read back by another (promptSpawner), and the reading decides
// whether a prompt is the human's. A reworded footer its reader no longer knows would hand every spawned
// thread's prompt back to the human, so the pair is held together here.

const PROMPT = "Fix the flaky upload.\n\n---\nThen land it."
const opened = (prompt: string) => `Your scratch directory is …\n${DISPATCH_TASK_BANNER_MARKER}${prompt}`

test("each footer is read back as the thread that wrote it, and comes off the prompt whole", () => {
  const cases = [
    [spawnedThreadFooter({ slug: "orchestrator", title: "Orchestrator" }), { slug: "orchestrator" }],
    [spawnedThreadFooter({ slug: "orchestrator", title: "Orchestrator", project: "widgets" }), { slug: "orchestrator", project: "widgets" }],
    [childThreadFooter({ slug: "orchestrator", title: "Fix «the» (`upload`)" }), { slug: "orchestrator", child: true }],
  ] as const
  for (const [footer, spawner] of cases) {
    assert.deepEqual(splitSpawnFooter(PROMPT + footer), { prompt: PROMPT, spawner })
    const text = opened(PROMPT + footer)
    assert.deepEqual(promptSpawner(text), spawner)
    assert.deepEqual(promptSpawner(`${text}\n`), spawner)
    assert.equal(isHumanTypedMessage(text), false)
    assert.deepEqual(humanTypedMessagesIn(text), [])
  }
})

test("the human's own message is theirs, whatever it quotes", () => {
  const footer = spawnedThreadFooter({ slug: "orchestrator", title: "Orchestrator" })
  for (const text of [
    opened(PROMPT),
    // Dispatched by the human, quoting a footer part-way through.
    opened(`Why does it end on this?${footer}\n\nNobody asked for that.`),
    // Typed later, with no banner over it: a paste of a whole spawned prompt.
    PROMPT + footer,
  ]) {
    assert.equal(promptSpawner(text), undefined)
    assert.equal(isHumanTypedMessage(text), true)
  }
})

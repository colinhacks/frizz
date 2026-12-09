import { test } from "node:test"
import assert from "node:assert/strict"
import { carriesSignOffMarker, SIGN_OFF_MARKER, stripSignOffMarker } from "./sign-off-marker.ts"

test("the marker on a line of its own marks the message, and goes from what the human reads", () => {
  const text = `${SIGN_OFF_MARKER}\n**Fixed** — the chip passes contrast.\n\n- One token changed.`
  assert.equal(carriesSignOffMarker(text), true)
  assert.equal(stripSignOffMarker(text), "**Fixed** — the chip passes contrast.\n\n- One token changed.")
  // At the foot, after a fence, and with loose spacing inside the comment.
  const foot = "Merged.\n\n```done\n- Landed it.\n```\n\n<!--frizz:sign-off-->\n"
  assert.equal(carriesSignOffMarker(foot), true)
  assert.equal(stripSignOffMarker(foot), "Merged.\n\n```done\n- Landed it.\n```")
  assert.equal(stripSignOffMarker(`${SIGN_OFF_MARKER}\r\nCRLF too.`), "CRLF too.")
})

test("a quoted marker marks nothing and keeps its words", () => {
  const inline = `Open each sign-off with \`${SIGN_OFF_MARKER}\` on its own line.`
  assert.equal(carriesSignOffMarker(inline), false)
  assert.equal(stripSignOffMarker(inline), inline)
  const sample = `The grammar:\n\n\`\`\`md\n${SIGN_OFF_MARKER}\n**Fixed** — …\n\`\`\``
  assert.equal(carriesSignOffMarker(sample), false)
  assert.equal(stripSignOffMarker(sample), sample)
  assert.equal(stripSignOffMarker("No marker here."), "No marker here.")
})

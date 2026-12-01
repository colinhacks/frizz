import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { SUPERVISOR_STATUS_KEY } from "../api/supervisorStatus.ts"
import { MobileUpdateRow } from "./SettingsDrawer.tsx"

// The phone Settings sheet's update row, in its Status group, rendered over a seeded status query the
// way the sheet mounts it. The row offers, and dots, any OBSERVED newer version; the board gear's dot
// follows the same rule (RestartFrizzButton.test.ts, updateNews).
const render = (status: Record<string, unknown> | null) => {
  const client = new QueryClient()
  client.setQueryData(SUPERVISOR_STATUS_KEY, status && { protocol: 1, state: "ready", requestedAt: Date.now(), ...status })
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MobileUpdateRow)))
}
const action = (html: string) => html.match(/<button[^>]*data-mobile-update-action[^>]*>([^<]*)<\/button>/)?.[1] ?? null

test("a newer release line or patch: Update available, the version step, a dot on the label and an Update button", () => {
  for (const [updateVersion, step] of [["0.14.0", "0.13.8 → 0.14.0"], ["0.13.9", "0.13.8 → 0.13.9"]]) {
    const html = render({ updateRestart: true, updateAvailable: true, version: "0.13.8", updateVersion })
    assert.match(html, />Update available</)
    assert.match(html, new RegExp(`data-mobile-update-step[^>]*>${step}<`))
    assert.match(html, /data-mobile-update-row-notification/)
    assert.equal(action(html), "Update")
    // It is a settings row, at the sheet's row scale.
    assert.match(html, /data-setting="update"[^>]*min-h-\[52px\]/)
  }
})

test("frizz-dev and a registry probe that has not answered: an Update button, but no step and no dot", () => {
  for (const status of [{ updateRestart: true, dev: true }, { updateRestart: true, version: "0.13.8" }]) {
    const html = render(status)
    assert.equal(action(html), "Update")
    assert.doesNotMatch(html, /Update available|data-mobile-update-step|data-mobile-update-row-notification/)
  }
})

test("up to date: the running version, and no verb", () => {
  const html = render({ updateRestart: true, updateAvailable: false, version: "0.14.0" })
  assert.match(html, />0\.14\.0 · Up to date</)
  assert.equal(action(html), null)
  assert.doesNotMatch(html, /Update available|data-mobile-update-row-notification|data-mobile-update-step/)
  assert.match(render({}), />Up to date</)
})

test("an update the launcher went back from: a row that says so, with the step it undid, and no verb", () => {
  const html = render({ updateRestart: true, updateAvailable: false, version: "0.14.0", rejectedUpdate: "0.14.1" })
  assert.match(html, />Update undone</)
  assert.match(html, /data-mobile-update-undone[^>]*>0\.14\.1 → 0\.14\.0</)
  assert.equal(action(html), null)
  assert.doesNotMatch(html, /Up to date|Update available|data-mobile-update-row-notification|data-mobile-update-step/)
  // A newer version than the one it went back from is offered as any other.
  const offered = render({ updateRestart: true, updateAvailable: true, version: "0.14.0", updateVersion: "0.14.2", rejectedUpdate: "0.14.1" })
  assert.match(offered, />Update available</)
  assert.match(offered, /data-mobile-update-step[^>]*>0\.14\.0 → 0\.14\.2</)
  assert.doesNotMatch(offered, /undone/)
})

// Every state draws the same two lines, so the sheet never moves as an update goes from offered to
// running to failed: the second line names the step, the reading or the version, and is never empty.
test("every state has a second line", () => {
  for (const status of [
    { updateRestart: true, updateAvailable: true, version: "0.13.8", updateVersion: "0.14.0" },
    { updateRestart: true, dev: true },
    { updateRestart: true, updateAvailable: false, version: "0.14.0" },
    { updateRestart: true, updateAvailable: false, version: "0.14.0", rejectedUpdate: "0.14.1" },
  ]) {
    const line = render(status).match(/data-mobile-update-reading[^>]*>(.*?)<\/span><\/div>/)?.[1] ?? ""
    assert.ok(line.replace(/<[^>]+>/g, "").trim().length > 0, JSON.stringify(status))
  }
})

test("nothing before a supervisor has answered", () => {
  assert.equal(render(null), "")
})

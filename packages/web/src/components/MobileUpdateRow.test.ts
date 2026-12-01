import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { SUPERVISOR_STATUS_KEY } from "../api/supervisorStatus.ts"
import { MobileUpdateRow } from "./SettingsDrawer.tsx"

// The phone Settings sheet's update row, in its Status group, rendered over a seeded status query the
// way the sheet mounts it. Its name is always Frizz and the running version, and the line under it is
// always the state. It offers, and dots, any OBSERVED newer version; the board gear's dot follows the
// same rule (RestartFrizzButton.test.ts, updateNews).
const render = (status: Record<string, unknown> | null, props: { installable: boolean } = { installable: true }) => {
  const client = new QueryClient()
  client.setQueryData(SUPERVISOR_STATUS_KEY, status && { protocol: 1, state: "ready", requestedAt: Date.now(), ...status })
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MobileUpdateRow, props)))
}
const action = (html: string) => html.match(/<button[^>]*data-mobile-update-action[^>]*>([^<]*)<\/button>/)?.[1] ?? null
const line = (html: string) => (html.match(/data-mobile-update-reading[^>]*>(.*?)<\/span><\/div>/)?.[1] ?? "").replace(/<[^>]+>/g, "")
const version = (html: string) => html.match(/data-mobile-update-version[^>]*>([^<]*)</)?.[1] ?? null

test("a newer release line or patch: the running version, what is available, a dot, and an Update button", () => {
  for (const updateVersion of ["0.14.0", "0.13.9"]) {
    const html = render({ updateRestart: true, updateAvailable: true, version: "0.13.8", updateVersion })
    assert.equal(version(html), "0.13.8")
    assert.equal(line(html), `${updateVersion} is available`)
    assert.match(html, /data-mobile-update-row-notification/)
    assert.equal(action(html), "Update")
    // It is a settings row, at the sheet's row scale.
    assert.match(html, /data-setting="update"[^>]*min-h-\[52px\]/)
  }
})

test("frizz-dev and a registry probe that has not answered: an Update button, but no named version and no dot", () => {
  for (const status of [{ updateRestart: true, dev: true }, { updateRestart: true, version: "0.13.8" }]) {
    const html = render(status)
    assert.equal(action(html), "Update")
    assert.equal(line(html), "A newer build is ready")
    assert.doesNotMatch(html, /data-mobile-update-step|data-mobile-update-row-notification/)
  }
})

test("up to date: the running version, and Check where the launcher can look on request", () => {
  const html = render({ updateRestart: true, updateAvailable: false, version: "0.14.0", checkUpdate: true })
  assert.equal(version(html), "0.14.0")
  assert.equal(line(html), "Up to date")
  assert.equal(action(html), "Check")
  assert.doesNotMatch(html, /data-mobile-update-row-notification|data-mobile-update-step/)
  // When it last looked, in the house age grammar. (The page's clock ticks coarsely, so the shape, not the minute.)
  const checked = render({ updateRestart: true, updateAvailable: false, version: "0.14.0", checkUpdate: true, updateCheckedAt: Date.now() - 10 * 60_000 })
  assert.match(line(checked), /^Up to date · checked \d+m ago$/)
  // A launcher that cannot look draws no verb at all.
  assert.equal(action(render({ updateRestart: true, updateAvailable: false, version: "0.14.0" })), null)
})

test("an update the launcher went back from: the line says so, and Check is still offered", () => {
  const html = render({ updateRestart: true, updateAvailable: false, version: "0.14.0", rejectedUpdate: "0.14.1", checkUpdate: true })
  assert.equal(version(html), "0.14.0")
  assert.equal(line(html), "0.14.1 kept stopping, so it was undone")
  assert.equal(action(html), "Check")
  assert.doesNotMatch(html, /Up to date|data-mobile-update-row-notification|data-mobile-update-step/)
  // A newer version than the one it went back from is offered as any other.
  const offered = render({ updateRestart: true, updateAvailable: true, version: "0.14.0", updateVersion: "0.14.2", rejectedUpdate: "0.14.1" })
  assert.equal(line(offered), "0.14.2 is available")
  assert.doesNotMatch(offered, /undone/)
})

test("where nothing can finish an update, the row still says what is available but offers no Update", () => {
  const html = render({ updateRestart: true, updateAvailable: true, version: "0.13.8", updateVersion: "0.14.0", checkUpdate: true }, { installable: false })
  assert.equal(line(html), "0.14.0 is available")
  assert.equal(action(html), null)
  assert.equal(action(render({ updateRestart: true, updateAvailable: false, version: "0.14.0", checkUpdate: true }, { installable: false })), "Check")
})

// Every state draws the same two lines, so the sheet never moves as an update goes from offered to
// running to failed.
test("every state has a second line", () => {
  for (const status of [
    { updateRestart: true, updateAvailable: true, version: "0.13.8", updateVersion: "0.14.0" },
    { updateRestart: true, dev: true },
    { updateRestart: true, updateAvailable: false, version: "0.14.0" },
    { updateRestart: true, updateAvailable: false, version: "0.14.0", rejectedUpdate: "0.14.1" },
    {},
  ]) {
    assert.ok(line(render(status)).trim().length > 0, JSON.stringify(status))
  }
})

test("nothing before a supervisor has answered", () => {
  assert.equal(render(null), "")
})

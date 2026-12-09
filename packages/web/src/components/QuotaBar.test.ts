import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { QuotaGauge, type GaugePlacement } from "./QuotaBar.tsx"

// The usage gauge at the rail's foot and in the status row. Its cache entries (the quota, the credential and the
// new-thread selection) are seeded, which is how a static render reaches the shown state at all.
function client(options: { quota?: boolean; backend?: "claude" | "codex" | "acp" | "opencode"; claudeModel?: string } = {}): QueryClient {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (options.quota !== false) {
    queries.setQueryData(["quota"], {
      claude: { status: "ok", planType: "max", windows: [{ key: "5h", label: "5h", usedPercent: 17 }, { key: "weekly-fable", label: "Weekly (Fable)", usedPercent: 90 }] },
      codex: { status: "ok", planType: "pro", windows: [{ key: "5h", label: "5h", usedPercent: 41 }] },
    })
    queries.setQueryData(["authStatus"], { claude: "authed", codex: "authed", emails: {} })
    queries.setQueryData(["opencodeUsage"], { status: "ok", cost: 5.87, tokens: 807842, sessions: 3 })
  }
  queries.setQueryData(["dispatchPreferencesGet"], {
    backend: options.backend ?? "claude",
    claude: { model: options.claudeModel ?? "opus", effort: "high" },
    codex: { model: "gpt-5.5-codex", effort: "high" },
    opencode: { model: "opencode:anthropic/claude-opus-5-5" },
    acp: { model: "acp:gemini" },
  })
  return queries
}

const render = (placement: GaugePlacement = "row", queries = client()) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: queries }, createElement(QuotaGauge, { placement })))

test("the gauge reads the model new threads start on", () => {
  const claude = render("row", client({ backend: "claude" }))
  assert.match(claude, /data-quota-gauge="claude"/)
  assert.match(claude, /data-remaining="83"/)
  assert.match(claude, /aria-label="Claude quota for Opus: 83% remaining in the 5h window"/)

  const codex = render("row", client({ backend: "codex" }))
  assert.match(codex, /data-quota-gauge="codex"/)
  assert.match(codex, /data-remaining="59"/)

  // A model's own weekly cap binds it, and no other model.
  const fable = render("row", client({ backend: "claude", claudeModel: "fable" }))
  assert.match(fable, /data-quota-window="weekly-fable"/, "Fable's own weekly cap is nearly spent, so it is the reading")
  assert.match(fable, /data-remaining="10"/)
})

test("the dial's needle and lit arc stand at the reading", () => {
  const html = render()
  const gauge = html.slice(html.indexOf("data-fuel-gauge"))
  assert.match(gauge, /data-gauge-track=""/)
  assert.match(gauge, /data-gauge-level=""/)
  assert.match(gauge, /data-gauge-needle=""/)
  assert.match(gauge, /data-gauge-hub=""/)
})

test("with nothing to read it is still drawn, as an empty dial", () => {
  // AGENTS.md § Controls stay put: no reading, an ACP default that reports none, or OpenCode's, which has no
  // limits, draws the track and the hub with no needle, and nothing stands in for a number.
  for (const queries of [client({ quota: false }), client({ backend: "acp" }), client({ backend: "opencode" })]) {
    const html = render("row", queries)
    assert.match(html, /data-quota-gauge=/)
    assert.match(html, /data-fuel-gauge="" data-empty="true"/)
    assert.doesNotMatch(html, /data-gauge-needle/)
    assert.doesNotMatch(html, /—/, "no em dash anywhere")
  }
})

test("a labeled rail's row is named Usage and prints the reading", () => {
  const html = render("sidebar")
  assert.match(html, />Usage</)
  assert.match(html, /<span data-gauge-reading="" class="[^"]*tabular-nums[^"]*">83%<\/span>/)
  // OpenCode has no limit to read, so the row prints what it spent today.
  assert.match(render("sidebar", client({ backend: "opencode" })), /data-gauge-reading=""[^>]*>\$5\.87</)
  // A square has no room for words: the dial alone.
  for (const placement of ["row", "rail"] as const) assert.doesNotMatch(render(placement), />Usage<|data-gauge-reading/)
})

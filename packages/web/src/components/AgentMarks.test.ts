import assert from "node:assert/strict"
import test from "node:test"
import { createElement, type FunctionComponent } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { AgentMarks, NewThreadAgentMarks } from "./AgentMarks.tsx"

// The marks beside a prompt box's model chip. Their cache entries (the quota, the credential and the box's
// selection) are seeded, which is how a static render reaches the shown state at all.
function client(options: { quota?: boolean; backend?: "claude" | "codex" | "acp" } = {}): QueryClient {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (options.quota !== false) {
    queries.setQueryData(["quota"], {
      claude: { status: "ok", planType: "max", windows: [{ key: "5h", label: "5h", usedPercent: 17 }, { key: "weekly-fable", label: "Weekly (Fable)", usedPercent: 90 }] },
      codex: { status: "ok", planType: "pro", windows: [{ key: "5h", label: "5h", usedPercent: 41 }] },
    })
    queries.setQueryData(["authStatus"], { claude: "authed", codex: "authed", emails: {} })
  }
  queries.setQueryData(["dispatchPreferencesGet"], {
    backend: options.backend ?? "claude",
    claude: { model: "opus", effort: "high" },
    codex: { model: "gpt-5.5-codex", effort: "high" },
  })
  return queries
}

const render = <P extends {}>(element: FunctionComponent<P>, props: P, queries = client()) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: queries }, createElement(element, props)))

test("the marks beside the model chip carry the plug and no usage gauge", () => {
  // The gauge stands at the rail's foot and, where the rail does not show, the status row (QuotaBar.test.ts).
  for (const html of [render(NewThreadAgentMarks, {}), render(AgentMarks, { mcp: { slug: "a-thread" }, side: "top" })]) {
    assert.doesNotMatch(html, /data-quota-gauge|data-fuel-gauge/)
  }
  assert.match(render(AgentMarks, { mcp: { slug: "a-thread" }, side: "top" }), /data-mcp-plug/)
})

test("the marks' wrapper draws nothing when the plug has nothing to ask", () => {
  // It carries a margin, so an empty one would still push whatever follows it.
  const html = render(AgentMarks, { side: "top" })
  assert.match(html, /<div data-agent-marks="" class="[^"]*empty:hidden[^"]*"><\/div>/)
})

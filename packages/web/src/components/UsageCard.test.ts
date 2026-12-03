import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { QuotaWindow } from "@frizz/shared"
import { UsageCard, displayGroupName, shortPlan, visibleWindows } from "./UsageCard.tsx"

const PAID_AGY: QuotaWindow[] = [
  { key: "gemini-5h", label: "5h", usedPercent: 10, models: ["gemini-4-neon", ""], group: "Gemini", span: "5h" },
  { key: "gemini-weekly", label: "Weekly", usedPercent: 8, models: ["gemini-4-neon", ""], group: "Gemini", span: "weekly" },
  { key: "3p-5h", label: "5h", usedPercent: 0, models: ["claude-opus-5-5"], group: "Claude and GPT", span: "5h" },
  { key: "3p-weekly", label: "Weekly", usedPercent: 0, models: ["claude-opus-5-5"], group: "Claude and GPT", span: "weekly" },
  { key: "argon-weekly", label: "Weekly", usedPercent: 75, models: ["gemini-4-argon"], group: "Gemini 4 Argon", span: "weekly" },
]

test("shortPlan strips provider prefixes and trailing plan/quota words for the header pill", () => {
  assert.equal(shortPlan("Google AI Ultra"), "Ultra")
  assert.equal(shortPlan("Google AI Pro"), "Pro")
  assert.equal(shortPlan("Antigravity Starter Quota"), "Starter")
  assert.equal(shortPlan("max"), "Max")
  assert.equal(shortPlan("pro"), "Pro")
  assert.equal(shortPlan("team plan"), "Team")
  assert.equal(shortPlan(""), undefined)
  assert.equal(shortPlan(undefined), undefined)
})

test("displayGroupName relabels Google's combined third-party pool", () => {
  assert.equal(displayGroupName("Claude and GPT"), "Third-party")
  assert.equal(displayGroupName("Claude and GPT models"), "Third-party")
  assert.equal(displayGroupName("Gemini"), "Gemini")
  assert.equal(displayGroupName("Gemini 4 Argon"), "Gemini 4 Argon")
})

test("visibleWindows scopes Antigravity to one pool on desktop and keeps all pools on phone", () => {
  const gemini = visibleWindows("antigravity", PAID_AGY, { phone: false, active: true, activeModel: "antigravity:gemini-4-neon" })
  assert.deepEqual(gemini.windows.map((w) => w.key), ["gemini-5h", "gemini-weekly"])
  assert.equal(gemini.subtitle, undefined)
  assert.equal(gemini.windows.every((w) => w.group === undefined), true)

  const thirdParty = visibleWindows("antigravity", PAID_AGY, { phone: false, active: true, activeModel: "antigravity:claude-opus-5-5" })
  assert.deepEqual(thirdParty.windows.map((w) => w.key), ["3p-5h", "3p-weekly"])
  assert.equal(thirdParty.subtitle, "Third-party")

  const argon = visibleWindows("antigravity", PAID_AGY, { phone: false, active: true, activeModel: "antigravity:gemini-4-argon" })
  assert.deepEqual(argon.windows.map((w) => w.key), ["argon-weekly"])
  assert.equal(argon.subtitle, "Argon")

  const inactive = visibleWindows("antigravity", PAID_AGY, { phone: false, active: false })
  assert.deepEqual(inactive.windows.map((w) => w.key), ["gemini-5h", "gemini-weekly"])
  assert.equal(inactive.subtitle, undefined)

  const phone = visibleWindows("antigravity", PAID_AGY, { phone: true, active: true })
  assert.deepEqual(phone.windows.map((w) => [w.key, w.group]), [
    ["gemini-5h", "Gemini"],
    ["gemini-weekly", "Gemini"],
    ["3p-5h", "Third-party"],
    ["3p-weekly", "Third-party"],
    ["argon-weekly", "Gemini 4 Argon"],
  ])

  const free: QuotaWindow[] = [
    { key: "gemini-weekly", label: "Gemini", usedPercent: 25, models: ["gemini-3.8-flash", ""], span: "weekly" },
    { key: "3p-weekly", label: "Claude and GPT", usedPercent: 0, models: ["claude-sonnet-4-6"], span: "weekly" },
  ]
  const free3p = visibleWindows("antigravity", free, { phone: false, active: true, activeModel: "antigravity:claude-sonnet-4-6" })
  assert.equal(free3p.subtitle, "Third-party")
  assert.deepEqual(free3p.windows.map((w) => [w.key, w.label]), [["3p-weekly", "Weekly"]])
})

test("desktop UsageCard puts the harness name before its mark, shows compact plan pills, and dims non-active providers", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(["dispatchPreferencesGet"], { backend: "antigravity", antigravity: { model: "antigravity:gemini-4-neon" }, claude: {}, codex: {} })
  client.setQueryData(["authStatus"], { claude: "authed", codex: "authed", emails: { claude: "colin@pullfrog.com" } })
  client.setQueryData(["antigravityQuota"], { status: "ok", planType: "Google AI Ultra", windows: PAID_AGY })
  client.setQueryData(["quota"], {
    claude: { status: "ok", planType: "max", windows: [{ key: "5h", label: "5h", usedPercent: 34 }, { key: "weekly", label: "Weekly", usedPercent: 61 }] },
    codex: { status: "ok", planType: "pro", windows: [{ key: "5h", label: "5h", usedPercent: 12 }] },
  })
  // Seed lastUsed on the global store? Auth alone shows Antigravity (lead) + folded Claude/Codex; make Claude default?
  // Test with Claude as defaultProvider so both Antigravity (lead) and Claude (inactive) render in `shown`.
  client.setQueryData(["dispatchPreferencesGet"], { backend: "claude", claude: { model: "opus" }, codex: {} })
  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(UsageCard, { phone: false, lead: "antigravity", activeModel: "antigravity:gemini-4-neon", reading: "gemini-5h" }),
    ),
  )
  // Harness name precedes its provider mark, and plan chips hold short names.
  assert.ok(html.indexOf(">Antigravity<") < html.indexOf('aria-label="Antigravity"'), "Antigravity name precedes its mark")
  assert.ok(html.indexOf(">Claude<") < html.indexOf('aria-label="Claude Code"'), "Claude name precedes its mark")
  assert.match(html, /data-quota-plan=""[^>]*>Ultra</)
  assert.match(html, /data-quota-plan=""[^>]*>Max</)
  assert.doesNotMatch(html, /Claude and GPT/i, "Antigravity's third-party pool is omitted on a Gemini chat")

  // Active provider carries data-usage-active; inactive Claude block does not, and its windows stay muted.
  const agyStart = html.indexOf('data-usage-provider="antigravity"')
  const claudeStart = html.indexOf('data-usage-provider="claude"')
  assert.ok(agyStart !== -1 && claudeStart > agyStart, "active Antigravity block renders before inactive Claude")
  const agyBlock = html.slice(agyStart, claudeStart)
  const claudeBlock = html.slice(claudeStart)
  assert.match(agyBlock, /data-usage-active=""/)
  assert.match(agyBlock, /data-quota-window-row="gemini-5h"[^>]*><span class="[^"]*font-medium text-fg[^"]*">5h<\/span>/)
  assert.doesNotMatch(claudeBlock, /data-usage-active=""/)
  assert.doesNotMatch(claudeBlock, /data-quota-window-row="5h"[^>]*><span class="[^"]*text-fg[^"]*">5h<\/span>/, "inactive provider rows do not highlight in full fg")
})

test("the account in use shows its reading even when the helper last called it spent; other spent accounts say so", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(["dispatchPreferencesGet"], { backend: "claude", claude: { model: "opus" }, codex: {} })
  client.setQueryData(["authStatus"], { claude: "authed", codex: "signed-out", emails: { claude: "a@example.com" } })
  // a's limit has reset: the gauge reads 10% used, and the server laid that over a's row, but the helper's
  // held verdict is still "spent".
  client.setQueryData(["quota"], {
    claude: {
      status: "ok",
      account: "a@example.com",
      windows: [{ key: "weekly", label: "Weekly", usedPercent: 10 }],
      helperAccounts: {
        helper: "accounts-helper",
        active: "a",
        accounts: [
          { id: "a", label: "a@example.com", state: "spent", windows: [{ key: "weekly", label: "Weekly", usedPercent: 10 }] },
          { id: "b", label: "b@example.com", state: "spent", windows: [{ key: "weekly", label: "Weekly", usedPercent: 100 }] },
        ],
      },
    },
    codex: { status: "unavailable", windows: [] },
  })
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(UsageCard, { phone: true })))
  const row = (id: string) => html.slice(html.indexOf(`data-helper-account="${id}"`), html.indexOf("</li>", html.indexOf(`data-helper-account="${id}"`)))
  assert.match(row("a"), /title="Account helper: Spent"[^>]*>90%</, "the in-use row reads the gauge's headroom")
  assert.match(row("b"), />Spent</, "another spent account still says so")

  // A gauge reading that names no account (or another one) was not laid over the row, so the helper's
  // word stands: its stored percentage must not hide that the account needs signing in again.
  const quota = client.getQueryData<{ claude: { account?: string; helperAccounts: { accounts: { state: string }[] } } }>(["quota"])!
  quota.claude.account = undefined
  quota.claude.helperAccounts.accounts[0]!.state = "needs-login"
  client.setQueryData(["quota"], { ...quota })
  const unverified = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(UsageCard, { phone: true })))
  const rowA = unverified.slice(unverified.indexOf('data-helper-account="a"'), unverified.indexOf("</li>", unverified.indexOf('data-helper-account="a"')))
  assert.match(rowA, />Needs sign-in</)
})

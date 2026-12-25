import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { QuotaWindow } from "@frizz/shared"
import { UsageCard, accountCells, displayGroupName, shortPlan, visibleWindows } from "./UsageCard.tsx"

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

test("desktop UsageCard puts each harness's mark before its name, shows compact plan pills, and dims non-active providers", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(["dispatchPreferencesGet"], { backend: "antigravity", antigravity: { model: "antigravity:gemini-4-neon" }, claude: {}, codex: {} })
  client.setQueryData(["authStatus"], { claude: "authed", codex: "authed", emails: { claude: "you@example.com" } })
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
  // The mark leads the harness name, and plan chips hold short names.
  for (const [mark, name] of [["Antigravity", "Antigravity"], ["Claude Code", "Claude"]]) {
    const at = html.indexOf(`aria-label="${mark}"`)
    assert.ok(at >= 0 && at < html.indexOf(`>${name}<`), `${name}'s mark is drawn, before its name`)
  }
  assert.match(html, /data-quota-plan=""[^>]*><span>Ultra</)
  assert.match(html, /data-quota-plan=""[^>]*><span>Max</)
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

test("accountCells reads the 5h and weekly windows, folding in a per-model weekly cap only for its own model", () => {
  const windows: QuotaWindow[] = [
    { key: "5h", label: "5h", usedPercent: 8 },
    { key: "weekly", label: "Weekly", usedPercent: 2 },
    { key: "weekly-fable", label: "Weekly (Fable)", usedPercent: 60 },
  ]
  assert.deepEqual(Object.fromEntries(Object.entries(accountCells(windows, undefined)).map(([k, w]) => [k, w.key])), { "5h": "5h", weekly: "weekly" })
  assert.equal(accountCells(windows, "fable").weekly?.key, "weekly-fable", "the tighter Fable cap binds a Fable box")
  assert.equal(accountCells(windows, "opus").weekly?.key, "weekly", "and nothing else")
  // A scoped cap that also names its span is still one model's: a spent Fable cap leaves Weekly at the general cap.
  const spanned: QuotaWindow[] = [
    { key: "weekly", label: "Weekly", usedPercent: 20 },
    { key: "weekly-fable", label: "Weekly (Fable)", usedPercent: 100, span: "weekly" },
  ]
  assert.equal(accountCells(spanned, undefined).weekly?.key, "weekly", "Settings reads the general cap")
  assert.equal(accountCells(spanned, "opus").weekly?.key, "weekly", "so does an Opus box")
  assert.equal(accountCells(spanned, "fable").weekly?.key, "weekly-fable", "and a Fable box the Fable cap")
})

test("the desktop account list shows 5h and weekly side by side, and a reading whatever state the helper gives", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(["dispatchPreferencesGet"], { backend: "claude", claude: { model: "opus" }, codex: {} })
  client.setQueryData(["authStatus"], { claude: "authed", codex: "signed-out", emails: { claude: "c@example.com" } })
  const win = (h5: number, wk: number): QuotaWindow[] => [{ key: "5h", label: "5h", usedPercent: h5 }, { key: "weekly", label: "Weekly", usedPercent: wk }]
  client.setQueryData(["quota"], {
    claude: {
      status: "ok",
      windows: win(8, 82),
      helperAccounts: {
        helper: "accounts-helper",
        active: "c",
        accounts: [
          // A helper's `spent` or `reserved` never replaces a reading.
          { id: "a", label: "a@example.com", state: "spent", windows: win(0, 100) },
          // Spent with no reading that says so: the helper's word, across both columns.
          { id: "b", label: "b@example.com", state: "spent", windows: [] },
          { id: "f", label: "f@example.com", state: "reserved", windows: win(10, 95) },
          { id: "g", label: "g@example.com", state: "reserved", windows: [] },
          // Weekly at 18% and below the 5h: the weekly binds this one.
          { id: "c", label: "c@example.com", state: "ok", windows: win(8, 82) },
          { id: "d", label: "d@example.com", state: "ok", windows: [{ key: "5h", label: "5h", usedPercent: 40 }] },
          // An Opus cap tighter than the general weekly, with Opus the model new threads start on.
          { id: "e", label: "e@example.com", state: "ok", windows: [...win(10, 20), { key: "weekly-opus", label: "Weekly (Opus)", usedPercent: 90 }] },
        ],
      },
    },
    codex: { status: "unavailable", windows: [] },
  })
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(UsageCard, { phone: false, lead: "claude" })))
  assert.doesNotMatch(html, /data-quota-window-row=/, "the list replaces the gauge's rows for the account in use")
  assert.doesNotMatch(html, /data-quota-account=/, "and its tick replaces the address line")
  const row = (id: string) => html.slice(html.indexOf(`data-helper-account="${id}"`), html.indexOf("</li>", html.indexOf(`data-helper-account="${id}"`)))
  const cell = (id: string, span: string) => {
    const r = row(id)
    const at = r.indexOf(`data-helper-cell="${span}"`)
    return at < 0 ? "" : r.slice(at, r.indexOf("</span>", at))
  }
  assert.match(html, /data-helper-column="5h"[^>]*>5h</)
  assert.match(html, /data-helper-column="weekly"[^>]*>Weekly</)
  assert.match(cell("a", "weekly"), /text-danger[^>]*><span>0%/, "a spent weekly reads 0% in red")
  assert.match(cell("a", "5h"), />100%/)
  assert.doesNotMatch(row("a"), />Spent</)
  assert.match(row("b"), />Spent</)
  assert.match(cell("f", "weekly"), /text-danger[^>]*><span>5%/, "a helper keeping its last 5% back still reads 5%")
  assert.match(cell("f", "5h"), />90%/)
  assert.doesNotMatch(row("f") + row("g"), /reserved/i, "and the card never says so")
  assert.match(cell("g", "weekly"), />—$/)
  assert.match(cell("c", "weekly"), /data-binding="true"[^>]*text-attention[^>]*><span>18%/, "the low weekly binds and warns")
  assert.match(cell("c", "5h"), /class="[^"]*text-muted[^"]*"[^>]*><span>92%/, "the 5h it outlasts is muted")
  assert.match(cell("d", "5h"), /data-binding="true"[^>]*text-fg[ "][^>]*><span>60%/)
  assert.match(cell("d", "weekly"), />—$/, "a window the account does not report is a dash")
  assert.match(cell("e", "weekly"), />10%$/, "with no prompt box, the default model's cap scopes Weekly")
})

test("an empty gauge after a switch still lists the helper's accounts, each on its own readings", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(["dispatchPreferencesGet"], { backend: "claude", claude: { model: "opus" }, codex: {} })
  client.setQueryData(["authStatus"], { claude: "authed", codex: "signed-out", emails: { claude: "b@example.com" } })
  // The helper switched to b, which has no reading yet: the gauge is empty, the list is not.
  client.setQueryData(["quota"], {
    claude: {
      status: "unavailable",
      windows: [],
      helperAccounts: {
        helper: "accounts-helper",
        active: "b",
        accounts: [
          { id: "a", label: "a@example.com", state: "spent", windows: [{ key: "weekly", label: "Weekly", usedPercent: 100 }] },
          { id: "b", label: "b@example.com", state: "ok", windows: [] },
          { id: "c", label: "c@example.com", state: "ok", windows: [{ key: "5h", label: "5h", usedPercent: 38 }] },
          { id: "d", label: "d@example.com", state: "needs-login", windows: [{ key: "5h", label: "5h", usedPercent: 7 }] },
        ],
      },
    },
    codex: { status: "unavailable", windows: [] },
  })
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(UsageCard, { phone: true })))
  const row = (id: string) => html.slice(html.indexOf(`data-helper-account="${id}"`), html.indexOf("</li>", html.indexOf(`data-helper-account="${id}"`)))
  assert.match(html, /data-helper-accounts="accounts-helper"/, "the list is drawn")
  assert.match(row("a"), /data-helper-cell="weekly".*data-quota-trail="".*text-danger[^>]*>0%</, "another account's spent window still has a meter")
  assert.match(row("b"), /aria-current="true"/, "the account in use is marked")
  assert.doesNotMatch(row("b"), /%<|data-quota-trail/, "and shows no percentage or meter, having no reading")
  assert.match(row("c"), />62%</, "an account with a reading shows it")
  assert.match(row("d"), />Needs sign-in</)
  assert.doesNotMatch(row("d"), /data-quota-trail/, "a stale reading cannot masquerade as usable quota")
})

test("each remaining percentage counts down its own window, regardless of which binds", () => {
  // 30s past each mark, so the clock the card reads (liveClock, taken when it loaded) floors to the whole unit.
  const at = (seconds: number) => Math.floor(Date.now() / 1000) + seconds + 30
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(["dispatchPreferencesGet"], { backend: "claude", claude: { model: "opus" }, codex: {} })
  client.setQueryData(["authStatus"], { claude: "authed", codex: "signed-out", emails: { claude: "d@example.com" } })
  client.setQueryData(["quota"], {
    claude: {
      status: "unavailable",
      windows: [],
      helperAccounts: {
        helper: "accounts-helper",
        active: "d",
        accounts: [
          // Spent on its weekly, but the 5h keeps its own countdown.
          { id: "a", label: "a@example.com", state: "spent", windows: [{ key: "5h", label: "5h", usedPercent: 60, resetsAt: at(3 * 3600) }, { key: "weekly", label: "Weekly", usedPercent: 100, resetsAt: at(29 * 3600) }] },
          // A low weekly binds over a healthy 5h.
          { id: "b", label: "b@example.com", state: "ok", windows: [{ key: "5h", label: "5h", usedPercent: 10, resetsAt: at(2 * 3600) }, { key: "weekly", label: "Weekly", usedPercent: 80, resetsAt: at(4 * 86400) }] },
          { id: "c", label: "c@example.com", state: "ok", windows: [] },
          { id: "d", label: "d@example.com", state: "ok", windows: [{ key: "5h", label: "5h", usedPercent: 50, resetsAt: at(45 * 60) }, { key: "weekly", label: "Weekly", usedPercent: 10, resetsAt: at(6 * 86400) }, { key: "weekly-opus", label: "Weekly (Opus)", usedPercent: 20, resetsAt: at(2 * 86400) }] },
          { id: "e", label: "e@example.com", state: "ok", windows: [{ key: "5h", label: "5h", usedPercent: 50 }, { key: "weekly", label: "Weekly", usedPercent: 40, resetsAt: at(-3600) }] },
        ],
      },
    },
    codex: { status: "unavailable", windows: [] },
  })
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(UsageCard, { phone: true })))
  const readings = (id: string) => {
    const start = html.indexOf(`data-helper-account="${id}"`)
    const row = html.slice(start, html.indexOf("</li>", start))
    return row.split("data-helper-cell=").slice(1).map((cell) =>
      Array.from(cell.matchAll(/>(\d+%)<| resets in <\/span>([^<>]+)</g), (match) => match[1] ?? match[2]).join(" "))
  }
  assert.doesNotMatch(html, /data-helper-column="resets"/)
  assert.deepEqual(readings("a"), ["40% 3h", "0% 1d 5h"])
  assert.deepEqual(readings("b"), ["90% 2h", "20% 4d"])
  assert.deepEqual(readings("c"), ["", ""])
  assert.deepEqual(readings("d"), ["50% 45m", "80% 2d"], "the tighter model cap supplies both numbers")
  assert.deepEqual(readings("e"), ["50%", "60%"], "no countdown for a missing or expired reset")
})

test("an account the helper says has no cap on a window says so in place of the dash, and a reading of it wins", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(["dispatchPreferencesGet"], { backend: "claude", claude: { model: "opus" }, codex: {} })
  client.setQueryData(["authStatus"], { claude: "authed", codex: "signed-out", emails: { claude: "a@example.com" } })
  client.setQueryData(["quota"], {
    claude: {
      status: "unavailable",
      windows: [],
      helperAccounts: {
        helper: "accounts-helper",
        active: "a",
        accounts: [
          // No account reads a 5h window, so only a's marker keeps that column standing.
          { id: "a", label: "a@example.com", state: "ok", unlimited: ["5h"], windows: [{ key: "weekly", label: "Weekly", usedPercent: 30 }] },
          { id: "b", label: "b@example.com", state: "ok", windows: [{ key: "weekly", label: "Weekly", usedPercent: 50 }] },
          { id: "c", label: "c@example.com", state: "ok", unlimited: ["weekly"], windows: [{ key: "weekly", label: "Weekly", usedPercent: 25 }] },
        ],
      },
    },
    codex: { status: "unavailable", windows: [] },
  })
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(UsageCard, { phone: true })))
  const cell = (id: string, span: string) => {
    const r = html.slice(html.indexOf(`data-helper-account="${id}"`), html.indexOf("</li>", html.indexOf(`data-helper-account="${id}"`)))
    return r.split("data-helper-cell=").find((part) => part.startsWith(`"${span}"`)) ?? ""
  }
  assert.match(html, /data-helper-cell="5h"/, "an unlimited marker keeps its window")
  assert.match(cell("a", "5h"), /data-unlimited/, "no cap, no window: marked unlimited")
  assert.doesNotMatch(cell("a", "5h"), /%|—|data-quota-trail/)
  assert.match(cell("b", "5h"), />—</, "no marker, no window: still the dash")
  assert.doesNotMatch(cell("b", "5h"), /data-quota-trail/)
  assert.doesNotMatch(cell("c", "weekly"), /data-unlimited/, "a window of that span wins over the marker")
  assert.match(cell("c", "weekly"), /data-quota-trail=""[^>]*width:75%.*>75%</)
})

test("the plan's renewal is the account in use's own, and only while it is still ahead", () => {
  const renewal = (active: string) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const inDays = (days: number) => Math.round(Date.now() / 1000) + days * 86400
    client.setQueryData(["dispatchPreferencesGet"], { backend: "claude", claude: {}, codex: {} })
    client.setQueryData(["authStatus"], { claude: "authed", codex: "signed-out", emails: { claude: "a@example.com" } })
    client.setQueryData(["quota"], {
      claude: {
        status: "ok",
        planType: "max",
        windows: [],
        helperAccounts: {
          helper: "accounts-helper",
          active,
          accounts: [
            { id: "ahead", label: "a@example.com", state: "ok", renewsAt: inDays(40), windows: [] },
            { id: "past", label: "b@example.com", state: "ok", renewsAt: inDays(-1), windows: [] },
            { id: "unknown", label: "c@example.com", state: "ok", windows: [] },
          ],
        },
      },
      codex: { status: "unavailable", windows: [] },
    })
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(UsageCard, { phone: true })))
    return { shown: /data-plan-renews=""[^>]*>([^<]*(?:<!-- -->[^<]*)*)</.exec(html)?.[1], date: new Date(inDays(40) * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" }) }
  }
  const ahead = renewal("ahead")
  assert.ok(ahead.shown?.includes(ahead.date), `the date it renews: ${ahead.shown}`)
  assert.equal(renewal("past").shown, undefined, "a date already past is a stale answer")
  assert.equal(renewal("unknown").shown, undefined, "another account's date is not this plan's")
})

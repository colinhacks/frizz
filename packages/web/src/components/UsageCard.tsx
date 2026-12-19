import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Check, ChevronRight, Loader2 } from "lucide-react"
import { antigravityModelId, type AccountList, type HelperAccount, type OpencodeUsage, type ProviderAuth, type ProviderQuota, type QuotaWindow } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useBoardThreads } from "../hooks.ts"
import { gaugeWindow, modelFamily, quotaTone, scopedElsewhere, windowsMetering } from "../lib/quotaGauge.ts"
import { LEVEL_FILL, LEVEL_TEXT } from "../lib/levelTone.ts"
import { relativeAge } from "../lib/activityTime.ts"
import { useGlide } from "../lib/glide.ts"
import { formatFixedDuration } from "../lib/durationLabels.ts"
import { useNowMs } from "../lib/liveClock.ts"
import {
  antigravityQuery, authQuery, lastUsedIn, mergeUse, opencodeQuery, quotaQuery, rememberUse, usageProviderOf, usageProviders,
  USAGE_LABEL, type UsageProvider,
} from "../lib/usage.ts"
import { ProviderLogo } from "./ProviderMark.tsx"

// THE USAGE CARD: what each provider the user works with has left, one block per provider. The phone's
// Settings draws it as its Usage group and the desktop's usage gauge opens it as its panel, so the two read the
// same numbers the same way. Which providers it shows, and how it opens at its full height before a reading
// lands, is lib/usage.ts.
//
// Each block leads with the harness's mark and then its name, with the short plan name ("Ultra", "Max",
// "Pro") tucked into a subtle pill in the upper right. Each window is one aligned tabular row —
// label, inline micro-bar, remaining percent, time until reset — so every column lines up vertically and the
// active chat's provider carries clear visual priority over inactive providers below it. The bar and the
// number turn amber when a window runs low and red when it is nearly empty (lib/quotaGauge.ts HEALTHY_MIN).
// OpenCode reports no limits, so its block is a bill: today's cost and tokens (backend/opencode-usage.ts).
//
// Every line is one line: a label that does not fit truncates rather than wrapping, so a fresh reading
// can only change text, never the card's height.

/** The surface's scale: the phone's Settings rows, or the desktop panel's 11px. */
interface Scale {
  block: string
  inactiveBlock: string
  head: string
  sub: string
  plan: string
  row: string
  reset: string
  grid: string
  gap: string
  note: string
  more: string
  /** Always draw the freshness line, saying when the reading was checked when the server has no note (see
   *  LimitsBlock). */
  reserveNote: boolean
}

const PHONE: Scale = {
  block: "px-[14px] pb-3.5 pt-3",
  inactiveBlock: "px-[14px] pb-3.5 pt-3",
  head: "min-h-[21px] text-[15.5px] leading-[21px]",
  sub: "text-[13px] leading-[17px]",
  plan: "h-[20px] px-2 pb-0.5 text-[11px]",
  row: "text-[13.5px] leading-[18px]",
  reset: "text-[12.5px] leading-[18px]",
  grid: "grid-cols-[minmax(52px,max-content)_minmax(48px,1fr)_40px_54px] gap-x-2.5 gap-y-2.5",
  gap: "gap-2.5",
  note: "text-[12.5px] leading-[17px]",
  more: "px-[14px] py-3 text-[14px] leading-[19px]",
  reserveNote: true,
}

const DESKTOP: Scale = {
  block: "px-3 pb-[11px] pt-2.5",
  inactiveBlock: "px-3 pb-2.5 pt-[9px]",
  head: "min-h-[17px] text-[12px] leading-[17px]",
  sub: "text-[10.5px] leading-[15px]",
  plan: "h-[17px] px-1.5 pb-0.5 text-[10px]",
  row: "text-[11px] leading-[15px]",
  reset: "text-[10.5px] leading-[15px]",
  grid: "grid-cols-[minmax(44px,max-content)_minmax(40px,1fr)_34px_46px] gap-x-2 gap-y-1.5",
  gap: "gap-1.5",
  note: "text-[11px] leading-[15px]",
  more: "px-3 py-2 text-[11px] leading-[15px]",
  reserveNote: false,
}

const POLL_MS = 30_000

/** The fold's motion: the phone sheet's curve, at the length of its quicker moves. */
const FOLD_MOTION = "duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"

export function UsageCard({ phone, lead, activeModel, reading, rechecking }: {
  phone: boolean
  /** Drawn first: the desktop panel's own provider. */
  lead?: UsageProvider
  /** Selected model slug on the desktop prompt box, used to scope Antigravity's pool. */
  activeModel?: string
  /** The window the desktop gauge is reading, drawn in full foreground. */
  reading?: string
  /** A forced recheck of this provider is running. */
  rechecking?: UsageProvider
}) {
  const scale = phone ? PHONE : DESKTOP
  const threads = useBoardThreads()
  const seen = useMemo(() => lastUsedIn(threads), [threads])
  const lastUsed = useMemo(() => mergeUse(seen), [seen])
  useEffect(() => rememberUse(seen), [seen])
  const preferences = useQuery({ queryKey: ["dispatchPreferencesGet"], queryFn: () => rpc.dispatchPreferencesGet() })
  const prefs = preferences.data
  const defaultProvider = prefs ? usageProviderOf(prefs.backend, prefs.backend === "acp" ? prefs.acp?.model : undefined) : undefined
  const auth = useQuery({ ...authQuery(), staleTime: 30_000 })
  const { shown, folded } = usageProviders({ lastUsed, defaultProvider, auth: auth.data, lead, now: Date.now() })
  const [open, setOpen] = useState(false)
  // The folded blocks mount on the first open and stay, so closing can animate as opening does.
  const [unfolded, setUnfolded] = useState(false)
  const drawn = open ? [...shown, ...folded] : shown

  const wants = (p: UsageProvider) => drawn.includes(p)
  const quota = useQuery({ ...quotaQuery(), refetchInterval: POLL_MS, staleTime: 10_000, enabled: wants("claude") || wants("codex") })
  const antigravity = useQuery({ ...antigravityQuery(), refetchInterval: 60_000, staleTime: 30_000, enabled: wants("antigravity") })
  const opencode = useQuery({ ...opencodeQuery(), refetchInterval: POLL_MS, staleTime: 10_000, enabled: wants("opencode") })

  const block = (p: UsageProvider) => {
    const fetching = rechecking === p
    const inactive = lead !== undefined && p !== lead
    if (p === "opencode") return <SpendBlock key={p} usage={opencode.data} inactive={inactive} fetching={fetching} scale={scale} />
    const signedIn: ProviderAuth | undefined = p === "antigravity" ? undefined : auth.data?.[p]
    return (
      <LimitsBlock
        key={p}
        provider={p}
        phone={phone}
        quota={p === "antigravity" ? antigravity.data : quota.data?.[p]}
        checkedAt={p === "antigravity" ? antigravity.dataUpdatedAt : quota.dataUpdatedAt}
        signedIn={signedIn}
        email={p === "antigravity" ? undefined : auth.data?.emails?.[p]}
        inactive={inactive}
        activeModel={p === lead ? activeModel : undefined}
        defaultModel={p === "claude" || p === "codex" ? prefs?.[p]?.model : undefined}
        reading={p === lead ? reading : undefined}
        highlightReading={lead !== undefined}
        fetching={fetching}
        scale={scale}
      />
    )
  }

  return (
    <>
      {shown.map(block)}
      {folded.length > 0 && (
        <button
          type="button"
          data-usage-more=""
          aria-expanded={open}
          onClick={() => {
            setUnfolded(true)
            setOpen((o) => !o)
          }}
          className={`flex w-full items-center gap-1 text-left text-muted hover:text-fg ${scale.more}`}
        >
          <span className="min-w-0 truncate">Also signed in: {folded.map((p) => USAGE_LABEL[p]).join(", ")}</span>
          {/* Pulled in past its box's empty sides: the ink sits 6.5px after "Codex" on the phone, the snooze
              picker's own distance, and 5px at the panel's 11px (measured 10 and 8.5 at a plain gap-1). */}
          <ChevronRight size={phone ? 16 : 12} aria-hidden className={`-ml-[3.5px] shrink-0 transition-transform ${FOLD_MOTION} ${open ? "rotate-90" : ""}`} />
        </button>
      )}
      {/* THE FOLD OPENS AND CLOSES, rather than appearing (2026-12-01): its blocks snapped in and out and
          moved everything under them in one frame. Rows 0fr → 1fr is the block's own height, whatever it
          holds, with nothing to measure. The rule above each block is the block's own, inside the clip, so a
          closed fold draws no second line under the button; the card's rule between its children is
          switched off for the fold itself. */}
      {folded.length > 0 && (
        <div
          data-usage-folded={open ? "open" : "closed"}
          inert={!open}
          className={`grid !border-t-0 transition-[grid-template-rows,opacity] ${FOLD_MOTION} ${open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
        >
          <div className="min-h-0 overflow-hidden [&>*]:border-t [&>*]:border-border">{unfolded && folded.map(block)}</div>
        </div>
      )}
    </>
  )
}

// The logo's 18px slot and the 3px it keeps past the head's 5px gap: the name starts 26px in, and so does
// the line under it (the phone's account address), so the two read as one label beside the logo.
const LOGO_SLOT = "w-[18px] mr-[3px]"
const UNDER_NAME = "pl-[26px]"

function BlockHead({ provider, plan, subtitle, email, inactive, fetching, scale }: {
  provider: UsageProvider
  plan?: string
  subtitle?: string
  email?: string
  inactive: boolean
  fetching: boolean
  scale: Scale
}) {
  return (
    <div className={`flex items-center justify-between gap-2 ${scale.head}`} title={email}>
      <span className="inline-flex min-w-0 items-baseline gap-[5px]">
        {/* THE LOGO LEADS THE NAME, as the icon leads every other Settings row. The logos are 16 to 18px wide,
            so each is centered in one 18px slot (LOGO_SLOT) and the names still share a left edge.
            ON THE NAME'S CAP BAND, at either scale (2026-12-01): the slot is exactly that band, one cap tall on
            the baseline, and the logo is centered on it. It overhangs the slot rather than filling it, so a
            logo taller than the desktop's 17px line never makes the header taller. */}
        <span className={`relative h-[1cap] ${LOGO_SLOT} shrink-0 ${inactive ? "opacity-65" : ""}`}>
          <ProviderLogo provider={provider} className="absolute left-1/2 top-1/2 -translate-1/2" />
        </span>
        <span className={`truncate font-medium ${inactive ? "text-fg/65" : "text-fg"}`}>{USAGE_LABEL[provider]}</span>
        {subtitle && <span className={`min-w-0 truncate text-muted ${scale.sub}`}>· {subtitle}</span>}
        {fetching && <Loader2 size={11} className="shrink-0 self-center animate-spin text-muted" aria-label="Rechecking" />}
      </span>
      {plan && (
        <span
          data-quota-plan=""
          className={`inline-flex shrink-0 items-center rounded-full border font-medium leading-none ${scale.plan} ${
            inactive
              ? "border-fg/[0.07] bg-fg/[0.04] text-muted"
              : "border-fg/[0.09] bg-fg/[0.08] text-fg/80"
          }`}
        >
          {plan}
        </span>
      )}
    </div>
  )
}

function LimitsBlock({ provider, phone, quota, checkedAt, signedIn, email, inactive, activeModel, defaultModel, reading, highlightReading, fetching, scale }: {
  provider: UsageProvider
  phone: boolean
  quota: ProviderQuota | undefined
  /** When this reading was read: now for a fresh one, the kept one's own time for a reading the device kept. */
  checkedAt: number
  signedIn: ProviderAuth | undefined
  email: string | undefined
  inactive: boolean
  activeModel: string | undefined
  /** The model new threads start on, which scopes the account list's Weekly column where no prompt box does. */
  defaultModel: string | undefined
  reading: string | undefined
  /** Desktop mode: only the single active gauge window takes full foreground. Phone highlights all equally. */
  highlightReading: boolean
  fetching: boolean
  scale: Scale
}) {
  // A signed-out account has no plan: the reading the plan came from is the last account's.
  const plan = quota?.planType && signedIn !== "signed-out" ? shortPlan(quota.planType) : undefined
  const scoped = quota?.status === "ok" && quota.windows.length > 0
    ? visibleWindows(provider, quota.windows, { phone, active: !inactive, activeModel })
    : undefined
  // ONE LIST WHEN A HELPER LISTS ACCOUNTS (2026-12-13): the account in use is a row like the others, marked
  // with the tick, rather than the gauge's bars above a list of the rest (maintainer).
  // The Weekly column takes the cap binding the model in the prompt box, or the one new threads start on.
  const accounts = signedIn !== "signed-out" && quota?.helperAccounts && quota.helperAccounts.accounts.length > 0 ? quota.helperAccounts : undefined
  let body
  if (signedIn === "signed-out") body = <p className={`m-0 text-muted ${scale.note}`}>Signed out</p>
  else if (!quota) body = <Placeholder rows={2} note={scale.reserveNote} scale={scale} />
  else if (accounts) {
    body = (
      <>
        <AccountsBlock list={accounts} family={modelFamily(provider, activeModel ?? defaultModel)} scale={scale} />
        {(quota.detail || scale.reserveNote) && (
          <ul className={`m-0 mt-1.5 grid list-none p-0 ${scale.grid}`}>
            {quota.detail
              ? <li data-quota-detail="" className={`col-span-4 truncate text-muted ${scale.note}`} title={quota.detail}>{quota.detail}</li>
              : <CheckedLine at={checkedAt} scale={scale} />}
          </ul>
        )}
      </>
    )
  }
  else if (!scoped || scoped.windows.length === 0) body = <p className={`m-0 truncate text-muted ${scale.note}`} title={quota.detail}>{quota.detail ?? "No reading yet"}</p>
  else {
    body = (
      <ul className={`m-0 grid list-none p-0 ${scale.grid}`}>
        {scoped.windows.map((w, i) => {
          // Phone Settings shows every Antigravity pool; the desktop popover scopes to one pool so no group
          // subheading interrupts the tabular columns.
          const heads = w.group !== undefined && w.group !== scoped.windows[i - 1]?.group
          const current = highlightReading ? (!inactive && w.key === reading) : true
          return (
            <Fragment key={w.key}>
              {heads && <li data-quota-group={w.group} className={`col-span-4 petite-caps -mb-1 font-medium text-muted ${scale.row}`}>{w.group}</li>}
              <WindowRow window={w} account={`${provider}:${email ?? ""}`} current={current} emphasized={highlightReading && current} inactive={inactive} scale={scale} />
            </Fragment>
          )
        })}
        {/* HOW FRESH THIS READING IS. The server's own note comes first ("Could not refresh · last updated 12m
            ago", "From the last local session — sign-in state unconfirmed"): after an account switch it is the
            only sign that the numbers above may be someone else's. It comes and goes as readings land: a server
            cache that sat idle answers "Refreshing · last updated 12m ago" once, and the next poll drops it. So
            the phone always draws the line, and says when the reading was checked when there is no note, which
            also tells a kept reading from hours ago from a fresh one, and Settings never moves. The desktop
            panel draws the note alone: a hover panel growing by a line is not the page moving. */}
        {quota.detail
          ? <li data-quota-detail="" className={`col-span-4 truncate text-muted ${scale.note}`} title={quota.detail}>{quota.detail}</li>
          : scale.reserveNote && <CheckedLine at={checkedAt} scale={scale} />}
      </ul>
    )
  }
  return (
    <div data-usage-provider={provider} data-usage-active={inactive ? undefined : ""} className={inactive ? scale.inactiveBlock : scale.block}>
      <BlockHead provider={provider} plan={plan} subtitle={scoped?.subtitle} email={signedIn !== "signed-out" ? email : undefined} inactive={inactive} fetching={fetching} scale={scale} />
      {/* Phone Settings has no hover tooltip, so the signed-in account stays visible there; desktop carries
          it on the header's title to keep the hover popover scannable. An account list says it with its tick. */}
      {phone && email && signedIn !== "signed-out" && !accounts && <div data-quota-account="" className={`truncate text-muted select-text ${UNDER_NAME} ${scale.note}`} title={email}>{email}</div>}
      <div className="mt-2">{body}</div>
    </div>
  )
}

// What an account the helper cannot hand over to says instead of a percentage.
const ACCOUNT_STATE_WORDS: Record<Exclude<HelperAccount["state"], "ok">, string> = {
  spent: "Spent",
  reserved: "Reserved",
  "needs-login": "Needs sign-in",
  error: "Unreadable",
}

/** The columns the account list reads every account on, in this order. */
const ACCOUNT_COLUMNS = [{ span: "5h", label: "5h" }, { span: "weekly", label: "Weekly" }] as const
type AccountSpan = (typeof ACCOUNT_COLUMNS)[number]["span"]

/**
 * One account's reading in each column: the tightest window of that span. Weekly takes the general cap and
 * a per-model weekly cap only when it binds `family`, the model new threads start on (`weekly-opus` while that
 * is Opus), by the gauge's own test (lib/quotaGauge.ts scopedElsewhere). Where no prompt box names one, as in
 * the phone's Settings, the model new threads start on stands in; with neither, it is the general cap alone.
 */
export function accountCells(windows: readonly QuotaWindow[], family: string | undefined): Partial<Record<AccountSpan, QuotaWindow>> {
  const cells: Partial<Record<AccountSpan, QuotaWindow>> = {}
  for (const w of windows) {
    const span = w.span ?? w.key
    // The key says a weekly cap is one model's (`weekly-fable`) whatever its span says, so the scope is read first:
    // a spent Fable cap must not read 0% under Weekly on an Opus box or in Settings.
    const scoped = w.key.startsWith("weekly-")
    const column: AccountSpan | undefined = span === "5h"
      ? "5h"
      : scoped
        ? scopedElsewhere(w.key, family) ? undefined : "weekly"
        : span === "weekly" ? "weekly" : undefined
    if (!column) continue
    const held = cells[column]
    if (!held || w.usedPercent > held.usedPercent) cells[column] = w
  }
  return cells
}

/**
 * THE ACCOUNT HELPER'S ACCOUNTS (docs/account-helper.md): every account the operator's helper can sign this
 * provider in as, read on BOTH its 5h and its weekly window, side by side, so the list answers "which account
 * has the most left" without hiding either. In each row the window that would stop that account first, by the
 * gauge's own rule, is in full foreground and the other is muted, so the rule is shown, not applied unseen.
 * The heading named ONE window until 2026-12-06, the one the gauge would pick: it flipped from 5h to Weekly
 * when a weekly cap fell to 25%, with nothing on screen saying why, and the other window could not be read.
 * The one in use is in full foreground with a tick in the last column, and the helper's reason for an account
 * it cannot use rides the address's title.
 *
 * RESETS (2026-12-13): a column after the windows says how long until each account's bright window, the one
 * that stops it first, resets: `45m`, `2d 5h`. Until then a reset was only in a cell's tooltip, which a phone
 * never shows, so "when is this spent account back?" had no answer there. It is a countdown in the house
 * grammar, not a clock time or a weekday (maintainer); the clock time rides the cell's title. One column, not a reset under every number: those drafts
 * read as too busy, and the popover widens to make room instead.
 *
 * It is the provider's whole body since the same day: the gauge's bars for the account in use no longer sit
 * above it (LimitsBlock).
 */
function AccountsBlock({ list, family, scale }: { list: AccountList; family: string | undefined; scale: Scale }) {
  const now = useNowMs()
  const read = list.accounts.map((account) => accountCells(account.windows, family))
  // A column no account reports is left out (a provider with no weekly cap); with none reported yet, both stay,
  // each row a dash, so the list keeps its shape until the first reading lands. An account the helper says has
  // no cap on a span reports that column too: "no limit" is a reading.
  const reported = ACCOUNT_COLUMNS.filter((c) => read.some((cells) => cells[c.span]) || list.accounts.some((a) => a.unlimited?.includes(c.span)))
  const columns = reported.length > 0 ? reported : ACCOUNT_COLUMNS
  const span = columns.length + 3
  // The address, one column per window, the resets, the tick: shared by the heading and every row through subgrid, so each
  // reading lines up under its label and a long address truncates at the first reading's column.
  // Each reading column is as wide as its widest entry, no wider: a fixed minimum took the width from the address
  // column, and at 320px a phone truncated addresses that fit beside one reading.
  const grid = { gridTemplateColumns: `minmax(0,1fr) repeat(${columns.length + 1}, max-content) 0.75em` }
  const all = { gridColumn: `span ${span}` }
  return (
    <div data-helper-accounts={list.helper} className={`grid gap-x-1.5 ${scale.row}`} style={grid}>
      {/* The tick has a column of its own at the far right (2026-12-04) rather than trailing each address at a
          different place, or indenting every address past the heading. The container carries the row's type
          size so `em` here is the row's. */}
      {/* All headings in one style, and not small capitals: the column labels are duration readings, and `5h` in
          small capitals renders "5H", off the house grammar. */}
      <div className="mb-1 grid grid-cols-subgrid items-baseline font-medium text-muted" style={all}>
        <span>Accounts</span>
        {columns.map((c) => <span key={c.span} data-helper-column={c.span} className="justify-self-end whitespace-nowrap pl-1.5">{c.label}</span>)}
        <span data-helper-column="resets" className="justify-self-end whitespace-nowrap pl-3">Resets</span>
      </div>
      <ul className={`m-0 grid list-none grid-cols-subgrid p-0 ${scale.gap === "gap-1.5" ? "gap-y-1" : "gap-y-1.5"}`} style={all}>
        {list.accounts.map((account, i) => {
          const active = account.id === list.active
          const cells = read[i]!
          const binding = gaugeWindow(Object.values(cells), family)
          const left = (span: AccountSpan) => cells[span] && clampPct(100 - cells[span]!.usedPercent)
          // A spent account shows its numbers when they say which window ran out, the one at 0% in red, so it
          // reads whether it is back in hours or at the week's reset. With no such reading, the helper's word.
          const numbers = account.state === "ok" || (account.state === "spent" && columns.some((c) => left(c.span) === 0))
          return (
            <li key={account.id} data-helper-account={account.id} aria-current={active || undefined} className="grid grid-cols-subgrid items-baseline" style={all}>
              <span className={`min-w-0 truncate select-text ${active ? "text-fg" : "text-muted"}`} title={account.detail ? `${account.label} — ${account.detail}` : account.label}>{account.label}</span>
              {numbers
                ? columns.map((c) => {
                  const w = cells[c.span]
                  const pct = left(c.span)
                  // A plan with no cap on this span (some Claude plans have no 5h limit) says so in place of the
                  // dash, which means only that no reading came. A window of that span, if one came, wins.
                  // Capitalized like the state words that share these columns ("Spent", "Needs sign-in").
                  if (!w && account.unlimited?.includes(c.span)) return <span key={c.span} data-helper-cell={c.span} data-unlimited className="justify-self-end whitespace-nowrap pl-1.5 text-muted" title={`No ${c.label.toLowerCase()} limit on this account`}>No limit</span>
                  if (!w || pct === undefined) return <span key={c.span} data-helper-cell={c.span} className="justify-self-end pl-1.5 text-muted" title={`No ${c.label.toLowerCase()} reading for this account`}>—</span>
                  // The binding window in FULL foreground: at fg/80 it sat 12 levels from the muted one in light
                  // (rgb 84 against 96, 2026-12-07), so the emphasis that carries the gauge's rule did not read.
                  const level = quotaTone(pct)
                  const tone = level ? LEVEL_TEXT[level] : w === binding ? "text-fg" : "text-muted"
                  const reset = resetText(w)
                  return (
                    <span key={c.span} data-helper-cell={c.span} data-binding={w === binding || undefined} className={`justify-self-end whitespace-nowrap pl-1.5 tabular-nums ${tone}`} title={`${w.label}: ${pct}% left${reset ? `, resets ${reset}` : ""}`}>
                      {pct}%
                    </span>
                  )
                })
                : (
                  <span className="justify-self-end whitespace-nowrap pl-1.5" style={{ gridColumn: `span ${columns.length}` }}>
                    <span className={account.state === "needs-login" || account.state === "error" ? "text-danger" : "text-muted"}>{ACCOUNT_STATE_WORDS[account.state as Exclude<HelperAccount["state"], "ok">]}</span>
                  </span>
                )}
              {(() => {
                // Only beside numbers: an account with nothing read has no window to count down.
                const until = numbers && binding ? resetIn(binding, now) : ""
                const at = until && binding ? resetText(binding) : null
                return (
                  <span data-helper-reset="" className="justify-self-end whitespace-nowrap pl-3 tabular-nums text-muted" title={at ? `${binding!.label} resets ${at}` : undefined}>
                    {until}
                  </span>
                )
              })()}
              {/* lucide's check paints x 3–21 and y 5–18 of its 24: the -0.125em and the 0.75em column put its
                  ink's right edge on the block's and leave the gap to the reading at the column gap, and the
                  cap-band offset gains 0.02em because the ink sits that far above the box's center. Measured in sans,
                  2026-12-04: within 0.06px of the cap band at 11px and 13.5px. */}
              <span className="-ml-[0.125em] self-baseline translate-y-[calc(0.5em_-_0.5cap_+_0.02em)] text-fg/70" title={active ? "In use" : undefined}>
                {active && (
                  <>
                    <Check aria-hidden size="1em" className="block" />
                    <span className="sr-only">In use</span>
                  </>
                )}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function WindowRow({ window: w, account, current, emphasized, inactive, scale }: {
  window: QuotaWindow
  /** Whose reading this is: a row that changes account shows the new one's number at once (lib/glide.ts). */
  account: string
  current: boolean
  emphasized: boolean
  inactive: boolean
  scale: Scale
}) {
  const left = clampPct(100 - w.usedPercent)
  // A FRESH READING GLIDES IN (2026-12-01): the number, the bar and the tone follow one tween, so the tone
  // turns amber the moment the number passes the threshold. See lib/glide.ts for when it does not glide.
  const identity = `${account}:${w.key}`
  const shown = useGlide(left, identity)
  const shownPct = Math.round(shown)
  const until = resetIn(w, useNowMs())
  const reset = until ? resetText(w) : null
  const tone = quotaTone(shownPct)
  return (
    <li data-quota-window-row={w.key} className={`col-span-4 grid grid-cols-subgrid items-center ${scale.row}`}>
      <span className={`max-w-[96px] truncate ${current ? (emphasized ? "font-medium text-fg" : "text-fg") : "text-muted"}`}>{w.label}</span>
      <span className="relative block h-1 overflow-hidden rounded-full bg-border" aria-hidden>
        {/* THE TRAIL: what the drop spent stays in a faint fill for a moment while the bar glides down, then
            drains after it, so how much went still reads once the number has settled. It follows the reading
            itself, not the glide, on a CSS delay, so under a rising bar it trails behind out of sight. Keyed
            by whose reading it is: another account's number is a different reading, not a drop. */}
        <span
          key={identity}
          data-quota-trail=""
          className="absolute inset-y-0 left-0 rounded-full bg-fg/20 transition-[width] delay-[380ms] duration-[600ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
          style={{ width: `${left}%` }}
        />
        <span
          className={`relative block h-full rounded-full transition-colors duration-200 motion-reduce:transition-none ${
            tone ? LEVEL_FILL[tone] : inactive ? "bg-fg/35" : "bg-fg/75"
          }`}
          style={{ width: `${shown}%` }}
        />
      </span>
      <span
        className={`text-right tabular-nums transition-colors duration-200 motion-reduce:transition-none ${
          tone
            ? `font-medium ${LEVEL_TEXT[tone]}`
            : inactive
                ? "text-muted"
                : "font-medium text-fg/85"
        }`}
      >
        {shownPct}%
      </span>
      <span className={`truncate text-right tabular-nums text-muted ${scale.reset}`} title={reset ? `Resets ${reset}` : undefined}>
        {until || <span className="opacity-45" aria-hidden>—</span>}
      </span>
    </li>
  )
}

function SpendBlock({ usage, inactive, fetching, scale }: { usage: OpencodeUsage | undefined; inactive: boolean; fetching: boolean; scale: Scale }) {
  let body
  if (!usage) body = <Placeholder rows={1} bar={false} scale={scale} />
  else if (usage.status !== "ok") body = <p className={`m-0 truncate text-muted ${scale.note}`} title={usage.detail}>{usage.detail ?? "No reading yet"}</p>
  else {
    body = (
      <div data-usage-spend="" className={`flex items-baseline justify-between gap-3 ${scale.row}`}>
        <span className={inactive ? "text-muted" : "text-fg"}>Today</span>
        <span className="shrink-0 tabular-nums text-muted">
          <span className={inactive ? "text-muted" : "font-medium text-fg/85"}>{dollars(usage.cost ?? 0)}</span> · {tokens(usage.tokens ?? 0)} tokens
        </span>
      </div>
    )
  }
  return (
    <div data-usage-provider="opencode" data-usage-active={inactive ? undefined : ""} className={inactive ? scale.inactiveBlock : scale.block}>
      <BlockHead provider="opencode" inactive={inactive} fetching={fetching} scale={scale} />
      <div className="mt-2">{body}</div>
    </div>
  )
}

function CheckedLine({ at, scale }: { at: number; scale: Scale }) {
  const now = useNowMs()
  const age = at && now - at >= 60_000 ? relativeAge(new Date(at).toISOString(), now) : "just now"
  // A new age fades in rather than cutting ("Checked 14m ago" becoming "Checked just now" as a fresh reading
  // lands); the one the line opens with is just there, so opening the card plays nothing.
  const opened = useRef(age)
  const fades = age !== opened.current
  return (
    <li data-quota-detail="checked" className={`col-span-4 truncate text-muted ${scale.note}`}>
      Checked <span key={age} className={fades ? "animate-[overlay-in_200ms_ease-out] motion-reduce:animate-none" : undefined}>{age}</span>
    </li>
  )
}

/** The shape of a reading before the first one lands: the same rows, in the border's gray. */
function Placeholder({ rows, bar = true, note = false, scale }: { rows: number; bar?: boolean; note?: boolean; scale: Scale }) {
  if (!bar) {
    return (
      <div data-usage-placeholder="" aria-label="Loading usage" role="status" className={`flex flex-col ${scale.gap}`}>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className={`flex items-baseline justify-between gap-3 ${scale.row}`} aria-hidden>
            <span className="rounded bg-border text-transparent">Today</span>
            <span className="rounded bg-border text-transparent">$0.00 · 000k tokens</span>
          </div>
        ))}
        {note && <div aria-hidden className={scale.note}>{"\u00a0"}</div>}
      </div>
    )
  }
  return (
    <div data-usage-placeholder="" aria-label="Loading usage" role="status" className={`grid ${scale.grid}`}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={`col-span-4 grid grid-cols-subgrid items-center ${scale.row}`} aria-hidden>
          <span className="rounded bg-border text-transparent">Weekly</span>
          <span className="block h-1 rounded-full bg-border" />
          <span className="rounded bg-border text-right text-transparent">00%</span>
          <span className={`rounded bg-border text-right text-transparent ${scale.reset}`}>0d 00h</span>
        </div>
      ))}
      {note && <div aria-hidden className={`col-span-4 ${scale.note}`}>{"\u00a0"}</div>}
    </div>
  )
}

/** Compact plan label for the header pill: "Google AI Ultra" → "Ultra", "max" → "Max". */
export function shortPlan(planType: string | undefined): string | undefined {
  if (!planType) return undefined
  const trimmed = planType
    .trim()
    .replace(/^(?:google\s+ai|antigravity)\s+/i, "")
    .replace(/\s+(?:quota|plan)$/i, "")
    .trim()
  return trimmed ? cap(trimmed) : undefined
}

/** Relabels Google's shared third-party pool ("Claude and GPT") so it never reads as merged Claude + Codex blocks. */
export function displayGroupName(group: string | undefined): string | undefined {
  if (!group) return undefined
  if (/\bclaude\b/i.test(group) && /\bgpt\b/i.test(group)) return "Third-party"
  return group
}

/**
 * The windows a provider block draws, plus an optional quiet subtitle for a non-default Antigravity pool.
 * Desktop scopes Antigravity to the active model's pool (or the account's default pool when inactive) so
 * Google's shared third-party bucket does not collide with the separate Claude and Codex blocks below it.
 * Phone Settings has no active chat model and lists every Antigravity pool, with the third-party label cleaned up.
 */
export function visibleWindows(
  provider: UsageProvider,
  windows: readonly QuotaWindow[],
  opts: { phone: boolean; active: boolean; activeModel?: string },
): { windows: QuotaWindow[]; subtitle?: string } {
  if (provider !== "antigravity") return { windows: [...windows] }
  if (opts.phone) {
    return {
      windows: windows.map((w) => ({
        ...w,
        ...(w.group !== undefined ? { group: displayGroupName(w.group) } : { label: displayGroupName(w.label) ?? w.label }),
      })),
    }
  }
  const modelId = opts.active ? (antigravityModelId(opts.activeModel) ?? "") : ""
  let picked = windowsMetering(windows, modelId)
  const firstGroup = picked[0]?.group
  if (firstGroup !== undefined && picked.some((w) => w.group !== firstGroup)) {
    picked = picked.filter((w) => w.group === firstGroup)
  } else if (firstGroup === undefined && picked.length > 1) {
    picked = [picked[0]!]
  }
  const rawPool = picked[0]?.group ?? (picked.length === 1 ? picked[0]?.label : undefined)
  const pretty = displayGroupName(rawPool)
  const subtitle = pretty && !/^gemini$/i.test(pretty)
    ? pretty.replace(/^Gemini\s+\d+(?:\.\d+)?\s+/i, "")
    : undefined
  return {
    subtitle,
    windows: picked.map(({ group, ...w }) => ({
      ...w,
      label: group === undefined && w.span ? cap(w.span) : w.label,
    })),
  }
}

function clampPct(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)))
}

function cap(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s
}

/** "$5.87"; a spend under a cent but above nothing is "<$0.01", not a zero that hides it. */
export function dollars(n: number): string {
  if (n > 0 && n < 0.005) return "<$0.01"
  return `$${n.toFixed(2)}`
}

/** "808", "48.2k", "1.4M". */
export function tokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${trim(n / 1000)}k`
  return `${trim(n / 1_000_000)}M`
}

function trim(n: number): string {
  return n >= 100 ? String(Math.round(n)) : n.toFixed(1).replace(/\.0$/, "")
}

/** How long until `w` resets, in the house grammar (`45m`, `2d 5h`), or "" with no reset ahead of `nowMs`. This
 *  is what the card SHOWS (2026-12-13); the clock time below rides the reading's title. */
export function resetIn(w: QuotaWindow, nowMs: number): string {
  if (!w.resetsAt) return ""
  const ms = w.resetsAt * 1000 - nowMs
  return ms > 0 ? formatFixedDuration(ms) : ""
}

// A short reset label from a unix-seconds instant: "3:40pm" if within a day, else a weekday ("Thu"). A reset
// in the PAST (stale data past its rollover) is suppressed rather than shown as an already-elapsed time.
export function resetText(w: QuotaWindow): string | null {
  if (!w.resetsAt) return null
  const ms = w.resetsAt * 1000
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return null
  const delta = ms - Date.now()
  if (delta <= 0) return null
  if (delta < 24 * 3600_000) {
    let h = d.getHours()
    const m = d.getMinutes()
    const ap = h >= 12 ? "pm" : "am"
    h = h % 12 || 12
    return m === 0 ? `${h}${ap}` : `${h}:${String(m).padStart(2, "0")}${ap}`
  }
  return d.toLocaleDateString(undefined, { weekday: "short" })
}

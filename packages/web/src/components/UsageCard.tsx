import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Check, ChevronRight, Loader2 } from "lucide-react"
import { antigravityModelId, type AccountList, type HelperAccount, type UseAccountInput, type OpencodeUsage, type ProviderAuth, type ProviderQuota, type QuotaSnapshot, type QuotaWindow } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useBoardThreads } from "../hooks.ts"
import { gaugeWindow, modelFamily, quotaTone, remainingPercent, scopedElsewhere, windowsMetering } from "../lib/quotaGauge.ts"
import { LEVEL_FILL, LEVEL_TEXT } from "../lib/levelTone.ts"
import { relativeAge } from "../lib/activityTime.ts"
import { useGlide } from "../lib/glide.ts"
import { formatFixedDuration } from "../lib/durationLabels.ts"
import { useNowMs } from "../lib/liveClock.ts"
import {
  antigravityQuery, authQuery, lastUsedIn, mergeUse, opencodeQuery, quotaQuery, rememberUse, usageProviderOf, usageProviders,
  USAGE_LABEL, type UsageProvider,
} from "../lib/usage.ts"
import { switchedTo } from "../lib/accountSwitch.ts"
import { ProviderLogo } from "./ProviderMark.tsx"
import { SettingsAction } from "./SettingsParts.tsx"
import { Fold } from "./ui/Fold.tsx"
import { PendingLabel } from "./ui/PendingLabel.tsx"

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
// Account lists use a table on desktop and a pair of meters under each address in phone Settings.

/** The surface's scale: the phone's Settings rows, or the desktop panel's 11px. */
interface Scale {
  block: string
  inactiveBlock: string
  head: string
  sub: string
  plan: string
  row: string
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
  // At the phone scale the logo sat 0.42px low and the pill's text 0.42px high (sans, 6×).
  head: "min-h-[21px] text-[15.5px] leading-[21px]",
  sub: "text-[13px] leading-[17px]",
  plan: "h-[20px] px-2 pb-0.5 text-[11px] [&>span]:translate-y-[0.038em]",
  row: "text-[13.5px] leading-[18px]",
  grid: "text-[13.5px] grid-cols-[minmax(52px,max-content)_minmax(40px,1fr)_40px_minmax(5em,max-content)] gap-y-2.5",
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
  grid: "text-[11px] grid-cols-[minmax(44px,max-content)_minmax(40px,1fr)_34px_minmax(5em,max-content)] gap-y-1.5",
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
        <span className={`relative h-[1cap] ${LOGO_SLOT} shrink-0 ${scale === PHONE ? "-translate-y-[0.027em]" : ""} ${inactive ? "opacity-65" : ""}`}>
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
          <span>{plan}</span>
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
    // Why the account in use has no reading is its row's to say.
    const note = accounts.accounts.some((a) => a.id === accounts.active && a.problem) ? undefined : quota.detail
    body = (
      <>
        <AccountsBlock provider={provider as UseAccountInput["provider"]} list={accounts} family={modelFamily(provider, activeModel ?? defaultModel)} scale={scale} />
        {(note || scale.reserveNote) && (
          <ul className={`m-0 grid list-none p-0 ${phone ? "mt-2.5" : "mt-1.5"} ${scale.grid}`}>
            {note
              ? <li data-quota-detail="" className={`col-span-4 truncate text-muted ${scale.note}`} title={note}>{note}</li>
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
      <div className={phone && accounts ? "mt-[11px]" : "mt-2"}>{body}</div>
    </div>
  )
}

/**
 * What a row says when there is no reading to draw: the account cannot be read, or the helper reports it spent and
 * sends no window. A reading always wins, because what is left is a fact about the account and `state` is the
 * helper's opinion of it. `reserved` (a helper keeping its last few percent back) is that helper's business, so the
 * card never says it: the row reads 5% like any other (maintainer 2026-12-22).
 */
function accountWord(account: HelperAccount, read: boolean): string | undefined {
  if (account.state === "needs-login") return "Needs sign-in"
  if (account.state === "error") return account.problem === "no-plan" ? "No active plan" : "Unreadable"
  return account.state === "spent" && !read ? "Spent" : undefined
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
 * provider in as, read on BOTH its 5h and its weekly window. The desktop table emphasizes the binding
 * window by the gauge's own rule. Phone Settings gives each window a meter under the address instead.
 * The heading named ONE window until 2026-12-06, the one the gauge would pick: it flipped from 5h to Weekly
 * when a weekly cap fell to 25%, with nothing on screen saying why, and the other window could not be read.
 * The one in use is in full foreground with a tick in the last column, and the helper's reason for an account
 * it cannot use rides the address's title.
 *
 * Each percentage carries its own countdown. A single Resets column used to silently switch which window
 * it described from one account to the next; now only the emphasis depends on which window binds.
 *
 * A HELPER THAT CAN SWITCH TO A CHOSEN ACCOUNT (`canUse`) MAKES EACH ROW OPEN, one at a time, onto the reason for
 * its state and "Use this account". It is a control and not a sentence to an agent (AGENTS.md § Prompt first)
 * because it is needed exactly when no agent can run: every request on the account in use is being refused.
 */
function AccountsBlock({ provider, list, family, scale }: { provider: UseAccountInput["provider"]; list: AccountList; family: string | undefined; scale: Scale }) {
  const [open, setOpen] = useState<string>()
  const foldId = useId()
  const pick = useAccountPick(provider)
  const now = useNowMs()
  const phone = scale === PHONE
  const read = list.accounts.map((account) => accountCells(account.windows, family))
  // A column no account reports is left out (a provider with no weekly cap); with none reported yet, both stay,
  // each row a dash, so the list keeps its shape until the first reading lands. An account the helper says has
  // no cap on a span reports that column too: "no limit" is a reading.
  const reported = ACCOUNT_COLUMNS.filter((c) => read.some((cells) => cells[c.span]) || list.accounts.some((a) => a.unlimited?.includes(c.span)))
  const columns = reported.length > 0 ? reported : ACCOUNT_COLUMNS
  // ONE RIGHT EDGE PER COLUMN. The address takes the spare width; each window is two tracks shared by every
  // account, the percentage and its countdown, each set flush right, and the heading, a dash and a word end on the
  // countdown's edge. Until 2026-12-22 the heading and the words started where "100%" did while the numbers were
  // flush right and the countdowns flush left, so one Weekly column had four left edges and a ragged right one.
  const grid = phone
    ? "grid-cols-[47px_minmax(0,1fr)_max-content_minmax(5em,max-content)]"
    : columns.length === 1
      ? "grid-cols-[minmax(0,1fr)_max-content_minmax(5em,max-content)_2em]"
      : "grid-cols-[minmax(0,1fr)_repeat(2,max-content_minmax(5em,max-content))_2em]"
  return (
    <div data-helper-accounts={list.helper} data-account-columns={columns.length} className={`grid whitespace-nowrap tabular-nums ${grid} ${phone ? scale.note : scale.row}`}>
      {!phone && (
        <div className="col-span-full mb-1 grid grid-cols-subgrid items-baseline font-medium text-muted">
          <span>Accounts</span>
          {columns.map((c) => <span key={c.span} data-helper-column={c.span} className={`col-span-2 text-right ${CELL_INSET}`}>{c.label}</span>)}
        </div>
      )}
      <ul className={`col-span-full m-0 grid list-none grid-cols-subgrid p-0 ${phone ? "divide-y divide-border" : "gap-y-1"}`}>
        {list.accounts.map((account, i) => {
          const active = account.id === list.active
          const cells = read[i]!
          const binding = gaugeWindow(Object.values(cells), family)
          const word = accountWord(account, Object.keys(cells).length > 0)
          const shown = open === account.id
          const toggle = () => setOpen(shown ? undefined : account.id)
          return (
            <li
              key={account.id}
              data-helper-account={account.id}
              aria-current={active || undefined}
              // The whole row takes the press, bar what it opens. Dragging across an address to copy it is no press.
              onClick={list.canUse ? (event) => {
                const selection = getSelection()
                if ((event.target as Element).closest("[data-account-choice]") || selection?.isCollapsed === false) return
                // Chrome drops the ellipsis of a cut address while the caret this press left stands in it.
                selection?.removeAllRanges()
                toggle()
              } : undefined}
              className={`group col-span-full grid grid-cols-subgrid items-baseline ${list.canUse ? "cursor-pointer" : ""} ${phone ? "gap-y-1 py-[11px] first:pt-0 last:pb-0" : ""}`}
            >
              {/* An address spanning the phone's readings must not widen their max-content tracks. */}
              {/* A span with a button's role, since a real button's text cannot be selected. */}
              <span
                {...(list.canUse ? {
                  role: "button",
                  tabIndex: 0,
                  "aria-expanded": shown,
                  "aria-controls": `${foldId}${i}`,
                  onKeyDown: (event: KeyboardEvent) => {
                    if (event.key !== "Enter" && event.key !== " ") return
                    event.preventDefault()
                    toggle()
                  },
                } : {})}
                className={`min-w-0 truncate rounded-sm outline-none select-text focus-visible:ring-2 focus-visible:ring-focus ${phone
                  ? `col-span-full row-start-1 mb-0.5 [contain:inline-size] text-fg ${scale.row} ${active ? "pr-5 font-medium" : ""}`
                  : active ? "text-fg" : list.canUse ? "text-muted group-hover:text-fg" : "text-muted"}`}
                title={account.detail ? `${account.label} — ${account.detail}` : account.label}
              >{account.label}</span>
              {word
                ? <span data-helper-word="" className={`${phone ? "col-span-full" : `col-[2/-2] text-right ${CELL_INSET}`} ${account.state === "spent" ? "text-muted" : "text-danger"}`}>{word}</span>
                : columns.map((c) => (
                  <Fragment key={c.span}>
                    <span className={phone ? "text-muted" : "sr-only"}>{c.label}</span>
                    <AccountCell column={c} window={cells[c.span]} binding={binding} account={account} now={now} phone={phone} />
                  </Fragment>
                ))}
              {/* The desktop check's ink sits 0.02em above its box's center. At 13.5px the same
                  offset sat 0.5px below the address's cap band (sans, 6×). */}
              <span className={`col-start-[-2] row-start-1 justify-self-end text-fg/70 ${phone ? `${scale.row} translate-y-[calc(0.485em_-_0.5cap)]` : "translate-y-[calc(0.52em_-_0.5cap)]"}`} title={active ? "In use" : undefined}>
                {active && (
                  <>
                    <Check aria-hidden size="1em" className="block" />
                    <span className="sr-only">In use</span>
                  </>
                )}
              </span>
              {list.canUse && (
                <div className="contents [&>*]:col-span-full">
                  <Fold open={shown} id={`${foldId}${i}`} timing={ROW_FOLD}>
                    <AccountChoice account={account} active={active} pick={pick} scale={scale} />
                  </Fold>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** One row closes as another opens, so both run on one clock (ui/Fold.tsx § TWO FOLDS). */
const ROW_FOLD = { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" }

type AccountPick = ReturnType<typeof useAccountPick>

/** Switching to one of the helper's accounts. Everything drawn from the quota shows the new account the moment the
 *  helper answers, on the reading its row already has, and the fresh reading replaces it. */
function useAccountPick(provider: UseAccountInput["provider"]) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => rpc.useAccount({ provider, id }),
    onSuccess: async (result, id) => {
      const key = provider === "antigravity" ? ["antigravityQuota"] : ["quota"]
      if (result.outcome === "switched") {
        // A poll asked before the switch would otherwise land after it, with the account it left.
        await client.cancelQueries({ queryKey: key })
        if (provider === "antigravity") client.setQueryData<ProviderQuota>(key, (quota) => quota && switchedTo(quota, id))
        else client.setQueryData<QuotaSnapshot>(key, (snapshot) => snapshot && { ...snapshot, [provider]: switchedTo(snapshot[provider], id) })
        void client.invalidateQueries({ queryKey: ["authStatus"] })
      }
      // After a refusal too: the helper has just looked at that account, and its row should say what it found.
      void client.invalidateQueries({ queryKey: key })
    },
  })
}

/** What an account's row opens onto. The button is there on the account in use as well, grayed, so a switch turns
 *  it in place rather than taking it away. */
function AccountChoice({ account, active, pick, scale }: { account: HelperAccount; active: boolean; pick: AccountPick; scale: Scale }) {
  const phone = scale === PHONE
  const mine = pick.variables === account.id
  const failure = !mine || active ? undefined : pick.error ? pick.error.message : pick.data?.outcome === "none" ? pick.data.reason : undefined
  return (
    <div data-account-choice="" className={`cursor-default whitespace-normal ${phone ? "pt-1.5" : "pb-1.5 pt-1"}`}>
      {account.detail && <p className={`m-0 break-words text-muted ${phone ? "mb-2" : "mb-1.5"} ${scale.note}`}>{account.detail}</p>}
      <div className="flex">
        <SettingsAction phone={phone} disabled={active || pick.isPending} onClick={() => pick.mutate(account.id)} data="data-use-account">
          <PendingLabel pending={mine && pick.isPending}>{active ? "In use" : "Use this account"}</PendingLabel>
        </SettingsAction>
      </div>
      {failure && <p role="alert" data-use-account-failure="" className={`m-0 break-words text-danger ${phone ? "mt-2" : "mt-1.5"} ${scale.note}`}>{failure}</p>}
    </div>
  )
}

/** The space before each of the desktop table's windows. */
const CELL_INSET = "pl-6"

function AccountCell({ column, window: w, binding, account, now, phone }: {
  column: (typeof ACCOUNT_COLUMNS)[number]
  window: QuotaWindow | undefined
  binding: QuotaWindow | undefined
  account: HelperAccount
  now: number
  phone: boolean
}) {
  const cell = `text-right ${phone ? "col-span-3" : `col-span-2 ${CELL_INSET}`}`
  // An explicit no-cap reading is different from a missing reading. A real window wins over either.
  if (!w) {
    const unlimited = account.unlimited?.includes(column.span)
    return (
      <span data-helper-cell={column.span} data-unlimited={unlimited || undefined} className={`${cell} text-muted`} title={`No ${column.label.toLowerCase()} ${unlimited ? "limit" : "reading"} on this account`}>
        {unlimited ? "No limit" : "—"}
      </span>
    )
  }
  const pct = remainingPercent(w)
  const level = quotaTone(pct)
  const tone = level ? LEVEL_TEXT[level] : w === binding ? "text-fg" : "text-muted"
  const reset = resetText(w)
  return (
    <span
      data-helper-cell={column.span}
      data-binding={w === binding || undefined}
      className={`${cell} grid grid-cols-subgrid items-baseline font-medium ${phone ? "" : tone}`}
      title={`${w.label}: ${pct}% left${reset ? `, resets ${reset}` : ""}`}
    >
      {phone ? <WindowMeter window={w} account={account.id} variant="account" /> : <span>{pct}%</span>}
      <WindowReset window={w} now={now} />
    </span>
  )
}

/** The countdown ends its row, on one right edge whatever its length. The tracks holding it are at least as wide as
 *  the longest reading ("23h 59m"), so the numbers beside it line up from one provider's block to the next too. */
function WindowReset({ window: w, now }: { window: QuotaWindow; now: number }) {
  const until = resetIn(w, now)
  if (!until) return null
  return <span data-quota-reset="" className="pl-1.5 whitespace-nowrap text-right font-normal tabular-nums text-muted"><span className="sr-only"> resets in </span>{until}</span>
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
  const now = useNowMs()
  const reset = resetText(w)
  return (
    <li data-quota-window-row={w.key} className={`col-span-4 grid grid-cols-subgrid items-baseline ${scale.row}`} title={reset ? `Resets ${reset}` : undefined}>
      <span className={`max-w-[96px] truncate ${current ? (emphasized ? "font-medium text-fg" : "text-fg") : "text-muted"}`}>{w.label}</span>
      <WindowMeter window={w} account={account} variant={inactive ? "inactive" : "active"} />
      <WindowReset window={w} now={now} />
    </li>
  )
}

function WindowMeter({ window: w, account, variant }: {
  window: QuotaWindow
  account: string
  variant: "active" | "inactive" | "account"
}) {
  const left = remainingPercent(w)
  // A FRESH READING GLIDES IN (2026-12-01): the number, the bar and the tone follow one tween, so the tone
  // turns amber the moment the number passes the threshold. See lib/glide.ts for when it does not glide.
  const identity = `${account}:${w.key}`
  const shown = useGlide(left, identity)
  const shownPct = Math.round(shown)
  const tone = quotaTone(shownPct)
  const compact = variant === "account"
  const fill = compact ? "bg-fg/65" : variant === "inactive" ? "bg-fg/35" : "bg-fg/75"
  const ink = compact ? "text-fg" : variant === "inactive" ? "text-muted" : "font-medium text-fg/85"
  return (
    <>
      <span className={`relative ${compact ? "ml-[7px] mr-[11px]" : "mx-2"} block h-1 translate-y-[calc(2px_-_0.5cap)] overflow-hidden rounded-full bg-border`} aria-hidden>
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
            tone ? LEVEL_FILL[tone] : fill
          }`}
          style={{ width: `${shown}%` }}
        />
      </span>
      <span
        className={`text-right tabular-nums transition-colors duration-200 motion-reduce:transition-none ${
          tone ? `font-medium ${LEVEL_TEXT[tone]}` : ink
        }`}
      >
        {shownPct}%
      </span>
    </>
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
          <span className="mx-2 block h-1 rounded-full bg-border" />
          <span className="rounded bg-border text-right text-transparent">00%</span>
          <span className="justify-self-end rounded bg-border text-transparent">0d 00h</span>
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

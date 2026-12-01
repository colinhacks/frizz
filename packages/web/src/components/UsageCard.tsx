import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronRight, Loader2 } from "lucide-react"
import type { AccountList, HelperAccount, OpencodeUsage, ProviderAuth, ProviderQuota, QuotaWindow } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useBoardThreads } from "../hooks.ts"
import { HEALTHY_MIN, gaugeWindow } from "../lib/quotaGauge.ts"
import { relativeAge } from "../lib/activityTime.ts"
import { useGlide } from "../lib/glide.ts"
import { useNowMs } from "../lib/liveClock.ts"
import {
  antigravityQuery, authQuery, lastUsedIn, mergeUse, opencodeQuery, quotaQuery, rememberUse, usageProviderOf, usageProviders,
  USAGE_LABEL, type UsageProvider,
} from "../lib/usage.ts"
import { ProviderMark } from "./ProviderMark.tsx"

// THE USAGE CARD: what each provider the user works with has left, one block per provider. The phone's
// Settings draws it as its Usage group and the desktop's gauge opens it as its panel, so the two read the
// same numbers the same way. Which providers it shows, and how it opens at its full height before a reading
// lands, is lib/usage.ts.
//
// A block is the provider's name and plan, the account, then each window with what is left, when it resets
// and a bar. The bar and the number turn amber when a window runs low and red when it is nearly empty, the
// gauge's own tones (lib/quotaGauge.ts HEALTHY_MIN). OpenCode reports no limits, so its block is a bill:
// today's cost and tokens, from OpenCode's own ledger (server: backend/opencode-usage.ts).
//
// Every line is one line: a label that does not fit truncates rather than wrapping, so a fresh reading
// can only change text, never the card's height.

/** The surface's scale: the phone's Settings rows, or the desktop panel's 11px. */
interface Scale {
  block: string
  head: string
  plan: string
  row: string
  gap: string
  note: string
  more: string
  /** Always draw the freshness line, saying when the reading was checked when the server has no note (see
   *  LimitsBlock). */
  reserveNote: boolean
}

const PHONE: Scale = {
  block: "px-[14px] pb-3.5 pt-3",
  head: "text-[15.5px] leading-[21px]",
  // Its own line height, shorter than the name's: the head aligns on the baseline (BlockHead), and a 13px
  // run on the name's 21px line reached a pixel past it, so the block grew when the plan arrived.
  plan: "text-[13px] leading-[17px]",
  row: "text-[13.5px] leading-[18px]",
  gap: "gap-2.5",
  note: "text-[12.5px] leading-[17px]",
  more: "px-[14px] py-3 text-[14px] leading-[19px]",
  reserveNote: true,
}

const DESKTOP: Scale = {
  block: "px-3 pb-3 pt-2.5",
  head: "text-[12px] leading-[17px]",
  plan: "text-[11px] leading-[15px]",
  row: "text-[11px] leading-[15px]",
  gap: "gap-2",
  note: "text-[11px] leading-[15px]",
  more: "px-3 py-2 text-[11px] leading-[15px]",
  reserveNote: false,
}

const POLL_MS = 30_000

/** The fold's motion: the phone sheet's curve, at the length of its quicker moves. */
const FOLD_MOTION = "duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"

export function UsageCard({ phone, lead, reading, rechecking }: {
  phone: boolean
  /** Drawn first: the desktop panel's own provider. */
  lead?: UsageProvider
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
    if (p === "opencode") return <SpendBlock key={p} usage={opencode.data} fetching={fetching} scale={scale} />
    const signedIn: ProviderAuth | undefined = p === "antigravity" ? undefined : auth.data?.[p]
    return (
      <LimitsBlock
        key={p}
        provider={p}
        quota={p === "antigravity" ? antigravity.data : quota.data?.[p]}
        checkedAt={p === "antigravity" ? antigravity.dataUpdatedAt : quota.dataUpdatedAt}
        signedIn={signedIn}
        email={p === "antigravity" ? undefined : auth.data?.emails?.[p]}
        reading={p === lead ? reading : undefined}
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

function BlockHead({ provider, plan, fetching, scale }: { provider: UsageProvider; plan?: string; fetching: boolean; scale: Scale }) {
  return (
    <div className={`flex items-baseline gap-1.5 ${scale.head}`}>
      {/* ON THE NAME'S CAP BAND, at either scale (2026-12-01). The marks keep their sidebar sizes, whose ink
          is about a cap tall beside a 15.5px name, but centering their BOX on the line left Claude's asterisk
          0.96px low on the phone: its `translate-y-px` is the sidebar's nudge for an 11px title. Here the
          box's bottom sits on the baseline and lifts by half its own height less half a cap, which the
          browser resolves per font and size, so no nudge applies. */}
      <span className="flex shrink-0 self-baseline translate-y-[calc(50%_-_0.5cap)] [&>span]:translate-y-0">
        <ProviderMark backend={provider} />
      </span>
      <span className="font-medium text-fg">{USAGE_LABEL[provider]}</span>
      {plan && <span className={`min-w-0 truncate text-muted ${scale.plan}`}>· {plan}</span>}
      {fetching && <Loader2 size={11} className="shrink-0 animate-spin text-muted" aria-label="Rechecking" />}
    </div>
  )
}

function LimitsBlock({ provider, quota, checkedAt, signedIn, email, reading, fetching, scale }: {
  provider: UsageProvider
  quota: ProviderQuota | undefined
  /** When this reading was read: now for a fresh one, the kept one's own time for a reading the device kept. */
  checkedAt: number
  signedIn: ProviderAuth | undefined
  email: string | undefined
  reading: string | undefined
  fetching: boolean
  scale: Scale
}) {
  // A signed-out account has no plan: the reading the plan came from is the last account's.
  const plan = quota?.planType && signedIn !== "signed-out" ? `${cap(quota.planType)} plan` : undefined
  let body
  if (signedIn === "signed-out") body = <p className={`m-0 text-muted ${scale.note}`}>Signed out</p>
  else if (!quota) body = <Placeholder rows={2} note={scale.reserveNote} scale={scale} />
  else if (quota.status !== "ok" || quota.windows.length === 0) body = <p className={`m-0 truncate text-muted ${scale.note}`} title={quota.detail}>{quota.detail ?? "No reading yet"}</p>
  else {
    body = (
      <ul className={`m-0 flex list-none flex-col p-0 ${scale.gap}`}>
        {quota.windows.map((w, i) => {
          // A provider with several windows per family of models (Antigravity on a paid plan) names the
          // family once, above its rows, and each row is then its span.
          const heads = w.group !== undefined && w.group !== quota.windows[i - 1]?.group
          return (
            <Fragment key={w.key}>
              {heads && <li data-quota-group={w.group} className={`petite-caps -mb-1 font-medium text-muted ${scale.row}`}>{w.group}</li>}
              <WindowRow window={w} account={`${provider}:${email ?? ""}`} current={reading === undefined || w.key === reading} scale={scale} />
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
          ? <li data-quota-detail="" className={`truncate text-muted ${scale.note}`} title={quota.detail}>{quota.detail}</li>
          : scale.reserveNote && <CheckedLine at={checkedAt} scale={scale} />}
      </ul>
    )
  }
  return (
    <div data-usage-provider={provider} className={scale.block}>
      <BlockHead provider={provider} plan={plan} fetching={fetching} scale={scale} />
      {/* Which account, an auth fact read while reading the numbers. Selectable, so a long address stays
          copyable past the truncation. */}
      {email && signedIn !== "signed-out" && <div data-quota-account="" className={`truncate text-muted select-text ${scale.note}`} title={email}>{email}</div>}
      <div className="mt-2">{body}</div>
      {signedIn !== "signed-out" && quota?.status === "ok" && quota.helperAccounts && quota.helperAccounts.accounts.length > 0 ? (
        <AccountsBlock list={quota.helperAccounts} window={quota.windows.find((w) => w.key === reading) ?? gaugeWindow(quota.windows, undefined)} scale={scale} />
      ) : null}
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

/**
 * THE ACCOUNT HELPER'S ACCOUNTS (docs/account-helper.md): every account the operator's helper can sign this
 * provider in as, each read on ONE window, so the column answers "which account has the most of what I am
 * about to spend". On the desktop that is the window the gauge reads; the phone has no gauge, so it is the
 * window the gauge would pick. The one in use is in full foreground with its own marker, and the helper's
 * reason for an account it cannot use rides the address's title.
 */
function AccountsBlock({ list, window, scale }: { list: AccountList; window: QuotaWindow | undefined; scale: Scale }) {
  if (!window) return null
  return (
    <div data-helper-accounts={list.helper} className="mt-2.5 border-t border-border pt-2">
      {/* Small capitals on the heading alone: the window's label is a duration reading, and `5h` in small
          capitals renders "5H", off the house grammar. */}
      <div className={`mb-1 flex items-baseline justify-between gap-3 font-medium text-muted ${scale.row}`}>
        <span className="petite-caps">Accounts</span>
        <span>{window.label}</span>
      </div>
      <ul className={`m-0 flex list-none flex-col p-0 ${scale.gap === "gap-2" ? "gap-1" : "gap-1.5"}`}>
        {list.accounts.map((account) => {
          const active = account.id === list.active
          // Only the window named in the heading: an account that does not report it shows a dash, never
          // another window's percent under this window's name.
          const read = account.windows.find((w) => w.key === window.key)
          const left = read ? clampPct(100 - read.usedPercent) : undefined
          const tone = left === undefined ? "" : left <= 8 ? "text-danger" : left <= HEALTHY_MIN ? "text-accent" : "text-fg/80"
          return (
            <li key={account.id} data-helper-account={account.id} aria-current={active || undefined} className={`flex items-baseline justify-between gap-3 ${scale.row}`}>
              {/* The address truncates and the marker never does: a long address clipped "· in use" to
                  "in u…" when they shared one truncating span (#156, measured at 18rem). */}
              <span className="flex min-w-0 items-baseline">
                <span className={`min-w-0 truncate select-text ${active ? "text-fg" : "text-muted"}`} title={account.detail ? `${account.label} — ${account.detail}` : account.label}>{account.label}</span>
                {active && <span className="shrink-0 whitespace-pre text-muted"> · in use</span>}
              </span>
              <span className="shrink-0 tabular-nums">
                {account.state === "ok"
                  ? left !== undefined ? <span className={tone}>{left}% left</span> : <span className="text-muted" title={`No ${window.label} reading for this account`}>—</span>
                  : <span className={account.state === "needs-login" || account.state === "error" ? "text-danger" : "text-muted"}>{ACCOUNT_STATE_WORDS[account.state]}</span>}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function WindowRow({ window: w, account, current, scale }: {
  window: QuotaWindow
  /** Whose reading this is: a row that changes account shows the new one's number at once (lib/glide.ts). */
  account: string
  current: boolean
  scale: Scale
}) {
  const left = clampPct(100 - w.usedPercent)
  // A FRESH READING GLIDES IN (2026-12-01): the number, the bar and the tone follow one tween, so the tone
  // turns amber the moment the number passes the threshold. See lib/glide.ts for when it does not glide.
  const identity = `${account}:${w.key}`
  const shown = useGlide(left, identity)
  const shownPct = Math.round(shown)
  const reset = resetText(w)
  const tone = shownPct <= 8 ? "danger" : shownPct <= HEALTHY_MIN ? "accent" : undefined
  return (
    <li data-quota-window-row={w.key} className={scale.row}>
      <span className="flex items-baseline justify-between gap-3">
        <span className={`min-w-0 truncate ${current ? "text-fg" : "text-muted"}`}>{w.label}</span>
        <span className="shrink-0 tabular-nums text-muted">
          <span className={`transition-colors duration-200 motion-reduce:transition-none ${tone === "danger" ? "text-danger" : tone === "accent" ? "text-accent" : "text-fg/80"}`}>{shownPct}% left</span>
          {reset && <> · resets {reset}</>}
        </span>
      </span>
      <span className="relative mt-1 block h-1 overflow-hidden rounded-full bg-border" aria-hidden>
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
          className={`relative block h-full rounded-full transition-colors duration-200 motion-reduce:transition-none ${tone === "danger" ? "bg-danger" : tone === "accent" ? "bg-accent" : "bg-fg/70"}`}
          style={{ width: `${shown}%` }}
        />
      </span>
    </li>
  )
}

function SpendBlock({ usage, fetching, scale }: { usage: OpencodeUsage | undefined; fetching: boolean; scale: Scale }) {
  let body
  if (!usage) body = <Placeholder rows={1} bar={false} scale={scale} />
  else if (usage.status !== "ok") body = <p className={`m-0 truncate text-muted ${scale.note}`} title={usage.detail}>{usage.detail ?? "No reading yet"}</p>
  else {
    body = (
      <div data-usage-spend="" className={`flex items-baseline justify-between gap-3 ${scale.row}`}>
        <span className="text-fg">Today</span>
        <span className="shrink-0 tabular-nums text-muted">
          <span className="text-fg/80">{dollars(usage.cost ?? 0)}</span> · {tokens(usage.tokens ?? 0)} tokens
        </span>
      </div>
    )
  }
  return (
    <div data-usage-provider="opencode" className={scale.block}>
      <BlockHead provider="opencode" fetching={fetching} scale={scale} />
      <div className="mt-2">{body}</div>
      {/* Always drawn, loaded or not, so the block keeps one height. */}
      <p className={`m-0 mt-1.5 text-muted ${scale.note}`}>OpenCode reports no limits, so this is what it spent today on this machine.</p>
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
    <li data-quota-detail="checked" className={`truncate text-muted ${scale.note}`}>
      Checked <span key={age} className={fades ? "animate-[overlay-in_200ms_ease-out] motion-reduce:animate-none" : undefined}>{age}</span>
    </li>
  )
}

/** The shape of a reading before the first one lands: the same rows, in the border's gray. */
function Placeholder({ rows, bar = true, note = false, scale }: { rows: number; bar?: boolean; note?: boolean; scale: Scale }) {
  return (
    <div data-usage-placeholder="" aria-label="Loading usage" role="status" className={`flex flex-col ${scale.gap}`}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={scale.row} aria-hidden>
          <span className="flex items-baseline justify-between gap-3">
            <span className="rounded bg-border text-transparent">Weekly</span>
            <span className="rounded bg-border text-transparent">00% left · resets 0:00pm</span>
          </span>
          {bar && <span className="mt-1 block h-1 rounded-full bg-border" />}
        </div>
      ))}
      {note && <div aria-hidden className={scale.note}>{"\u00a0"}</div>}
    </div>
  )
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

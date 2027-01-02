import { useEffect, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { antigravityModelId, type AccountBackend, type AuthSnapshot, type ProviderAuth, type ProviderQuota } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { UsageCard, dollars } from "./UsageCard.tsx"
import { Popover, PopoverAnchor, PopoverContent } from "./ui/Popover.tsx"
import { PROVIDER_LABEL } from "../lib/signIn.ts"
import { CLAUDE_MODELS } from "../lib/options.ts"
import { RAIL_ACTION, RAIL_HIT_USAGE, RAIL_ICON, SIDEBAR_HIT_USAGE, SIDEBAR_ICON, SIDEBAR_ICON_SLOT, SIDEBAR_ROW } from "../lib/railControls.ts"
import { STATUS_ROW_ACTION, STATUS_ROW_ICON } from "../lib/statusRow.ts"
import { GAUGE, gaugeAngle, gaugeArc, gaugeNeedle, gaugeWindow, modelFamily, quotaTone, remainingPercent, windowsMetering } from "../lib/quotaGauge.ts"
import { LEVEL_TEXT } from "../lib/levelTone.ts"
import { useGlide } from "../lib/glide.ts"
import { antigravityQuery, authQuery, deadline, keepAntigravity, keepOpencode, keepQuota, opencodeQuery, quotaQuery } from "../lib/usage.ts"

// THE FUEL GAUGE: what the account has left, as a dial whose needle and lit arc stand at the quota the model
// new threads start on has left. Pointing at it opens the usage card (UsageCard.tsx, the same card the phone's
// Settings draws) at once, led by that model's provider; clicking it rechecks.
//
// ONE GAUGE, IN THE COLUMN THAT HOLDS THE MACHINE'S OWN CONTROLS (maintainer 2026-12-09). The card
// lists every provider in use and every account the helper holds, so only the dial and the row it puts in full
// foreground follow a model. It stands at the project rail's foot, a Usage row over Update Frizz and Settings, and
// wherever the rail does not show (turned off, under 800px) it stands in the status row above the prompt box, the
// way reload and the gear do (StatusRow.tsx). lib/projectRail.ts useProjectRailShowing decides for all three.
//
// It stood beside every prompt box's model chip from 2026-11-06 (maintainer then), one dial per box, a thread's box reading the thread's own model.
// Before that it rode the status row, and until 2026-10-26 it was two chips, a percentage each for Claude and
// Codex (maintainer). Which window it reads, the 5h one until a longer cap binding the model runs low, and why,
// is lib/quotaGauge.ts gaugeWindow.
//
// IT IS ALWAYS DRAWN (AGENTS.md § Controls stay put). With no reading for the new-thread model, a signed-out
// account, an unreachable usage endpoint, an ACP agent that reports nothing, it draws the dial's track with no
// needle, and its card still reads every other provider. OPENCODE reports no limits, so on an OpenCode default
// the dial is empty too, and the labeled row reads what OpenCode spent today instead of a percentage
// (rpc.opencodeUsage). Every reading starts from the one the device kept (lib/usage.ts), so the needle is there
// on the first frame rather than once the first fetch lands.
//
// ANTIGRAVITY's reading is its own query (rpc.antigravityQuota), made only while Antigravity is the new-thread
// default: answering it runs `agy`, which a machine on Claude or Codex has no reason to start. It has no account
// entry (Frizz reads no Antigravity credential), and its windows say which models each meters by list rather than
// by key (lib/quotaGauge.ts windowsMetering).
//
// The new-thread model is the durable profile the prompt box's selector writes (useDispatchProfile): that write
// updates the cache before it reaches the server, so the dial swings in the same frame the selection changes.
//
// Quota is polled (rpc.quota) rather than pushed on the board: it is ACCOUNT-global, not per-thread.
// The server keeps Claude's reading warm on its own heartbeat (refreshClaudeQuotaInBackground) and
// holds Codex's for a minute (readCodexQuota), so this poll reads those caches — a cheap local RPC
// that starts a provider round-trip only when one of them has expired — and a 30s cadence keeps the
// gauge tracking them within half a minute instead of drifting minutes stale during a fast burn. An
// UNAVAILABLE read re-polls at 15s (a blip should self-heal in seconds) — but only for a provider that
// is signed in: a signed-out one has no reading to recover, and counting it as a blip put every
// one-provider account on the fast cadence for good. CLICKING the gauge forces a fresh read of that
// provider's quota, and of auth — the click is the recheck. Hovering it does not: see QuotaGauge.

// How long the panel survives the pointer leaving the gauge: long enough to cross the gap into it (the account
// addresses in it are selectable) and back, the same grace ContextMeter's hover panel gives.
const HOVER_CLOSE_DELAY_MS = 150
// A forced recheck legitimately runs Claude Code's `/usage` CLI behind a cross-process lock (~27s worst
// case), so it gets a longer leash than a poll (lib/usage.ts POLL_TIMEOUT_MS).
const RECHECK_TIMEOUT_MS = 45_000
// The card's left edge beside the rail: the update panel's (RestartFrizzButton.tsx RIGHT_PANEL_GEOMETRY, its
// apex gap and tent), so the two cards at the rail's foot open at one x.
const RAIL_PANEL_OFFSET = 13

/**
 * Is there a percentage to show for this provider? Anything else — no reading yet, a signed-out account, an
 * unreachable usage endpoint — is NO DATA, and the dial draws no needle (maintainer 2026-08-19).
 *
 * A signed-out provider counts as no data: a signed-out account HAS no quota.
 */
function hasReading(quota: ProviderQuota | undefined, auth: ProviderAuth | undefined): boolean {
  if (auth === "signed-out") return false
  return !!quota && quota.status === "ok" && quota.windows.length > 0
}

/**
 * The provider and model new threads start on: the durable new-thread profile, under the SAME query key
 * useDispatchProfile reads and optimistically rewrites, so one fetch serves both and a new selection reaches the
 * gauge at once. An unset Claude model is the dispatch default, Opus (lib/dispatchPreferences.ts); an unset Codex
 * model needs no answer, since no Codex window is scoped to a model. An ACP agent reports nothing.
 */
export type GaugeBackend = AccountBackend | "antigravity" | "opencode"
export type GaugeModel = { backend: GaugeBackend; model: string | undefined }

const GAUGE_PROVIDER_LABEL: Record<GaugeBackend, string> = { ...PROVIDER_LABEL, antigravity: "Antigravity", opencode: "OpenCode" }

export function useSelectedModel(): GaugeModel | undefined {
  const preferences = useQuery({ queryKey: ["dispatchPreferencesGet"], queryFn: () => rpc.dispatchPreferencesGet() })
  const data = preferences.data
  if (!data || data.backend === "acp") return undefined
  return { backend: data.backend, model: data[data.backend]?.model ?? (data.backend === "claude" ? "opus" : undefined) }
}

/** The selected model in words for the label: "Opus" for a Claude alias, the slug for a Codex model. */
function modelWords(backend: GaugeBackend, model: string | undefined): string {
  if (!model || backend === "antigravity" || backend === "opencode") return GAUGE_PROVIDER_LABEL[backend]
  if (backend === "claude") return CLAUDE_MODELS.find((option) => option.value === model)?.label ?? model
  return model
}

/**
 * Where the gauge stands: the status row's 24px square (`row`), the project rail's 40×32 foot control (`rail`), or a row of
 * the labeled rail (`sidebar`), named "Usage" with the reading at its right.
 */
export type GaugePlacement = "row" | "rail" | "sidebar"

export function QuotaGauge({ placement = "row" }: { placement?: GaugePlacement }) {
  const selected = useSelectedModel()
  const backend = selected?.backend
  const model = selected?.model
  const antigravity = backend === "antigravity"
  const opencode = backend === "opencode"
  const subscription = backend === "claude" || backend === "codex"
  const queryClient = useQueryClient()
  const recheckInFlight = useRef<Promise<void> | null>(null)
  const [rechecking, setRechecking] = useState(false)
  // Each starts from the device's kept reading (lib/usage.ts), so the needle is there on the first frame rather
  // than once the first fetch lands. The query never rejects meaningfully: the server degrades each provider to
  // "unavailable".
  const quota = useQuery({
    ...quotaQuery(),
    refetchInterval: (query) => {
      const d = query.state.data
      const signedIn = queryClient.getQueryData<AuthSnapshot>(["authStatus"])
      // `?.` though the schema names both providers: this runs in an effect, so one missing entry (a stubbed
      // payload, a provider dropped from the snapshot) threw past every boundary and blanked the page under it.
      const degraded = !d || (["claude", "codex"] as const).some((b) => d[b]?.status !== "ok" && signedIn?.[b] !== "signed-out")
      return degraded ? 15_000 : 30_000
    },
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    enabled: subscription,
  })
  // Antigravity's own reading. The server holds one for five minutes (its limits are weekly), so this poll is a
  // cache read on all but one call in five.
  const antigravityQuota = useQuery({ ...antigravityQuery(), refetchInterval: 60_000, staleTime: 30_000, enabled: antigravity })
  // OpenCode's spend today. The server holds it for a minute.
  const opencodeUsage = useQuery({ ...opencodeQuery(), refetchInterval: 30_000, staleTime: 10_000, enabled: opencode })
  // The credential surface. Same cache key as the dispatch gate, so a sign-in from either place updates both.
  // Polled slowly; the click's refetch is the responsive path.
  const auth = useQuery({ ...authQuery(), refetchInterval: 120_000, staleTime: 30_000, refetchOnWindowFocus: true, enabled: subscription })
  // The panel is a HOVER PANEL (maintainer 2026-10-26). Until then it opened on a click alone, and the hover had only a native `title`, which the
  // browser shows after about a second and draws as a one-line system label.
  const [open, setOpen] = useState(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  // THE KEYBOARD'S WAY IN AND OUT. Focus on the gauge opens the panel and stays put, so Enter steps into it, where the
  // account rows are controls, and Escape steps back out. `entering` is an Enter that found the panel shut and
  // waits for it to mount; `leaving` is focus coming back to the gauge, which must not open it again.
  const entering = useRef(false)
  const leaving = useRef(false)
  const enterPanel = () => {
    entering.current = panel.current === null
    const first = panel.current?.querySelector<HTMLElement>("button:not(:disabled), [tabindex='0']")
    ;(first ?? panel.current)?.focus()
  }
  useEffect(() => () => clearTimeout(closeTimer.current), [])

  const recheck = () => {
    if (recheckInFlight.current || !backend) return
    setRechecking(true)
    const fresh = antigravity
      ? rpc.antigravityQuota({ force: true }, { signal: deadline(RECHECK_TIMEOUT_MS) })
        .then((reading) => { keepAntigravity(reading); queryClient.setQueryData(["antigravityQuota"], reading) })
      : opencode
        ? rpc.opencodeUsage({ force: true }, { signal: deadline(RECHECK_TIMEOUT_MS) })
          .then((reading) => { keepOpencode(reading); queryClient.setQueryData(["opencodeUsage"], reading) })
        : Promise.all([
          rpc.quota({ force: backend }, { signal: deadline(RECHECK_TIMEOUT_MS) })
            .then((snapshot) => { keepQuota(snapshot); queryClient.setQueryData(["quota"], snapshot) }),
          queryClient.refetchQueries({ queryKey: ["authStatus"] }),
        ])
    const request = fresh.then(() => {}).catch(() => {})
      .finally(() => {
        recheckInFlight.current = null
        setRechecking(false)
      })
    recheckInFlight.current = request
  }

  const reading = antigravity ? antigravityQuota.data : subscription ? quota.data?.[backend] : undefined
  const signedIn = subscription ? auth.data?.[backend] : undefined
  const window = backend && !opencode && hasReading(reading, signedIn)
    ? antigravity
      ? gaugeWindow(windowsMetering(reading!.windows, antigravityModelId(model) ?? ""), undefined)
      : gaugeWindow(reading!.windows, modelFamily(backend, model))
    : undefined
  const remaining = window ? remainingPercent(window) : undefined
  const spend = opencode && opencodeUsage.data?.status === "ok" ? dollars(opencodeUsage.data.cost ?? 0) : undefined
  const providerLabel = backend ? GAUGE_PROVIDER_LABEL[backend] : undefined
  const label = remaining !== undefined
    ? antigravity
      ? `${providerLabel} quota, ${window!.group ? `${window!.group}, ${window!.label}` : window!.label}: ${remaining}% remaining`
      : `${providerLabel} quota for ${modelWords(backend!, model)}: ${remaining}% remaining in the ${window!.label} window`
    : spend
      ? `${providerLabel} spend today: ${spend}`
      : "Usage"
  const level = remaining === undefined ? undefined : quotaTone(remaining)
  const tone = level && LEVEL_TEXT[level]

  const openNow = () => {
    clearTimeout(closeTimer.current)
    setOpen(true)
  }
  const closeSoon = () => {
    clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_DELAY_MS)
  }
  // A press on the gauge is the gauge's own gesture. Without this, Radix reads its pointerdown (and the focus it
  // moves) as an interaction OUTSIDE the panel and shuts the panel the hover just opened.
  const keepGaugeInteractions = (event: { detail: { originalEvent: Event }; preventDefault: () => void }) => {
    if (button.current?.contains(event.detail.originalEvent.target as Node)) event.preventDefault()
  }

  const dial = (size: number) => (
    <FuelGauge remaining={remaining} size={size} className={tone} identity={`${backend ?? ""}:${auth.data?.emails?.[backend as AccountBackend] ?? ""}:${window?.key ?? ""}`} />
  )
  const sidebar = placement === "sidebar"
  // Each placement's square and hit area is its neighbours': the gear's and reload's in the status row
  // (lib/statusRow.ts), the rail's control squares, and the labeled rail's rows (lib/railControls.ts).
  const square = sidebar ? `${SIDEBAR_ROW} ${SIDEBAR_HIT_USAGE} text-muted-80` : placement === "rail" ? `${RAIL_ACTION} ${RAIL_HIT_USAGE}` : STATUS_ROW_ACTION

  return (
    // ANCHOR + a plain button, NOT PopoverTrigger: a Trigger toggles, so the click that follows a hover would shut
    // the panel the hover opened. Owning the state keeps one meaning per gesture — pointing opens, clicking opens
    // and rechecks, leaving (or Escape, or a click elsewhere) shuts.
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        {/* No `title`: the panel is the hover's answer, and a native tooltip would arrive a second later on top
            of it. Lit while its panel is open, as a hovered control is. */}
        <button
          ref={button}
          type="button"
          data-quota-gauge={backend ?? ""}
          data-gauge-placement={placement}
          data-quota-window={window?.key}
          data-remaining={remaining}
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          // POINTER-typed, as RecurringPromptControl's preview is: a touch tap goes straight to the click, which
          // opens the panel and rechecks, instead of painting a hover under the finger.
          onPointerEnter={(event) => { if (event.pointerType !== "touch") openNow() }}
          onPointerLeave={(event) => { if (event.pointerType !== "touch") closeSoon() }}
          // Keyboard reaches the same panel the pointer does: tab to the gauge and the breakdown shows.
          onFocus={() => { if (!leaving.current) openNow() }}
          onClick={(event) => {
            openNow()
            if (event.detail === 0) enterPanel() // no pointer pressed it: Enter, Space or a screen reader
            // The CLICK is the recheck — a true server-side cache bypass, not a replay of the last cached failure
            // with a decorative spinner. The hover is not: it shows the reading the 30s poll already holds,
            // because a forced Claude read spends the usage endpoint's per-token budget (about one request in
            // five minutes, shared with every Claude Code session on the machine) and a forced Codex read starts
            // a `codex app-server`. Passing the pointer over the gauge must not cost either.
            recheck()
          }}
          className={`${square} ${placement === "row" ? "aria-expanded:bg-hover-strong" : "aria-expanded:bg-elevated"} aria-expanded:text-fg`}
        >
          {sidebar ? (
            <>
              <span className={SIDEBAR_ICON_SLOT}>{dial(SIDEBAR_ICON)}</span>
              <span className="flex-1 text-left">Usage</span>
              {/* The reading the dial points at, for a row with the room to print it: the number turns amber and
                  red with the dial. OpenCode, which has no limit to read, prints what it spent today. The `%`
                  paints 0.94px inside its box, so `-mr-px` puts the ink on the right edge of the project rows'
                  count badges above it (measured 2026-12-09, sans 13px: 206.06px against 207px). */}
              <span data-gauge-reading="" className={`-mr-px shrink-0 tabular-nums ${tone ?? ""}`}>
                {remaining !== undefined ? `${remaining}%` : spend}
              </span>
            </>
          ) : dial(placement === "rail" ? RAIL_ICON : STATUS_ROW_ICON)}
        </button>
      </PopoverAnchor>
      {/* Beside the rail it opens to the right, out over the page, growing up from the window's foot as the update
          panel does. From the status row it drops over the prompt box, from the row's right end, where the icons
          are. The panel is the usage card every surface shares (UsageCard.tsx), led by the new-thread model's
          provider. */}
      <PopoverContent
        side={placement === "row" ? "bottom" : "right"}
        align="end"
        sideOffset={placement === "row" ? undefined : RAIL_PANEL_OFFSET}
        data-quota-panel={backend ?? ""}
        data-scroll-view="one"
        aria-label="Usage"
        onMouseEnter={openNow}
        onMouseLeave={closeSoon}
        onInteractOutside={keepGaugeInteractions}
        // Hover opened it, so focus stays where the operator left it: pulling focus into the panel would steal
        // the caret from the prompt box the pointer merely passed over. Enter on a shut panel is the one that asks.
        ref={panel}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (entering.current) enterPanel()
        }}
        onEscapeKeyDown={(event) => {
          event.stopPropagation() // this panel's Escape, not the window's (ui/Popover.tsx)
          // <body> too: the button a pick just grayed out has let go of its focus.
          leaving.current = document.activeElement === document.body || (panel.current?.contains(document.activeElement) ?? false)
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (leaving.current) button.current?.focus()
          leaving.current = false
        }}
        // Any provider can bring an account list, not just the one the dial reads. Give addresses room beside
        // the countdowns, up to the space Radix found on this side of the anchor: a list with one window needs
        // less of it, and at the two-window width left a wide gap between each address and its number. The second
        // selector names both attributes so it outranks the first when one panel holds both kinds of list.
        // NO SCROLLBAR, as on the app's other small panels: the lane reserved for one stopped every divider 8px
        // short of the right border and left 20px beside the plan pill to the left edge's 12.
        className="w-80 has-[[data-helper-accounts]]:w-96 has-[[data-helper-accounts][data-account-columns='2']]:w-[32rem] max-w-[var(--radix-popover-content-available-width)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto scrollbar-none p-0 text-fg [&>*+*]:border-t [&>*+*]:border-border"
      >
        <UsageCard phone={false} lead={backend} activeModel={model} reading={window?.key} rechecking={rechecking && backend ? backend : undefined} />
      </PopoverContent>
    </Popover>
  )
}

/**
 * The dial, in lucide's 24-unit grid and pen at whatever size its neighbours are drawn, so it weighs what the
 * gear and the reload arrows beside it weigh. The lit arc and the needle carry the reading; the track behind them
 * stays faint so an empty tank still reads as a gauge rather than as a stray tick. With no reading it is the track
 * and the hub alone. Color is spent only in the warn zone (amber) and when nearly empty (the danger color), and
 * the caller passes that tone, since its number turns with it; a healthy tank takes its control's own tone.
 */
export function FuelGauge({ remaining: reading, size, identity, className }: {
  remaining: number | undefined
  size: number
  /** Whose reading on which window: a change of either swings the needle at once, rather than gliding from
   *  another reading's level (lib/glide.ts). */
  identity: string
  className?: string
}) {
  // A fresh reading swings the needle and the lit arc on the usage card's own glide (2026-12-01).
  const remaining = useGlide(reading ?? 0, identity)
  const level = gaugeAngle(remaining)
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      aria-hidden="true"
      data-fuel-gauge=""
      data-empty={reading === undefined || undefined}
      className={className}
    >
      <path data-gauge-track="" d={gaugeArc(GAUGE.start, GAUGE.start + GAUGE.sweep)} opacity={0.42} />
      {reading !== undefined && remaining >= 0.5 && <path data-gauge-level="" d={gaugeArc(GAUGE.start, level)} />}
      {reading !== undefined && <path data-gauge-needle="" d={gaugeNeedle(remaining)} />}
      <circle data-gauge-hub="" cx={GAUGE.cx} cy={GAUGE.cy} r={GAUGE.hub} fill="currentColor" stroke="none" />
    </svg>
  )
}

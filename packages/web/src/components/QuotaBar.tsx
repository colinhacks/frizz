import { useEffect, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CircleDollarSign } from "lucide-react"
import { antigravityModelId, type AccountBackend, type AuthSnapshot, type ProviderAuth, type ProviderQuota } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { UsageCard, dollars } from "./UsageCard.tsx"
import type { MarkPanel } from "./AgentMarks.tsx"
import { Popover, PopoverAnchor, PopoverContent } from "./ui/Popover.tsx"
import { PROVIDER_LABEL } from "../lib/signIn.ts"
import { CLAUDE_MODELS } from "../lib/options.ts"
import { GAUGE_GLYPH, GAUGE_MARK, PHONE_GAUGE_MARK, PHONE_GAUGE_SIZE } from "../lib/iconRhythm.ts"
import { GAUGE, HEALTHY_MIN, gaugeAngle, gaugeArc, gaugeNeedle, gaugeWindow, modelFamily, remainingPercent, windowsMetering } from "../lib/quotaGauge.ts"
import { useGlide } from "../lib/glide.ts"
import { antigravityQuery, authQuery, deadline, keepAntigravity, keepOpencode, keepQuota, opencodeQuery, quotaQuery } from "../lib/usage.ts"

// THE FUEL GAUGE — the quota readout beside the prompt box's model chip (AgentMarks.tsx): ONE gauge for the
// model that box has selected, its needle and lit arc standing at the quota that model has left. Pointing
// at it opens the usage card (UsageCard.tsx, the same card the phone's Settings draws) at once, led by this
// box's provider; clicking it rechecks.
//
// It was two chips until 2026-10-26, a provider mark and a 9px percentage for each of Claude and Codex
// side by side, whichever model you were about to use (maintainer: "the usage should look like a fuel
// gauge and it should actually change to reflect the remaining usage. it should show usage for the model
// that's currently selected in the prompt box"). Which window it reads — the 5h one, until a longer cap
// binding the model runs low — and why, is lib/quotaGauge.ts gaugeWindow.
//
// The gauge renders ONLY when it has a reading to show (see hasReading): a signed-out account, an
// unreachable usage endpoint and an ACP agent — which reports no quota at all — draw nothing. The first
// fetch no longer does: every reading starts from the one the device kept (lib/usage.ts).
//
// OPENCODE reports no limits, so a box on OpenCode has no dial. It wears a spend mark instead (2026-12-01),
// whose panel leads with what OpenCode spent today (rpc.opencodeUsage).
//
// ANTIGRAVITY's reading is its own query (rpc.antigravityQuota), made only by a gauge standing on an
// Antigravity model: answering it runs `agy`, which a box on Claude or Codex has no reason to start. It
// has no account entry (Frizz reads no Antigravity credential), and its windows say which models each
// meters by list rather than by key (lib/quotaGauge.ts windowsMetering).
// The sign-in door is the composer's dispatch gate (submitting a thread on a signed-out backend opens the
// sign-in modal) and the `/login` alias.
//
// Quota is ACCOUNT-global, and the gauge rode the global status row above the box for that reason until
// 2026-11-06. What it shows is decided by the model chip, though, so it now stands beside the chip
// (maintainer: "those things' behavior is obviously modified by the selected model"). A new-thread box follows
// the same durable new-thread profile the selector writes (useDispatchProfile): that write updates the cache
// before it reaches the server, so the gauge swings in the same frame the selection changes. A thread's box
// follows the thread's own model.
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

// How long the panel survives the pointer leaving the gauge: long enough to cross the panel's 6px offset
// into it (the account address in it is selectable) and back, the same grace ContextMeter's hover panel gives.
const HOVER_CLOSE_DELAY_MS = 150
// A forced recheck legitimately runs Claude Code's `/usage` CLI behind a cross-process lock (~27s worst
// case), so it gets a longer leash than a poll (lib/usage.ts POLL_TIMEOUT_MS).
const RECHECK_TIMEOUT_MS = 45_000

/**
 * Is there a percentage to show for this provider? Anything else — no reading yet, a signed-out
 * account, an unreachable usage endpoint — is NO DATA, and a readout with no data renders nothing at all
 * (maintainer 2026-08-19: "if there's no data available for a given agent, then it should just be
 * entirely hidden instead of showing an em dash"). An em dash occupied a readout's worth of space to
 * say a readout was missing, which is the noisiest way to say nothing.
 *
 * A signed-out provider counts as no data: a signed-out account HAS no quota.
 */
function hasReading(quota: ProviderQuota | undefined, auth: ProviderAuth | undefined): boolean {
  if (auth === "signed-out") return false
  return !!quota && quota.status === "ok" && quota.windows.length > 0
}

/**
 * The provider and model the prompt box will start its next thread on: the durable new-thread profile,
 * under the SAME query key useDispatchProfile reads and optimistically rewrites, so one fetch serves
 * both and a new selection reaches the gauge at once. An unset Claude model is the dispatch default,
 * Opus (lib/dispatchPreferences.ts); an unset Codex model needs no answer, since no Codex window is
 * scoped to a model. An ACP agent reports nothing, so it has no mark.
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

/** The selected model in words for the tooltip: "Opus" for a Claude alias, the slug for a Codex model. */
function modelWords(backend: GaugeBackend, model: string | undefined): string {
  if (!model || backend === "antigravity" || backend === "opencode") return GAUGE_PROVIDER_LABEL[backend]
  if (backend === "claude") return CLAUDE_MODELS.find((option) => option.value === model)?.label ?? model
  return model
}

export function QuotaGauge({ selected, side, panel, phone = false }: {
  selected: GaugeModel
  side: "top" | "bottom"
  panel: MarkPanel
  /** The phone's new-thread tool row (PhoneNewThreadFacts.tsx): a tap opens and shuts the usage card, which is
   *  drawn at the phone's scale, and never takes the prompt's focus. See the click handler below. */
  phone?: boolean
}) {
  const { backend, model } = selected
  const antigravity = backend === "antigravity"
  const opencode = backend === "opencode"
  const subscription = !antigravity && !opencode
  const queryClient = useQueryClient()
  const recheckInFlight = useRef<Promise<void> | null>(null)
  const [rechecking, setRechecking] = useState(false)
  // Each starts from the device's kept reading (lib/usage.ts), so the gauge is there on the first frame
  // rather than appearing once the first fetch lands. The query never rejects meaningfully: the server
  // degrades each provider to "unavailable".
  const quota = useQuery({
    ...quotaQuery(),
    refetchInterval: (query) => {
      const d = query.state.data
      const signedIn = queryClient.getQueryData<AuthSnapshot>(["authStatus"])
      // `?.` though the schema names both providers: this runs in an effect, so one missing entry (a
      // stubbed payload, a provider dropped from the snapshot) threw past every boundary and blanked the
      // page under it — every queue-card fixture from 2026-11-06, when the gauge joined the prompt box.
      const degraded = !d || (["claude", "codex"] as const).some((b) => d[b]?.status !== "ok" && signedIn?.[b] !== "signed-out")
      return degraded ? 15_000 : 30_000
    },
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    enabled: subscription,
  })
  // Antigravity's own reading. The server holds one for five minutes (its limits are weekly), so this
  // poll is a cache read on all but one call in five.
  const antigravityQuota = useQuery({ ...antigravityQuery(), refetchInterval: 60_000, staleTime: 30_000, enabled: antigravity })
  // OpenCode's spend today. The server holds it for a minute.
  const opencodeUsage = useQuery({ ...opencodeQuery(), refetchInterval: 30_000, staleTime: 10_000, enabled: opencode })
  // The credential surface. Same cache key as the dispatch gate, so a sign-in from either place
  // updates both. Polled slowly; the click's refetch is the responsive path.
  const auth = useQuery({ ...authQuery(), refetchInterval: 120_000, staleTime: 30_000, refetchOnWindowFocus: true, enabled: subscription })
  // The panel is a HOVER PANEL (maintainer 2026-10-26: "we need an immediate popover to show on the
  // usage gauge when hovered"). Until then it opened on a click alone, and the hover had only a native
  // `title`, which the browser shows after about a second and draws as a one-line system label.
  const { open, neighbourOpen, setOpen } = panel
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => () => clearTimeout(closeTimer.current), [])

  const recheck = () => {
    if (recheckInFlight.current) return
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

  // OpenCode has no window to read, so its mark is the spend glyph rather than a dial, drawn once there is a
  // reading for its panel to show.
  const spend = opencode ? opencodeUsage.data : undefined
  const reading = antigravity ? antigravityQuota.data : subscription ? quota.data?.[backend] : undefined
  const signedIn = subscription ? auth.data?.[backend] : undefined
  if (opencode ? spend?.status !== "ok" : !hasReading(reading, signedIn)) return null
  const window = opencode ? undefined : antigravity
    ? gaugeWindow(windowsMetering(reading!.windows, antigravityModelId(model) ?? ""), undefined)!
    : gaugeWindow(reading!.windows, modelFamily(backend, model))!
  const remaining = window ? remainingPercent(window) : undefined
  const words = modelWords(backend, model)
  const providerLabel = GAUGE_PROVIDER_LABEL[backend]

  // A pointer or focus passing by leaves the plug's open menu alone (AgentMarks.tsx); only a click takes over.
  const openNow = () => {
    clearTimeout(closeTimer.current)
    if (!neighbourOpen) setOpen(true)
  }
  const closeSoon = () => {
    clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_DELAY_MS)
  }
  // A press on the gauge is the gauge's own gesture. Without this, Radix reads its pointerdown (and the
  // focus it moves) as an interaction OUTSIDE the panel and shuts the panel the hover just opened.
  const keepGaugeInteractions = (event: { detail: { originalEvent: Event }; preventDefault: () => void }) => {
    if (button.current?.contains(event.detail.originalEvent.target as Node)) event.preventDefault()
  }

  return (
    // ANCHOR + a plain button, NOT PopoverTrigger: a Trigger toggles, so the click that follows a hover
    // would shut the panel the hover opened. Owning the state keeps one meaning per gesture — pointing
    // opens, clicking opens and rechecks, leaving (or Escape, or a click elsewhere) shuts.
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        {/* The paperclip's hover fill at the chip's height (lib/iconRhythm.ts AGENT_MARKS), lit while its
            panel is open. No `title`: the panel is the hover's answer, and a native tooltip
            would arrive a second later on top of it. */}
        <button
          ref={button}
          type="button"
          data-quota-gauge={backend}
          data-quota-window={window?.key}
          data-remaining={remaining}
          aria-label={opencode
            ? `${providerLabel} spend today: ${dollars(spend!.cost ?? 0)}`
            : antigravity
              ? `${providerLabel} quota, ${window!.group ? `${window!.group}, ${window!.label}` : window!.label}: ${remaining}% remaining`
              : `${providerLabel} quota for ${words}: ${remaining}% remaining in the ${window!.label} window`}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-quiet={neighbourOpen || undefined}
          // POINTER-typed, as RecurringPromptControl's preview is: a touch tap goes straight to the
          // click, which opens the panel and rechecks, instead of painting a hover under the finger.
          onPointerEnter={(event) => { if (event.pointerType !== "touch") openNow() }}
          onPointerLeave={(event) => { if (event.pointerType !== "touch") closeSoon() }}
          // Keyboard reaches the same panel the pointer does: tab to the gauge and the breakdown shows.
          onFocus={openNow}
          // THE PHONE'S TAP KEEPS THE KEYBOARD UP: a press that moved focus here would blur the prompt, iOS
          // would drop the keyboard, and the page would reflow under the panel as it opened. The model chip
          // and Start hold the caret the same way.
          onMouseDown={phone ? (event) => event.preventDefault() : undefined}
          onClick={() => {
            clearTimeout(closeTimer.current)
            // A phone has no hover, so its tap is the hover's LOOK, not the desktop click's recheck: it shows
            // the reading the poll already holds and spends no forced read, which would cost the usage
            // endpoint's per-token budget (or a `codex app-server`) every time someone glanced at the gauge. A
            // second tap shuts the panel, as a tap outside it does.
            if (phone) {
              setOpen(!open)
              return
            }
            setOpen(true)
            // The CLICK is the recheck — a true server-side cache bypass, not a replay of the last cached
            // failure with a decorative spinner. The hover is not: it shows the reading the 30s poll
            // already holds, because a forced Claude read spends the usage endpoint's per-token budget
            // (about one request in five minutes, shared with every Claude Code session on the machine)
            // and a forced Codex read starts a `codex app-server`. Passing the pointer over the gauge
            // must not cost either.
            recheck()
          }}
          className={phone ? PHONE_GAUGE_MARK : GAUGE_MARK}
        >
          {remaining === undefined
            ? <CircleDollarSign {...GAUGE_GLYPH} size={phone ? PHONE_GAUGE_SIZE : GAUGE_GLYPH.size} aria-hidden data-spend-mark="" />
            : <FuelGauge remaining={remaining} identity={`${backend}:${auth.data?.emails?.[backend as AccountBackend] ?? ""}:${window!.key}`} size={phone ? PHONE_GAUGE_SIZE : undefined} />}
        </button>
      </PopoverAnchor>
      {/* Hangs from the gauge's left edge: the gauge sits at the left of the box's footer, so the panel
          stays over the box. Which way it opens is the box's to say (AgentMarks.tsx). The panel is the
          usage card every surface shares (UsageCard.tsx), led by this box's provider. */}
      <PopoverContent
        side={side}
        align="start"
        data-quota-panel={backend}
        aria-label="Usage"
        onMouseEnter={openNow}
        onMouseLeave={closeSoon}
        onInteractOutside={keepGaugeInteractions}
        // Hover opened it, so focus stays where the operator left it: pulling focus into the panel would
        // steal the caret from the prompt box the pointer merely passed over on its way up.
        onOpenAutoFocus={(event) => event.preventDefault()}
        // On a phone no press inside the card takes the prompt's focus either: its "Also signed in" fold is a
        // button, and a tap that blurred the prompt would drop the keyboard and reflow the page under the card.
        onMouseDown={phone ? (event) => event.preventDefault() : undefined}
        // The account helper's list puts addresses beside a reading, which needs the wider panel (#156). A
        // phone draws the card at its own type scale (UsageCard's PHONE), which needs the room as well.
        className={`${phone || reading?.helperAccounts?.accounts.length ? "w-[min(18rem,calc(100vw-1.5rem))]" : "w-[min(17rem,calc(100vw-1.5rem))]"} overflow-hidden p-0 text-fg [&>*+*]:border-t [&>*+*]:border-border`}
      >
        <UsageCard phone={phone} lead={backend} reading={window?.key} rechecking={rechecking ? backend : undefined} />
      </PopoverContent>
    </Popover>
  )
}

/**
 * The dial. The lit arc and the needle carry the reading; the track behind them stays faint so an
 * empty tank still reads as a gauge rather than as a stray tick. Colour is spent only where the old
 * chip spent it — amber in the warn zone, the danger colour when nearly empty — and a healthy tank takes
 * the mark's own icon tone from the button around it, so it hovers to full fg like its neighbours.
 */
export function FuelGauge({ remaining: reading, identity, size = GAUGE_GLYPH.size }: {
  remaining: number
  /** The drawn box: the phone's tool row draws it at PHONE_GAUGE_SIZE. */
  size?: number
  /** Whose reading on which window: a change of either swings the needle at once, rather than gliding
   *  from another reading's level (lib/glide.ts). */
  identity: string
}) {
  // A fresh reading swings the needle and the lit arc on the usage card's own glide (2026-12-01), and the tone
  // follows the gliding level, so the dial turns amber as the needle crosses into the warn zone.
  const remaining = useGlide(reading, identity)
  const level = gaugeAngle(remaining)
  const shown = Math.round(remaining)
  const tone = shown <= 8 ? "text-danger" : shown <= HEALTHY_MIN ? "text-accent" : undefined
  return (
    // The paperclip's scale and pen (lib/iconRhythm.ts GAUGE_GLYPH): the viewBox draws the 24-unit dial smaller
    // inside an even box.
    <svg
      viewBox={GAUGE_GLYPH.viewBox}
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={GAUGE_GLYPH.strokeWidth}
      strokeLinecap="round"
      aria-hidden="true"
      data-fuel-gauge=""
      className={tone}
    >
      <path data-gauge-track="" d={gaugeArc(GAUGE.start, GAUGE.start + GAUGE.sweep)} opacity={0.42} />
      {remaining >= 0.5 && <path data-gauge-level="" d={gaugeArc(GAUGE.start, level)} />}
      <path data-gauge-needle="" d={gaugeNeedle(remaining)} />
      <circle data-gauge-hub="" cx={GAUGE.cx} cy={GAUGE.cy} r={GAUGE.hub} fill="currentColor" stroke="none" />
    </svg>
  )
}

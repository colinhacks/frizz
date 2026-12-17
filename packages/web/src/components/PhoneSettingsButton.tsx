import { Settings as SettingsIcon } from "lucide-react"
import { store } from "../store.ts"
import { useSupervisorStatus } from "../api/supervisorStatus.ts"
import { canUpdateRestart } from "../api/restart.ts"
import { updateNews, useUpdateRestart } from "./RestartFrizzButton.tsx"
import { bootViewFraction } from "./BootProgress.tsx"

// THE PHONE HEADER'S GEAR, ONE COPY FOR EVERY PHONE PAGE THAT DRAWS IT: the board (MobileBoard) and the
// Projects page (ProjectGrid MobileProjectList). They were two copies until 2026-12-03, and #175 moved the
// board's 3px toward the screen's edge and left the Projects page's where it was, so going from a board
// to the Projects page nudged the gear sideways; the Projects page's gear also never lit for an update.
// Its row pads its right edge by 2px (`pr-0.5`) on both pages, which mobileThreadBack.e2e.test.ts checks.

// THE HEADER'S BUTTONS REACH ITS EDGES. The ‹ and the gear are 44px circles in the 56px row, so a tap 6px
// above or below either hit nothing until 2026-11-30. Each takes the row's full height through a
// transparent `::before`, and the 2px to its own edge of the screen.
export const PHONE_HEADER_HIT_Y = "before:absolute before:-inset-y-1.5"

// NEIGHBORING HEADER BUTTONS SPLIT THE TARGET THEY SHARE AT THE MIDDLE (2026-12-17). The label tag, the
// search and the gear draw their 44px circles 37-38px apart on negative margins, so their ink stands 19.5px
// apart as the ‹ and the project's mark do (MobileBoard's search comment). Each pair of circles overlaps by
// 6-7px, and the later button, drawn on top, took all of it, so a tap 4px nearer the glass than the gear
// opened Settings. So the button's own box takes no taps (this class) and its `::before` is the whole target,
// inset by half the overlap on each side it shares: tag | search 3 / 3, search | gear 3.5 / 3.5. Each seam
// then sits at the midpoint between the two icons' ink (measured at 390px, Chromium and WebKit), and the ink
// rhythm is untouched. Each inset applies only beside its neighbor (`[[data-…]+&]`): the search with no tag
// drawn, and the Projects page's gear, keep their whole left edge.
export const PHONE_HEADER_HIT_SPLIT = "pointer-events-none before:pointer-events-auto"

// The gear's update dot. Placed from the gear's PAINTED ink, not its box (dsf-8 pixel scan, dark,
// 2026-10-08): lucide's six-tooth Settings at 21px paints 17.4 × 19.1px, and its upper-right teeth sit
// at 0° and 60°, so the 45° notch between them is empty. A 5px dot at right/top 9.5/10.5px sits in that
// notch with 1.73px of clearance to the nearest tooth, about one pen width (1.9 × 21/24 = 1.66px), so it
// reads as attached to the gear without touching it. 6px out-weighed the gear's stroke; 4px read as a
// speck at this glyph size; a bg-coloured ring to cut it out of the teeth notched a tooth instead.
// Re-measure if the gear's size or stroke moves.
const GEAR_DOT = "pointer-events-none absolute right-[9.5px] top-[10.5px] size-[5px] rounded-full bg-accent"

// THE GEAR WHILE AN UPDATE GETS READY (2026-12-02). Tapping Update in Settings starts a download that runs
// with the sheet closed, and once the sheet was closed nothing on the board said so: the gear kept its
// still dot until the restart overlay cut in. Now a thin ring circles the gear and fills with the
// download, as the desktop button's ring does (RestartFrizzButton.tsx PrepareRing); with no total yet a
// quarter arc turns instead. It circles the whole gear rather than wearing a ring on the dot, which has no
// room in the teeth's notch (GEAR_DOT above). 30px across, so its 1.5px pen clears the gear's 19.1px of
// ink by about 4px a side and stays inside the 44px press.
const GEAR_RING_RADIUS = 14.25
const GEAR_RING_CIRCUMFERENCE = 2 * Math.PI * GEAR_RING_RADIUS
function GearPrepareRing({ fraction }: { fraction: number | undefined }) {
  const known = typeof fraction === "number"
  const filled = known ? Math.max(0.02, Math.min(1, fraction)) : 0.25
  return (
    <svg
      aria-hidden="true"
      data-mobile-update-ring={known ? Math.round(filled * 100) : "indeterminate"}
      viewBox="0 0 30 30"
      className={`pointer-events-none absolute inset-0 m-auto size-[30px] -rotate-90 ${known ? "" : "animate-spin motion-reduce:animate-none"}`}
    >
      <circle cx="15" cy="15" r={GEAR_RING_RADIUS} fill="none" stroke="currentColor" strokeOpacity="0.16" strokeWidth="1.5" />
      <circle
        cx="15"
        cy="15"
        r={GEAR_RING_RADIUS}
        fill="none"
        className="stroke-accent transition-[stroke-dashoffset] duration-[400ms]"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeDasharray={GEAR_RING_CIRCUMFERENCE}
        strokeDashoffset={GEAR_RING_CIRCUMFERENCE * (1 - filled)}
      />
    </svg>
  )
}

/** The header's gear: opens Settings, and wears the update's dot or its download ring. */
export function PhoneSettingsButton() {
  // Any update the launcher names lights the gear, a patch included, as it lights the Settings row the
  // gear opens: the gear is the phone's only sign of an update (updateNews has the rule and its history).
  const supervisor = useSupervisorStatus().data ?? null
  const updateBadge = updateNews({ update: canUpdateRestart(supervisor), version: supervisor?.version, updateVersion: supervisor?.updateVersion }) !== "none"
  // AN UPDATE UNDER WAY WEARS THE RING FROM THE TAP TO THE RELOAD (2026-12-04), from this tab or another,
  // read off the same state as the Settings row's "Updating…" (RestartFrizzButton.tsx updateInFlight). It
  // read the launcher's download view alone until then, which arrives a poll or more after the tap and
  // is gone again while the new build starts, so a sheet closed in either gap showed the still dot.
  // Without a download to measure, the ring turns.
  const { preparing, busy } = useUpdateRestart()
  return (
    <button
      type="button"
      aria-label={preparing ? `Settings, ${preparing.title}` : busy ? "Settings, updating" : updateBadge ? "Settings, update available" : "Settings"}
      data-mobile-settings
      onClick={() => (store.showSettings = true)}
      className={`relative flex size-[44px] shrink-0 items-center justify-center rounded-full text-fg/85 active:bg-hover-strong ${PHONE_HEADER_HIT_Y} ${PHONE_HEADER_HIT_SPLIT} before:left-0 before:right-[-2px] [[data-mobile-search]+&]:before:left-[3.5px]`}
    >
      <SettingsIcon size={21} strokeWidth={1.9} />
      {preparing || busy ? (
        <GearPrepareRing fraction={preparing ? bootViewFraction(preparing) : undefined} />
      ) : updateBadge ? (
        <span data-mobile-update-notification aria-hidden className={GEAR_DOT} />
      ) : null}
    </button>
  )
}

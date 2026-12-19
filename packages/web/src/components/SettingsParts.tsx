import { ChevronRight } from "lucide-react"
import type { ReactNode } from "react"
import { SegmentedControl, type SegmentedOption } from "./ui/SegmentedControl.tsx"
import { Switch } from "./ui/Switch.tsx"

// THE PARTS EVERY SETTINGS ROW IS BUILT FROM, on the phone's sheet and in the desktop drawer alike
// (2026-12-01 redesign). One anatomy for every setting: its name, a line saying what it does, and its
// control on the right, in a card per group under a sentence-case group label. The two surfaces differ
// only in scale — a phone row is 52px tall at 15.5px with a 51×31 switch, a desktop row 13px with a
// 34×20 one — so each part takes `phone` and nothing else.
//
// The line under the name replaced the "?" tooltip each drawer field carried: a phone cannot hover, so
// the phone page explained nothing at all, and on the desktop the "why" sat one hover away from a label
// that did not say what the setting did.

export function SettingsGroup({ label, phone, children }: { label: string; phone: boolean; children: ReactNode }) {
  return (
    <section data-settings-group={label}>
      <h2 className={`m-0 font-semibold text-muted ${phone ? "px-1 pb-[7px] pt-[22px] text-[13px] leading-[18px]" : "px-0.5 pb-[7px] pt-5 text-[12px] leading-4"}`}>{label}</h2>
      {/* A rule between rows, inset from the left as a list's is: drawn by the row after it, so the
          first row and a row standing alone carry none. */}
      <div className={`overflow-hidden rounded-xl border border-border ${phone ? "bg-panel" : "bg-panel-2"} [&>*+*]:border-t [&>*+*]:border-border`}>
        {children}
      </div>
    </section>
  )
}

export function SettingsRow({
  label,
  description,
  control,
  phone,
  setting,
  leading,
  tone = "default",
  onPress,
  href,
  hrefLabel,
  below,
}: {
  label: ReactNode
  description?: ReactNode
  control?: ReactNode
  phone: boolean
  /** `data-setting`, the handle a test or a script finds the row by. */
  setting: string
  leading?: ReactNode
  tone?: "default" | "danger"
  /**
   * The whole row is the control's target: a press anywhere on it does what its control does. A switch's
   * row toggles the switch, as the snooze row's tap anywhere opens its list (PhonePickerControl) and a
   * two-choice row's moves to the other choice (SettingsChoiceRow).
   */
  onPress?: () => void
  /** The whole row opens this page in a new tab, and its control still takes its own press. */
  href?: string
  /** The link's accessible name: unlike a press, the link is a target of its own. */
  hrefLabel?: string
  /**
   * A control too wide for the row's right edge (the palette's tiles), drawn under the name and its line
   * across the row's full width. A row with one takes no `control`, press or link.
   */
  below?: ReactNode
}) {
  if (below !== undefined) {
    return (
      <div data-setting={setting} className={phone ? "px-[14px] py-2.5" : "px-[14px] py-[11px]"}>
        {leading}
        <div className={`${phone ? "text-[15.5px] leading-[21px]" : "text-[13px] font-medium leading-[18px]"} text-fg`}>{label}</div>
        {description ? (
          <div className={`mt-0.5 text-muted ${phone ? "text-[13px] leading-[17px]" : "text-[12px] leading-4"}`}>{description}</div>
        ) : null}
        <div className={phone ? "mt-3" : "mt-2.5"}>{below}</div>
      </div>
    )
  }
  const whole = onPress !== undefined || href !== undefined
  // Under everything else in the row. A press is hidden from assistive tech: the control itself stays the
  // one thing a keyboard or a screen reader reaches, with its own name. A link is a target of its own and
  // is reached as one. The pressed tint is a phone's only feedback that the tap landed; the desktop hovers.
  const surface = `absolute inset-0 cursor-pointer outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-focus ${phone ? "active:bg-hover" : "hover:bg-hover"}`
  return (
    <div
      data-setting={setting}
      // A row that is one target reads as one control: a long press holds it, and selects none of its text
      // (styles.css, `data-press-row`).
      data-press-row={whole ? "" : undefined}
      // A WHOLE ROW'S TAPS GO TO ITS SURFACE OR ITS CONTROL, never to what is drawn between them. Anything in
      // the label that paints above the surface took the tap and did nothing with it: the GitHub row's ↗ is
      // moved by `translate`, which lifts it over the link, so a tap on the arrow that says "opens GitHub"
      // opened nothing (2026-12-18). Everything but the surface lets the tap through, and the control takes
      // back the end of the row it owns (SettingsControlEnd).
      className={`relative flex items-center ${whole ? "[&>:not([data-setting-press])]:pointer-events-none" : ""} ${phone ? "min-h-[52px] gap-3 px-[14px] py-2.5" : "min-h-[50px] gap-4 px-[14px] py-[11px]"}`}
    >
      {href !== undefined ? (
        <a aria-label={hrefLabel} href={href} target="_blank" rel="noreferrer" data-setting-press className={surface} />
      ) : onPress !== undefined ? (
        <span aria-hidden data-setting-press onClick={onPress} className={surface} />
      ) : null}
      {leading}
      <div className="min-w-0 flex-1">
        <div className={`${phone ? "text-[15.5px] leading-[21px]" : "text-[13px] font-medium leading-[18px]"} ${tone === "danger" ? "text-danger" : "text-fg"}`}>{label}</div>
        {description ? (
          <div className={`mt-0.5 text-muted ${phone ? "text-[13px] leading-[17px]" : "text-[12px] leading-4"}`}>{description}</div>
        ) : null}
      </div>
      {control ? <SettingsControlEnd phone={phone}>{control}</SettingsControlEnd> : null}
    </div>
  )
}

/**
 * THE END OF A ROW BELONGS TO ITS CONTROL (2026-12-19): a tap anywhere from 8px before a button, a switch or
 * a segment to the row's right edge, and from its top to its bottom, is that control's. Each used to reach a
 * few pixels past its own shape, so a thumb a little off Sign out opened the GitHub profile, and beside a
 * Theme segment it did nothing.
 *
 * This box takes in the row's padding on those three sides and gives it back as negative margins, so nothing
 * drawn moves. styles.css `[data-row-end]` then stretches the control's target over it, which is why no
 * control here carries a target of its own.
 */
export function SettingsControlEnd({ phone, children }: { phone: boolean; children: ReactNode }) {
  return (
    <div data-row-end className={`-ml-2 -mr-[14px] flex shrink-0 items-center self-stretch pl-2 pr-[14px] ${phone ? "-my-2.5 py-2.5" : "-my-[11px] py-[11px]"}`}>
      {children}
    </div>
  )
}

/**
 * A few choices side by side, as a row. With exactly TWO of them a press anywhere on the row moves to the other,
 * as a switch's row does (2026-12-19): the row then has one thing to do wherever it is pressed. With three or
 * more it would have to guess, so only the segments take a press. A press on a segment picks that one.
 */
export function SettingsChoiceRow<V extends string>({ value, options, onChange, name, ...row }: {
  value: V
  options: readonly SegmentedOption<V>[]
  onChange: (value: V) => void
  /** The choice's accessible name, where the row's label alone does not say what it sets. */
  name: string
  label: ReactNode
  description?: ReactNode
  phone: boolean
  setting: string
}) {
  const other = options.length === 2 ? options.find((o) => o.value !== value) : undefined
  return (
    <SettingsRow
      {...row}
      onPress={other ? () => onChange(other.value) : undefined}
      control={<SegmentedControl size={row.phone ? "md" : "sm"} label={name} value={value} options={options} onChange={onChange} />}
    />
  )
}

/** On/off: the app's one switch (ui/Switch) at the row's scale, centered on the name and the line under it. */
export function SettingsSwitch({ phone, ...props }: { checked: boolean; onChange: (on: boolean) => void; label: string; phone: boolean; disabled?: boolean }) {
  return <Switch {...props} size={phone ? "lg" : "md"} align="center" />
}

/**
 * A longer list on the phone: the value and a chevron, with an invisible native `<select>` over the
 * WHOLE ROW, so a tap anywhere on it raises the platform's own wheel or list. Rendered as the row's
 * control; the select covers the row because the row is `relative` and nothing between the two is.
 */
export function PhonePickerControl<V extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: V
  options: readonly { value: V; label: string }[]
  onChange: (value: V) => void
  label: string
}) {
  const shown = options.find((o) => o.value === value)?.label ?? value
  return (
    <>
      <span className="flex shrink-0 items-center gap-1 text-[15px] text-muted">
        {shown}
        {/* Ink, not box: the chevron paints 6 of its 15 box px, centered, so -mr-[5px] lands its ink on
            the card's 14px inset, the edge every switch and segment draws to. */}
        <ChevronRight size={15} aria-hidden className="-ml-[3px] -mr-[5px]" />
      </span>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value as V)}
        className="absolute inset-0 cursor-pointer appearance-none opacity-0"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </>
  )
}

/** A pill-shaped action on a row: Update, Sign in, Sign out. Its target is the row's end (SettingsControlEnd). */
export function SettingsAction({
  children,
  onClick,
  phone,
  primary = false,
  disabled = false,
  data,
}: {
  children: ReactNode
  onClick: () => void
  phone: boolean
  primary?: boolean
  disabled?: boolean
  data?: string
}) {
  const dataProps = data ? { [data]: "" } : {}
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      {...dataProps}
      className={`shrink-0 whitespace-nowrap rounded-full font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-45 ${
        primary ? "bg-fg text-bg hover:bg-fg/90" : "border border-border-strong text-fg hover:bg-hover"
      } ${phone ? "px-[13px] py-1.5 text-[14px]" : "px-3 py-1 text-[12px]"}`}
    >
      {children}
    </button>
  )
}

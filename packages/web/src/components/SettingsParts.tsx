import { ChevronRight } from "lucide-react"
import type { ReactNode } from "react"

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
}: {
  label: ReactNode
  description?: ReactNode
  control?: ReactNode
  phone: boolean
  /** `data-setting`, the handle a test or a script finds the row by. */
  setting: string
  leading?: ReactNode
  tone?: "default" | "danger"
}) {
  return (
    <div
      data-setting={setting}
      className={`relative flex items-center ${phone ? "min-h-[52px] gap-3 px-[14px] py-2.5" : "min-h-[50px] gap-4 px-[14px] py-[11px]"}`}
    >
      {leading}
      <div className="min-w-0 flex-1">
        <div className={`${phone ? "text-[15.5px] leading-[21px]" : "text-[13px] font-medium leading-[18px]"} ${tone === "danger" ? "text-danger" : "text-fg"}`}>{label}</div>
        {description ? (
          <div className={`mt-0.5 text-muted ${phone ? "text-[13px] leading-[17px]" : "text-[12px] leading-4"}`}>{description}</div>
        ) : null}
      </div>
      {control}
    </div>
  )
}

/** On/off. Off is a neutral track, on the live green; the knob slides on the sheet's own curve. */
export function SettingsSwitch({ checked, onChange, label, phone, disabled = false }: { checked: boolean; onChange: (on: boolean) => void; label: string; phone: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative shrink-0 rounded-full outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-45 ${checked ? "bg-live" : "bg-border-strong"} ${
        phone ? "h-[31px] w-[51px] after:absolute after:-inset-x-1.5 after:-inset-y-2.5 after:content-['']" : "h-5 w-[34px]"
      }`}
    >
      <span
        aria-hidden
        className={`absolute left-0.5 top-0.5 rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.3)] transition-transform duration-[250ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none ${
          phone ? `size-[27px] ${checked ? "translate-x-5" : ""}` : `size-4 ${checked ? "translate-x-3.5" : ""}`
        }`}
      />
    </button>
  )
}

/**
 * Two or three choices, all on screen at once. Equal columns, so the thumb that marks the choice is one
 * column wide and slides by whole columns: nothing to measure, and the same in every font.
 */
export function SettingsSegmented<V extends string>({
  value,
  options,
  onChange,
  label,
  phone,
}: {
  value: V
  options: readonly { value: V; label: string }[]
  onChange: (value: V) => void
  label: string
  phone: boolean
}) {
  const index = Math.max(0, options.findIndex((o) => o.value === value))
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="relative grid shrink-0 rounded-[9px] bg-inset p-0.5 ring-1 ring-inset ring-border"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden
        className="absolute bottom-0.5 left-0.5 top-0.5 rounded-[7px] bg-elevated shadow-[0_1px_3px_rgb(0_0_0/0.18)] ring-1 ring-border-strong/70 transition-transform duration-[250ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
        style={{ width: `calc((100% - 4px) / ${options.length})`, transform: `translateX(${index * 100}%)` }}
      />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={`relative whitespace-nowrap rounded-[7px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${o.value === value ? "text-fg" : "text-muted hover:text-fg"} ${
            phone ? "h-7 px-[11px] text-[13px] after:absolute after:inset-x-0 after:-inset-y-2 after:content-['']" : "h-6 px-2.5 text-[12px]"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/**
 * A longer list on the phone: the value and a chevron, with an invisible native `<select>` over the
 * WHOLE ROW, so a tap anywhere on it raises the platform's own wheel or list. Rendered as the row's
 * control; the select covers the row because the row is `relative` and this wrapper is not.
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

/** A pill-shaped action on a row: Update, Sign in, Sign out. */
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
      className={`relative shrink-0 whitespace-nowrap rounded-full font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-45 ${
        primary ? "bg-fg text-bg hover:bg-fg/90" : "border border-border-strong text-fg hover:bg-hover"
      } ${phone ? "px-[13px] py-1.5 text-[14px] after:absolute after:-inset-x-1 after:-inset-y-2 after:content-['']" : "px-3 py-1 text-[12px]"}`}
    >
      {children}
    </button>
  )
}

// The app's checkbox: a drawn box with a tick when checked. `CheckboxMark` is the drawing alone, for a row that
// is itself the control (a filter option, role="checkbox"); `Checkbox` puts a native input over it, so clicks,
// Space, focus and form semantics are the browser's.
import { CheckIcon } from "lucide-react"
import type { ComponentProps } from "react"

export type CheckboxSize = "sm" | "md"

const BOX: Record<CheckboxSize, string> = { sm: "size-3.5", md: "size-4" }

/** The box itself, drawn: accent with a tick when checked. Decorative; the control carries the state. */
export function CheckboxMark({ checked, size = "sm" }: { readonly checked: boolean; readonly size?: CheckboxSize }) {
  return (
    <span
      aria-hidden
      data-checked={checked ? "on" : "off"}
      className={`pointer-events-none flex ${BOX[size]} shrink-0 items-center justify-center rounded-[4px] border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-raised ${
        checked ? "border-accent bg-accent text-accent-ink" : "border-line-strong bg-surface"
      }`}
    >
      {checked ? <CheckIcon className="size-2.5" strokeWidth={3} /> : null}
    </span>
  )
}

/** A native checkbox drawn as `CheckboxMark`. Label it with `aria-label` or a wrapping label. */
export function Checkbox({
  checked,
  size = "md",
  ...props
}: { readonly checked: boolean; readonly size?: CheckboxSize } & Omit<ComponentProps<"input">, "type" | "checked" | "className" | "size">) {
  return (
    <span className={`relative inline-flex ${BOX[size]} shrink-0 items-center justify-center`}>
      <input
        {...props}
        type="checkbox"
        checked={checked}
        className="peer absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <CheckboxMark checked={checked} size={size} />
    </span>
  )
}

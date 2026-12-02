// The app's checkbox, on the library's: a drawn box with a tick when checked. The library's root is a button with
// role="checkbox" and a hidden input for forms; Space toggles it and Enter doesn't.
//
// That input is absolutely positioned and sits beside the root, so each control here wraps both in a `relative`
// box. Without it the input is placed against an ancestor outside the scrolling panel the control
// is in, and stretches the page past that panel (CEL-25). Switch does the same.
import { Checkbox as BaseCheckbox, CheckboxIndicator } from "@ui-sdk/react/checkbox"
import { CheckIcon } from "lucide-react"
import type { ComponentProps } from "react"
import { variants, type VariantProps } from "./variants.ts"

const markLook = variants(
  "pointer-events-none flex shrink-0 items-center justify-center rounded-[4px] border border-line-strong bg-surface transition-colors group-data-checked/checkbox:border-accent group-data-checked/checkbox:bg-accent group-data-checked/checkbox:text-accent-ink",
  { size: { sm: "size-3.5", md: "size-4" } },
  { size: "sm" },
)

/**
 * The box drawn inside a checkbox whose root is something bigger (a filter row): accent with a tick while the root
 * is checked. Decorative; the root carries the state.
 */
export function CheckboxMark(props: VariantProps<typeof markLook>) {
  return (
    <span aria-hidden className={markLook(props)}>
      <CheckboxIndicator className="contents">
        <CheckIcon className="size-2.5" strokeWidth={3} />
      </CheckboxIndicator>
    </span>
  )
}

const boxLook = variants(
  "group/checkbox inline-flex shrink-0 cursor-pointer rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-raised disabled:cursor-not-allowed",
  { size: { sm: "size-3.5", md: "size-4" } },
  { size: "md" },
)

/** A checkbox on its own, drawn as `CheckboxMark`. Label it with `aria-label` or a wrapping label. */
export function Checkbox({
  size,
  ...props
}: { readonly checked: boolean } & Omit<ComponentProps<typeof BaseCheckbox>, "checked" | "className" | "style" | "children"> & VariantProps<typeof boxLook>) {
  return (
    <span className="relative inline-flex shrink-0">
      <BaseCheckbox {...props} className={boxLook({ size })}>
        <CheckboxMark size={size ?? "md"} />
      </BaseCheckbox>
    </span>
  )
}

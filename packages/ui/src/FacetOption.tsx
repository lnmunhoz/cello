// A value in a filter panel (CEL-52): a checkbox, an icon, its name and how many tasks it would show.
// The whole row is the library's checkbox, in a positioned box that holds its hidden form input (see Checkbox.tsx).
import { Checkbox as BaseCheckbox } from "@ui-sdk/react/checkbox"
import type { ReactNode } from "react"
import { CheckboxMark } from "./Checkbox.tsx"

export type Checked = "on" | "off"

export interface FacetOptionProps {
  readonly name: string
  readonly checked: Checked
  readonly count: number
  readonly onToggle: () => void
  readonly icon?: ReactNode
  /** Names the row for tests and styles (`data-facet-option`). */
  readonly id: string
}

/** A filter value row that toggles as a checkbox, with its icon and match count (the filter panel). */
export function FacetOption({ name, checked, count, onToggle, icon, id }: FacetOptionProps) {
  return (
    <div className="relative flex min-w-0">
      <BaseCheckbox
        checked={checked === "on"}
        onCheckedChange={onToggle}
        aria-label={name}
        data-facet-option={id}
        className="group group/checkbox flex h-7 w-full min-w-0 items-center gap-2 rounded-md pl-2 pr-2 text-left text-[13px] text-ink outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CheckboxMark />
        {icon}
        <span className="min-w-0 flex-1 truncate leading-[18px]">{name}</span>
        <span className="shrink-0 text-xs tabular-nums text-faint" data-facet-count>
          {count}
        </span>
      </BaseCheckbox>
    </div>
  )
}

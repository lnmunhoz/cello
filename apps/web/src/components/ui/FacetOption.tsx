// A value in a filter panel (CEL-52): a checkbox, an icon, its name and how many tasks it would show.
// The whole row toggles it.
import { CheckIcon } from "lucide-react"
import type { ReactNode } from "react"

export type Checked = "on" | "off"

/** The checkbox itself, drawn: a tick when on. */
function CheckMark({ checked }: { checked: Checked }) {
  return (
    <span
      aria-hidden
      data-checked={checked}
      className={`flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border ${checked === "off" ? "border-line-strong bg-surface" : "border-accent bg-accent text-accent-ink"}`}
    >
      {checked === "on" ? <CheckIcon className="size-2.5" strokeWidth={3} /> : null}
    </span>
  )
}

export interface FacetOptionProps {
  readonly name: string
  readonly checked: Checked
  readonly count: number
  readonly onToggle: () => void
  readonly icon?: ReactNode
  /** Names the row for tests and styles (`data-facet-option`). */
  readonly id: string
}

export function FacetOption({ name, checked, count, onToggle, icon, id }: FacetOptionProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked === "on"}
      aria-label={name}
      data-facet-option={id}
      onClick={onToggle}
      className="group flex h-7 w-full min-w-0 items-center gap-2 rounded-md pl-2 pr-2 text-left text-[13px] text-ink outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
    >
      <CheckMark checked={checked} />
      {icon}
      <span className="min-w-0 flex-1 truncate leading-[18px]">{name}</span>
      <span className="shrink-0 text-xs tabular-nums text-faint" data-facet-count>
        {count}
      </span>
    </button>
  )
}

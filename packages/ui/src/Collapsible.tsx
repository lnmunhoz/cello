import {
  Collapsible as BaseCollapsible,
  CollapsiblePanel as BasePanel,
  CollapsibleTrigger as BaseTrigger,
} from "@ui-sdk/react/collapsible"
import { ChevronRightIcon } from "lucide-react"
import type { ComponentProps } from "react"
import { variants, type VariantProps } from "./variants.ts"

/**
 * Shows and hides one region under a button that says what's there: a build's changes, a file in a diff, a filter
 * section. Holds a CollapsibleTrigger and a CollapsiblePanel; it and the panel add no box, so the parent lays them out.
 */
export function Collapsible(props: Omit<ComponentProps<typeof BaseCollapsible>, "className" | "style">) {
  return <BaseCollapsible {...props} className="contents" />
}

const triggerLook = variants(
  "group/collapsible flex min-w-0 items-center text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
  {
    variant: {
      /** The header of a framed row that opens its details (a build, a release). */
      card: "w-full gap-2 px-3 py-2.5 text-[13px] hover:bg-hover",
      /** A file's header in a diff, on the sunken band. */
      file: "w-full gap-2 border-b border-line bg-sunken px-3 py-1.5 font-[inherit] text-ink hover:bg-hover focus-visible:ring-inset",
      /** A status group's name in its list band (the list layout, a milestone's page). */
      band: "h-7 gap-2 rounded-md px-1.5 text-[13px] font-medium text-ink hover:bg-hover",
      /** A quiet label that opens what's folded under it ("Closed 4"). */
      quiet: "h-8 w-fit gap-1.5 rounded-md px-2 text-[13px] font-medium text-muted hover:bg-hover hover:text-ink",
      /** A compact row in the chat stream (folded reads). */
      stream: "h-6 w-full select-none gap-1.5 whitespace-nowrap rounded-md transition-colors px-1.5 text-xs text-muted hover:bg-hover hover:text-ink",
      /** A filter panel section's heading. */
      section: "h-6 w-full gap-1 rounded-md px-2 text-xs font-medium text-muted hover:bg-hover",
      /** A section heading while its section filters. */
      sectionActive: "h-6 w-full gap-1 rounded-md px-2 text-xs font-medium text-ink hover:bg-hover",
      /** A small uppercase group heading inside a section (Kind, Area). */
      group: "h-6 w-full gap-1 rounded-md px-2 text-[11px] tracking-wide text-faint uppercase hover:bg-hover",
    },
  },
  { variant: "card" },
)

/** The button that opens and closes its Collapsible's panel; put a CollapsibleChevron in it. */
export function CollapsibleTrigger({ variant, ...props }: Omit<ComponentProps<typeof BaseTrigger>, "className" | "style"> & VariantProps<typeof triggerLook>) {
  return <BaseTrigger {...props} className={triggerLook({ variant })} />
}

const chevronLook = variants(
  "shrink-0 transition-transform duration-(--motion-fast) ease-motion-out group-data-open/collapsible:rotate-90 motion-reduce:transition-none",
  {
    size: { sm: "size-3", md: "size-3.5" },
    tone: { faint: "text-faint", muted: "text-muted", /** The trigger's own text colour. */ current: "" },
  },
  { size: "md", tone: "faint" },
)

/** The chevron in a CollapsibleTrigger: it points right while closed and turns down when open. */
export function CollapsibleChevron(props: VariantProps<typeof chevronLook>) {
  return <ChevronRightIcon aria-hidden className={chevronLook(props)} />
}

/** What a Collapsible shows while open; it's out of the page while closed. */
export function CollapsiblePanel(props: Omit<ComponentProps<typeof BasePanel>, "className" | "style">) {
  return <BasePanel {...props} className="contents" />
}

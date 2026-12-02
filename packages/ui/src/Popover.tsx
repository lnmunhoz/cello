import { Popover as BasePopover, PopoverContent as BaseContent, PopoverTrigger as BaseTrigger } from "@ui-sdk/react/popover"
import type { ComponentProps } from "react"
import { popupLook } from "./Menu.tsx"
import { variants, type VariantProps } from "./variants.ts"

/** A floating panel of controls opened by a PopoverTrigger (Display options, a palette); for a list of actions use Menu. */
export const Popover = BasePopover

const trigger = variants(
  "inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring",
  {
    variant: {
      swatch: "size-6 items-center justify-center hover:bg-hover",
      property: "h-8 w-full items-center gap-2 px-2 text-[13px] text-ink hover:bg-hover data-open:bg-hover",
      /** A button in a page's toolbar, like Display. */
      toolbar: "h-7 items-center gap-1.5 border border-line bg-raised px-2.5 text-[13px] font-medium text-ink shadow-card hover:bg-hover data-open:bg-hover",
      /** A quiet line of small print, like the running build at the foot of the sidebar. */
      footer: "w-full min-w-0 flex-col items-start px-2 py-1 text-left text-[11px] leading-4 text-faint tabular-nums hover:bg-hover hover:text-muted data-open:bg-hover data-open:text-muted",
      /** A comment's add-a-reaction button (CEL-77): quiet, as tall as a reaction chip. */
      reaction: "h-6 items-center gap-1 rounded-full border border-dashed border-line px-1.5 text-faint hover:border-line-strong hover:text-ink data-open:border-line-strong data-open:text-ink",
      /** The chat header's thread switcher: truncated title with a chevron. */
      thread: "h-6 min-w-0 flex-1 items-center gap-1 px-1.5 text-[13px] text-muted hover:bg-hover hover:text-ink data-open:bg-hover data-open:text-ink",
      /** Centered chat breadcrumb thread switcher: hugs the title without flexing across the header. */
      threadInline: "h-7 min-w-0 max-w-80 items-center gap-1 px-1.5 text-[13px] font-medium text-ink hover:bg-hover data-open:bg-hover",
    },
  },
  { variant: "property" },
)

const content = variants(
  popupLook,
  {
    size: {
      default: "p-2",
      /** Threads menu in the chat panel: search box, New chat and recent threads. */
      menu: "w-[340px] max-w-[calc(100vw-24px)] p-1",
    },
  },
  { size: "default" },
)

/** The button that opens a Popover. */
export function PopoverTrigger({ variant, ...props }: Omit<ComponentProps<typeof BaseTrigger>, "className"> & VariantProps<typeof trigger>) {
  return <BaseTrigger {...props} className={trigger({ variant })} />
}

/** The floating panel of a Popover. */
export function PopoverContent({ size, ...props }: Omit<ComponentProps<typeof BaseContent>, "className"> & VariantProps<typeof content>) {
  return <BaseContent sideOffset={4} align="start" {...props} className={content({ size })} />
}

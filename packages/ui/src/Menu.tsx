import {
  Menu as BaseMenu,
  MenuContent as BaseContent,
  MenuContextTrigger as BaseContextTrigger,
  MenuGroup as BaseGroup,
  MenuGroupLabel as BaseGroupLabel,
  MenuItem as BaseItem,
  MenuItemIndicator as BaseItemIndicator,
  MenuRadioGroup as BaseRadioGroup,
  MenuRadioItem as BaseRadioItem,
  MenuSeparator as BaseSeparator,
  MenuSub as BaseSub,
  MenuSubContent as BaseSubContent,
  MenuSubTrigger as BaseSubTrigger,
  MenuTrigger as BaseTrigger,
} from "@ui-sdk/react/menu"
import { ChevronRightIcon } from "lucide-react"
import type { ComponentProps, ReactNode } from "react"
import { variants, type VariantProps } from "./variants.ts"

/** A dropdown of actions opened by a MenuTrigger; holds a MenuContent. */
export const Menu = BaseMenu
/** A nested menu inside a MenuContent, opened by a MenuSubTrigger. */
export const MenuSub = BaseSub
/** A set of MenuRadioItems where one is chosen (a sort order, a model). */
export const MenuRadioGroup = BaseRadioGroup
/** A named group of items: its `MenuGroupLabel` heads it, as a command list's group label does. */
export const MenuGroup = BaseGroup

/** The small uppercase heading of a MenuGroup. */
export function MenuGroupLabel(props: Omit<ComponentProps<typeof BaseGroupLabel>, "className">) {
  return <BaseGroupLabel {...props} className="flex h-7 items-center px-2 text-[11px] font-medium tracking-wide text-faint uppercase" />
}

/** The chat composer's quiet pickers. */
const QUIET = "h-6 px-2 text-xs font-medium text-muted hover:bg-hover hover:text-ink data-open:bg-hover data-open:text-ink"

const trigger = variants(
  "inline-flex items-center justify-center gap-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring",
  {
    variant: {
      icon: "size-6 text-muted hover:bg-hover hover:text-ink data-open:bg-hover",
      /** Quiet icon button revealed on hover/focus of the nearest `group/reveal` ancestor, while open, or on touch (coarse pointer). */
      reveal:
        "size-6 text-muted opacity-0 transition-opacity duration-(--motion-fast) ease-motion-out motion-reduce:transition-none hover:bg-hover hover:text-ink focus-visible:opacity-100 group-hover/reveal:opacity-100 group-focus-within/reveal:opacity-100 data-open:bg-hover data-open:opacity-100 [@media(pointer:coarse)]:opacity-100",
      row: "h-7 w-full justify-start px-2 text-[13px] font-medium text-ink hover:bg-hover data-open:bg-hover",
      chip: "h-7 rounded-full border border-line bg-raised px-2.5 text-[13px] font-medium text-ink shadow-card hover:bg-hover data-open:bg-hover",
      /** The workspace switcher in the collapsed sidebar: just the workspace's mark. */
      rail: "size-7 hover:bg-hover data-open:bg-hover",
      /** Quiet scope picker inside the chat composer (project dot + name + chevron). It gives way first in a narrow toolbar: its name truncates. */
      scope: `${QUIET} min-w-0 overflow-hidden`,
      /** Quiet setting picker inside the chat composer (the model and effort): it keeps its whole label. */
      setting: `${QUIET} shrink-0`,
    },
  },
  { variant: "icon" },
)

/** The button that opens a Menu. */
export function MenuTrigger({ variant, ...props }: Omit<ComponentProps<typeof BaseTrigger>, "className"> & VariantProps<typeof trigger>) {
  return <BaseTrigger {...props} className={trigger({ variant })} />
}

/** Right-click / long-press area opening its parent Menu; pass `render` to keep the host element's own layout. */
export function MenuContextTrigger(props: Omit<ComponentProps<typeof BaseContextTrigger>, "className">) {
  return <BaseContextTrigger {...props} />
}

/** The shared look of floating panels (menus, popovers, selects, hover cards); for a primitive's own popup only. */
export const popupLook =
  "min-w-44 rounded-lg border border-line bg-raised p-1 text-[13px] text-ink shadow-pop outline-none transition-[opacity,scale] duration-(--motion-fast) ease-motion-out origin-(--transform-origin) data-starting-style:scale-97 data-starting-style:opacity-0 data-ending-style:scale-97 data-ending-style:opacity-0 motion-reduce:transition-none"

const content = variants(
  popupLook,
  {
    size: {
      default: "",
      wide: "w-64",
    },
  },
  { size: "default" },
)

/** The floating panel of a Menu. */
export function MenuContent({ size, ...props }: Omit<ComponentProps<typeof BaseContent>, "className"> & VariantProps<typeof content>) {
  return <BaseContent sideOffset={4} align="start" {...props} className={content({ size })} />
}

/** The floating panel of a MenuSub, opening to the right. */
export function MenuSubContent({ size, ...props }: Omit<ComponentProps<typeof BaseSubContent>, "className"> & VariantProps<typeof content>) {
  return <BaseSubContent side="right" align="start" sideOffset={4} alignOffset={-4} {...props} className={content({ size })} />
}

// An item's `shortcut` shows its keys at the right edge (⌘. on a Mac, Ctrl+. elsewhere), quietly.
const item = variants(
  "flex cursor-default gap-2 rounded-md px-2 outline-none data-highlighted:bg-hover data-disabled:opacity-50 [&>[data-slot=menu-shortcut]]:ml-auto [&>[data-slot=menu-shortcut]]:pl-4 [&>[data-slot=menu-shortcut]]:text-xs [&>[data-slot=menu-shortcut]]:text-faint",
  {
    variant: { default: "text-ink", danger: "text-danger" },
    layout: { row: "h-7 items-center", detail: "items-start py-1.5" },
  },
  { variant: "default", layout: "row" },
)

/** One action in a menu. */
export function MenuItem({ variant, layout, ...props }: Omit<ComponentProps<typeof BaseItem>, "className"> & VariantProps<typeof item>) {
  return <BaseItem {...props} className={item({ variant, layout })} />
}

const subTrigger =
  "flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-ink outline-none data-highlighted:bg-hover data-open:bg-hover data-disabled:opacity-50"

/** A menu row that opens a MenuSub, with a chevron. */
export function MenuSubTrigger({ children, ...props }: Omit<ComponentProps<typeof BaseSubTrigger>, "className" | "children"> & { children: ReactNode }) {
  return (
    <BaseSubTrigger {...props} className={subTrigger}>
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-faint" />
    </BaseSubTrigger>
  )
}

/** One choice in a MenuRadioGroup. */
export function MenuRadioItem({ layout, ...props }: Omit<ComponentProps<typeof BaseRadioItem>, "className"> & { readonly layout?: "row" | "detail" }) {
  return <BaseRadioItem {...props} className={item({ variant: "default", layout })} />
}

/** The tick beside the chosen MenuRadioItem. */
export function MenuItemIndicator(props: Omit<ComponentProps<typeof BaseItemIndicator>, "className">) {
  return <BaseItemIndicator {...props} className="ml-auto flex size-4 shrink-0 self-center items-center justify-center text-muted" />
}

/** A thin line between groups of menu items. */
export function MenuSeparator() {
  return <BaseSeparator className="my-1 h-px bg-line" />
}

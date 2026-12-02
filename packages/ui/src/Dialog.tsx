import {
  Dialog as BaseDialog,
  DialogBackdrop,
  DialogClose as BaseClose,
  DialogContent as BaseContent,
  DialogDescription as BaseDescription,
  DialogTitle as BaseTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog"
import type { ComponentProps, ReactNode } from "react"
import { variants, type VariantProps } from "./variants.ts"

/** Opens its Dialog; pass `render` to make a Button the trigger. */
export { DialogTrigger }
/** A modal: focus is trapped, Escape and the backdrop close it; holds a DialogContent. */
export const Dialog = BaseDialog

const FLOATING =
  "fixed left-1/2 flex -translate-x-1/2 flex-col rounded-xl border border-line bg-surface text-ink shadow-pop transition-[opacity,scale] data-starting-style:scale-97 data-starting-style:opacity-0 data-ending-style:scale-97 data-ending-style:opacity-0"
const PANEL = `${FLOATING} top-[14vh] gap-4 p-5`
/** The ⌘K bar: no padding, the search field and the list run to the edges. */
const BAR = `${FLOATING} top-[12vh] overflow-hidden`

/**
 * sm and md: a panel near the top, over a dim. screen: the whole window on a dark backdrop, the same in
 * both themes (the image modal); its content lays out its own toolbar and stage. page: the whole window
 * in the app's own colors, light or dark (a question's compare view); its content lays out its header
 * and a scrolling body. palette and peek: the ⌘K bar (CEL-43), its list alone, or its list with a
 * preview beside it.
 */
const content = variants(
  "outline-none duration-(--motion-base) ease-motion-out motion-reduce:transition-none",
  {
    size: {
      sm: `${PANEL} w-[min(420px,calc(100vw-32px))]`,
      md: `${PANEL} w-[min(560px,calc(100vw-32px))]`,
      palette: `${BAR} w-[min(680px,calc(100vw-32px))]`,
      peek: `${BAR} w-[min(1000px,calc(100vw-32px))]`,
      screen: "fixed inset-0 flex flex-col bg-[rgb(9_9_11/0.99)] text-white transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0",
      page: "fixed inset-0 flex flex-col bg-surface text-ink transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0",
    },
  },
  { size: "md" },
)

const backdrop = variants(
  "fixed inset-0 transition-opacity duration-(--motion-base) ease-motion-out data-starting-style:opacity-0 data-ending-style:opacity-0",
  { size: { sm: "bg-black/30", md: "bg-black/30", palette: "bg-black/30", peek: "bg-black/30", screen: "bg-transparent", page: "bg-transparent" } },
  { size: "md" },
)

/** The dialog's panel and its dimmed backdrop; `size` picks a panel, the ⌘K bar or the whole window. */
export function DialogContent({
  size,
  children,
  ...props
}: Omit<ComponentProps<typeof BaseContent>, "className" | "children"> & VariantProps<typeof content> & { children: ReactNode }) {
  return (
    <>
      <DialogBackdrop className={backdrop({ size })} />
      <BaseContent {...props} className={content({ size })}>
        {children}
      </BaseContent>
    </>
  )
}

const title = variants("font-semibold", { size: { md: "text-[15px]", sm: "min-w-0 truncate text-[13px]", hidden: "sr-only" } }, { size: "md" })

/**
 * The dialog's heading, which also names it for screen readers. sm: one line that truncates, for a toolbar (the image modal's caption). hidden: named for screen
 * readers only (the ⌘K bar, whose field says what it is).
 */
export function DialogTitle({ size, ...props }: Omit<ComponentProps<typeof BaseTitle>, "className"> & VariantProps<typeof title>) {
  return <BaseTitle {...props} className={title({ size })} />
}

/** A line of muted text under the DialogTitle. */
export function DialogDescription(props: Omit<ComponentProps<typeof BaseDescription>, "className">) {
  return <BaseDescription {...props} className="text-[13px] text-muted" />
}

/** A quiet button that closes its Dialog (Cancel). */
export function DialogClose(props: Omit<ComponentProps<typeof BaseClose>, "className">) {
  return (
    <BaseClose
      {...props}
      className="inline-flex h-8 items-center justify-center rounded-md px-3 text-[13px] font-medium text-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring"
    />
  )
}

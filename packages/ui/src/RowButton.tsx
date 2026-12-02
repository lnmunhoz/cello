import { Button as BaseButton } from "@ui-sdk/react/button"
import type { ComponentProps } from "react"
import { variants, type VariantProps } from "./variants.ts"

const rowLook = variants(
  "min-w-0 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
  {
    variant: {
      /** A chat thread on Chat home: full width, its title on the left and the time on the right. */
      thread: "grid w-full grid-cols-[1fr_auto] items-center gap-4 rounded-md px-2.5 py-2.5 transition-colors hover:bg-hover focus-visible:bg-hover",
      /** A chat thread in the threads menu, beside its actions; the menu row around it draws the hover. */
      threadCompact: "flex-1 rounded-sm",
      /** A hidden board column in the strip beside the board: its icon, name and count. */
      folded: "flex h-9 items-center gap-2 rounded-lg bg-sunken px-3 text-[13px] hover:bg-hover",
    },
  },
  { variant: "thread" },
)

/**
 * A list row that is one button holding several pieces laid out left to right (a chat thread, a hidden column).
 * Unlike Button, it doesn't centre one label: its children lay themselves out.
 */
export function RowButton({ variant, type = "button", ...props }: Omit<ComponentProps<typeof BaseButton>, "className" | "style" | "title"> & VariantProps<typeof rowLook>) {
  return <BaseButton type={type} {...props} className={rowLook({ variant })} />
}

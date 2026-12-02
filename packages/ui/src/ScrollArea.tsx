import {
  createScrollAreaController as baseController,
  ScrollArea as BaseScrollArea,
  ScrollAreaContent as BaseContent,
  ScrollAreaScrollToEnd as BaseScrollToEnd,
  ScrollAreaViewport as BaseViewport,
} from "@ui-sdk/react/scroll-area"
import { ChevronDownIcon } from "lucide-react"
import type { ComponentProps } from "react"
import { Button } from "./Button.tsx"
import { variants, type VariantProps } from "./variants.ts"

/**
 * A region that fills the rest of its column and scrolls, and can stay at its end as content arrives (`stickToEnd`,
 * the chat stream). Holds a ScrollAreaViewport, and a ScrollAreaScrollToEnd beside it.
 */
export function ScrollArea(props: Omit<ComponentProps<typeof BaseScrollArea>, "className" | "style">) {
  return <BaseScrollArea {...props} className="relative flex min-h-0 flex-1 flex-col" />
}

/** The part of a ScrollArea that scrolls; give it the region's role and name. */
export function ScrollAreaViewport(props: Omit<ComponentProps<typeof BaseViewport>, "className" | "style">) {
  return (
    <BaseViewport
      {...props}
      className="min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    />
  )
}

const contentLook = variants(
  "flex min-h-full flex-col justify-end gap-3.5",
  {
    layout: {
      /** Messages from the bottom up, in a side panel. */
      stream: "px-4 pt-4 pb-2",
      /** The same in a centred reading column, on a page of its own. */
      streamPage: "mx-auto w-full max-w-[700px] px-6 pt-5 pb-3",
    },
  },
  { layout: "stream" },
)

/** What a ScrollAreaViewport scrolls, laid out by `layout`. */
export function ScrollAreaContent({ layout, ...props }: Omit<ComponentProps<typeof BaseContent>, "className" | "style"> & VariantProps<typeof contentLook>) {
  return <BaseContent {...props} className={contentLook({ layout })} />
}

/** The round button at a ScrollArea's bottom right that jumps to the end; it shows only while the view is away from it. */
export function ScrollAreaScrollToEnd(props: Omit<ComponentProps<typeof BaseScrollToEnd>, "className" | "style" | "render" | "children">) {
  return (
    <div className="pointer-events-none absolute right-3 bottom-2 z-10">
      <BaseScrollToEnd {...props} render={<Button variant="scrollToEnd" size="iconPill" />}>
        <ChevronDownIcon aria-hidden className="size-4" />
      </BaseScrollToEnd>
    </div>
  )
}

/** Scrolls a ScrollArea from code (`controller.scrollToEnd()`); make one per area with `useState(createScrollAreaController)`. */
export const createScrollAreaController = baseController

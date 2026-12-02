import { Toggle } from "@ui-sdk/react/toggle"
import type { ComponentProps, ReactNode } from "react"
import { variants, type VariantProps } from "./variants.ts"

type BaseProps = Omit<ComponentProps<typeof Toggle>, "className" | "style" | "children" | "defaultPressed">

/**
 * An emoji reaction under a comment (CEL-77): the emoji and how many reacted with it. Pressed when one
 * of them is you; a press toggles yours.
 */
export function ReactionChip({ emoji, count, mine, ...props }: Omit<BaseProps, "pressed"> & { emoji: string; count: number; mine: boolean }) {
  return (
    <Toggle
      {...props}
      pressed={mine}
      className="inline-flex h-6 shrink-0 select-none items-center gap-1 rounded-full border border-line bg-raised px-2 text-xs font-medium text-muted tabular-nums outline-none transition-colors hover:border-line-strong hover:text-ink focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-accent/50 aria-pressed:bg-accent/12 aria-pressed:text-accent"
    >
      <span aria-hidden className="text-[13px] leading-none">{emoji}</span>
      <span>{count}</span>
    </Toggle>
  )
}

const pick = variants(
  "inline-flex shrink-0 select-none items-center justify-center rounded-md leading-none outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent/12",
  {
    size: {
      /** The quick picks along the top of the picker. */
      quick: "size-9 text-xl",
      /** The fuller grid under them. */
      grid: "size-8 text-lg",
    },
  },
  { size: "grid" },
)

/** One emoji to react with, in the picker. Pressed when you already reacted with it. */
export function EmojiPick({ size, children, ...props }: BaseProps & VariantProps<typeof pick> & { children: ReactNode }) {
  return (
    <Toggle {...props} className={pick({ size })}>
      {children}
    </Toggle>
  )
}

import type { ReactNode } from "react"
import { variants, type VariantProps } from "./variants.ts"

const chip = variants(
  "inline-flex h-5.5 max-w-full items-center gap-1.5 rounded-full border px-2 text-xs whitespace-nowrap",
  {
    size: { sm: "h-5 px-1.5 text-[11px]", md: "" },
    // accent: a state that wants you, such as a chat thread waiting on your answer (CEL-153).
    tone: { neutral: "border-line text-muted", accent: "border-transparent bg-accent/12 font-medium text-accent" },
  },
  { size: "md", tone: "neutral" },
)

/** A label or property shown as a pill, with an optional colored dot. */
export function Chip({
  color,
  icon,
  children,
  size,
  tone,
  ...data
}: { color?: string; icon?: ReactNode; children: ReactNode } & VariantProps<typeof chip> & {
    readonly [attr: `data-${string}`]: string | undefined
  }) {
  return (
    <span {...data} className={chip({ size, tone })}>
      {color ? <i className="size-2 shrink-0 rounded-full" style={{ background: color }} /> : icon}
      <span className="truncate">{children}</span>
    </span>
  )
}

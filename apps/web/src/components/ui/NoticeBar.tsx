import type { ComponentProps, ReactNode } from "react"
import { variants, type VariantProps } from "./variants.ts"

const notice = variants(
  "pointer-events-auto flex flex-col border text-[13px] text-ink",
  {
    variant: {
      default: "border-line bg-raised shadow-pop",
      /** Inline turn failure in Cello chat: quiet danger wash, no elevation shadow. */
      error: "border-danger-line bg-danger-surface",
    },
    size: {
      /** As wide as its line: a pill. */
      fit: "rounded-full",
      /**
       * One fixed width, open or closed (CEL-148): wide enough for "Cello was updated · build ccccccc ·
       * reloading in 5 s" with its buttons, and for `details` to wrap in, so opening them never moves it.
       */
      wide: "w-[32rem] max-w-[calc(100vw-2rem)] rounded-2xl",
      /** Full width of its column: pinned above the composer ("Chat stopped") or inline in a stream. */
      bar: "w-full rounded-lg",
    },
  },
  { variant: "default", size: "fit" },
)

const body = variants(
  "flex gap-2",
  {
    layout: {
      /** Single line with trailing action button. */
      row: "items-center py-1 pr-1 pl-3 whitespace-nowrap",
      /** Wrapping content with follow-up action underneath (inline chat error). */
      block: "items-start px-3 py-2.5",
    },
  },
  { layout: "row" },
)

/**
 * A pill or bar that says something changed and offers what to do about it: "Cello was updated · Reload"
 * (CEL-37), "The Cello app was updated · Restart" (CEL-75), or a chat error / stopped notice (CEL-153).
 *
 * `details` opens more under the line (what's in a new build, CEL-148), in a notice of `size="wide"`:
 * the line stays where it was, the width stays the same, and the same elements stay mounted, so a
 * toggle in the line keeps its focus.
 */
export function NoticeBar({
  children,
  details,
  variant,
  size,
  layout,
  ...props
}: Omit<ComponentProps<"div">, "className" | "style"> &
  VariantProps<typeof notice> &
  VariantProps<typeof body> & { details?: ReactNode }) {
  const open = details !== undefined && details !== null && details !== false
  return (
    <div {...props} className={notice({ variant, size })}>
      <div role={variant === "error" ? "alert" : "status"} className={body({ layout })}>
        {children}
      </div>
      {open ? <div className="border-t border-line">{details}</div> : null}
    </div>
  )
}

/** Where notices show: centred at the top of the window, one under another when there are two. */
export function NoticeStack({ children }: { children: ReactNode }) {
  return <div className="pointer-events-none fixed top-3 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2">{children}</div>
}

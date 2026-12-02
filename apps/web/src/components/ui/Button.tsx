import { Button as BaseButton } from "@ui-sdk/react/button"
import { Link, type LinkProps } from "@tanstack/react-router"
import type { ComponentProps, ReactNode } from "react"
import { variants, type VariantProps } from "./variants.ts"

const button = variants(
  "inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 data-pending:opacity-70",
  {
    variant: {
      primary: "bg-accent text-accent-ink hover:brightness-110",
      secondary: "border border-line bg-raised text-ink shadow-card hover:bg-hover",
      ghost: "text-muted hover:bg-hover hover:text-ink",
      /** Left-aligned action row inside a menu or panel ("New chat"). */
      row: "justify-start gap-2 font-normal text-ink hover:bg-hover",
      /** Bordered suggestion row (Cello chat empty-state example prompts). */
      prompt: "justify-start gap-2.5 border border-line bg-raised font-normal text-ink hover:bg-hover",
      /** Pill suggestion chip under Chat home's centered composer. */
      promptChip: "border border-line bg-raised font-normal text-ink hover:bg-hover",
      /** Compact disclosure row inside a stream (Cello chat folded reads). */
      disclosure: "justify-start font-normal text-muted hover:bg-hover hover:text-ink",
      /** Floating scroll-to-latest pill button inside a ScrollArea; visibility driven by `data-visible`. */
      scrollToEnd:
        "pointer-events-none border border-line bg-raised text-muted opacity-0 shadow-pop transition-opacity duration-(--motion-fast) ease-motion-out hover:bg-hover hover:text-ink data-visible:pointer-events-auto data-visible:opacity-100",
      /** Quiet text in the accent colour that opens more of a list ("Show all 15"). */
      more: "justify-start text-accent hover:bg-hover",
      danger: "bg-danger text-accent-ink hover:brightness-110",
      /** On the image modal's dark backdrop, in both themes. */
      overlay: "text-white/75 hover:bg-white/12 hover:text-white aria-pressed:bg-white/16 aria-pressed:text-white disabled:hover:bg-transparent",
      /** Floating over the image itself (the modal's ← and →), readable on a light screenshot too. */
      floating: "bg-black/60 text-white/90 shadow-pop hover:bg-black/80 hover:text-white disabled:hover:bg-black/60",
    },
    size: {
      sm: "h-6 rounded-md px-2 text-xs",
      md: "h-8 rounded-md px-3 text-[13px]",
      /** As tall and wide as a row in a list it sits in. */
      row: "h-7 w-full rounded-md px-2 text-[13px]",
      /** Compact full-width row (folded reads disclosure). */
      rowSm: "h-6 w-full rounded-md px-1.5 text-xs",
      /** Padded full-width suggestion row. */
      prompt: "w-full rounded-md px-3 py-2 text-[13px]",
      /** Compact suggestion pill under Chat home's composer. */
      chip: "h-7 rounded-full px-3 text-xs",
      icon: "size-6 rounded-md text-muted",
      iconMd: "size-7 rounded-md",
      iconLg: "size-9 rounded-md",
      /** Circular floating scroll-to-latest icon button. */
      iconPill: "size-7 rounded-full",
    },
  },
  { variant: "secondary", size: "md" },
)

export type ButtonProps = Omit<ComponentProps<typeof BaseButton>, "className" | "style"> & VariantProps<typeof button>

export function Button({ variant, size, type = "button", ...props }: ButtonProps) {
  return <BaseButton type={type} {...props} className={button({ variant, size })} />
}

export type ButtonLinkProps = Omit<ComponentProps<"a">, "className" | "style"> & VariantProps<typeof button>

export type LinkButtonProps = Omit<LinkProps, "className" | "style"> & VariantProps<typeof button> & { children: ReactNode }

/** An in-app route link that looks like a button: "Go to the board" on a Not found screen. */
export function LinkButton({ variant, size, ...props }: LinkButtonProps) {
  return <Link {...props} className={button({ variant, size })} />
}

/** A link that looks like a button: for evidence and other things that open in a new tab. */
export function ButtonLink({ variant, size, ...props }: ButtonLinkProps) {
  return <a target="_blank" rel="noreferrer" {...props} className={button({ variant, size })} />
}

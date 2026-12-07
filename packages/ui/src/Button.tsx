import { Button as BaseButton } from "@ui-sdk/react/button"
import type { ComponentProps, ReactElement, ReactNode } from "react"
import { Tooltip, TooltipContent, TooltipShortcut, TooltipTrigger } from "./Tooltip.tsx"
import { variants, type VariantProps } from "./variants.ts"

/** The button look, for an app wrapper that renders some other element as a button (a router link). */
export const buttonLook = variants(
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
      /** A sidebar row that opens a page; selected while it's the current page (`data-status="active"`) or pressed. */
      nav: "justify-start gap-2 text-ink hover:bg-hover aria-pressed:bg-selected data-[status=active]:bg-selected",
      /** A sidebar row that does something rather than open a page (Search, New project). */
      navQuiet: "justify-start gap-2 text-muted hover:bg-hover hover:text-ink",
      /** An icon in a rail (the folded sidebar, the folded filter panel): selected like `nav`, and in ink while `data-active`. */
      rail: "relative text-muted hover:bg-hover hover:text-ink aria-pressed:bg-selected aria-pressed:text-ink data-[status=active]:bg-selected data-[status=active]:text-ink data-active:text-ink",
      /** The × that takes a chip away. */
      dismiss: "text-faint hover:bg-hover hover:text-ink",
      /** Text in a line that does something when pressed (the task key that copies itself). */
      text: "cursor-pointer hover:bg-hover hover:text-ink",
      /** The folded floating chat (Labs, CEL-252): a raised pill over the board that reads like a field to type in. */
      dock: "justify-start gap-2.5 border border-line-strong bg-raised font-normal text-faint shadow-pop hover:bg-hover hover:text-muted",
    },
    size: {
      sm: "h-6 rounded-md px-2 text-xs",
      md: "h-8 rounded-md px-3 text-[13px]",
      /** As tall and wide as a row in a list it sits in. */
      row: "h-7 w-full rounded-md px-2 text-[13px]",
      /** Padded full-width suggestion row. */
      prompt: "w-full rounded-md px-3 py-2 text-[13px]",
      /** Compact suggestion pill under Chat home's composer. */
      chip: "h-7 rounded-full px-3 text-xs",
      icon: "size-6 rounded-md text-muted",
      iconMd: "size-7 rounded-md",
      iconLg: "size-9 rounded-md",
      /** Circular floating scroll-to-latest icon button. */
      iconPill: "size-7 rounded-full",
      /** A small round icon inside a chip. */
      iconXs: "size-4 rounded-full",
      /** No box of its own: as tall as the text around it, with a little room to show its hover. */
      text: "-mx-1 rounded-sm px-1",
      /** Full-width pill as tall as a composer's line, for the folded floating chat. */
      dock: "h-10 w-full rounded-full px-4 text-[13px]",
    },
  },
  { variant: "secondary", size: "md" },
)

interface TooltipProps {
  /** Names or explains it on hover and keyboard focus; a native `title` is the old way. */
  readonly tooltip?: ReactNode
  /** The keys of its action, like "mod+shift+c": shown in the tooltip and announced (`aria-keyshortcuts`). It binds nothing. */
  readonly shortcut?: string
}

// The aria-label stays the name; the tooltip describes the button (Chromium drops a description equal to the name).
// A control given the prop at all keeps the wrapper while it's empty, so the element (and its focus) survives the
// tooltip coming and going; one never given it renders bare.
//
// It is off while empty or while the button is disabled, and held closed then: a disabled button gets no pointerleave
// in Chromium and the library's hover leave does nothing once off, so a bubble open at that moment would stay (and
// show again, unhovered, when it's turned back on). Leaving `open` unset again hands it back to hover and focus.
const withTooltip = (control: ReactElement, props: TooltipProps, disabled?: boolean) => {
  if (!("tooltip" in props)) return control
  const { tooltip, shortcut } = props
  const off = !tooltip || Boolean(disabled)
  return (
    <Tooltip shortcut={shortcut} disabled={off} open={off ? false : undefined}>
      <TooltipTrigger render={control} />
      {tooltip ? (
        <TooltipContent side="bottom">
          {tooltip}
          {shortcut ? <TooltipShortcut /> : null}
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}

export type ButtonProps = Omit<ComponentProps<typeof BaseButton>, "className" | "style" | "title"> & VariantProps<typeof buttonLook> & TooltipProps

/**
 * Any clickable action that isn't a link: toolbar icons, form submits, menu-like rows, prompts. `tooltip` names it
 * on hover; as another part's `render` (a MenuTrigger's), wrap that part in a Tooltip instead.
 */
export function Button({ variant, size, type = "button", ...rest }: ButtonProps) {
  const { tooltip: _, shortcut: __, ...props } = rest
  return withTooltip(<BaseButton type={type} {...props} className={buttonLook({ variant, size })} />, rest, props.disabled)
}

export type ButtonLinkProps = Omit<ComponentProps<"a">, "className" | "style" | "title"> & VariantProps<typeof buttonLook> & TooltipProps

/** A link that looks like a button: for evidence and other things that open in a new tab. */
export function ButtonLink({ variant, size, ...rest }: ButtonLinkProps) {
  const { tooltip: _, shortcut: __, ...props } = rest
  return withTooltip(<a target="_blank" rel="noreferrer" {...props} className={buttonLook({ variant, size })} />, rest)
}

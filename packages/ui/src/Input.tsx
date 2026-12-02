import { Input as BaseInput } from "@ui-sdk/react/input"
import { Textarea as BaseTextarea } from "@ui-sdk/react/textarea"
import { SearchIcon } from "lucide-react"
import type { ComponentProps } from "react"
import { variants, type VariantProps } from "./variants.ts"

const field = variants(
  "w-full min-w-0 rounded-md text-ink outline-none placeholder:text-faint",
  {
    variant: {
      boxed: "border border-line bg-surface px-2.5 focus:border-accent focus:ring-1 focus:ring-accent",
      bare: "border border-transparent bg-transparent px-0 focus:ring-0",
      title: "border border-transparent bg-transparent px-0 text-[22px] font-semibold tracking-tight",
      card: "border border-line bg-raised px-2.5 shadow-card focus:border-accent",
    },
    size: { sm: "h-7 text-xs", md: "h-8 text-[13px]", auto: "" },
  },
  { variant: "boxed", size: "md" },
)

export type InputProps = Omit<ComponentProps<typeof BaseInput>, "className" | "style" | "size"> & VariantProps<typeof field>

/** A single-line text field. */
export function Input({ variant, size, ...props }: InputProps) {
  return <BaseInput {...props} className={field({ variant, size: variant === "title" ? "auto" : size })} />
}

export type SearchInputProps = Omit<ComponentProps<typeof BaseInput>, "className" | "style" | "size"> & {
  readonly variant?: "boxed" | "bare"
  readonly size?: "sm" | "md"
}

/** A search field with a magnifier at its start, for typing to narrow a list (filters, emoji, threads). */
export function SearchInput({ variant = "boxed", size, ...props }: SearchInputProps) {
  return (
    <span className="relative flex min-w-0 items-center">
      <SearchIcon aria-hidden className="pointer-events-none absolute left-2 size-3.5 text-faint" />
      <BaseInput type="search" {...props} className={`${field({ variant, size })} pl-7`} />
    </span>
  )
}

const area = variants(
  "w-full min-w-0 rounded-md text-[13px] leading-relaxed text-ink outline-none placeholder:text-faint",
  {
    variant: {
      boxed: "min-h-28 resize-y border border-line bg-surface p-2.5 focus:border-accent focus:ring-1 focus:ring-accent",
      comment: "min-h-16 resize-y border border-line bg-raised p-2.5 shadow-card focus:border-accent",
      /** Borderless auto-growing textarea inside a composite composer box (Cello chat). */
      composer: "max-h-40 min-h-[52px] resize-none bg-transparent px-3 pt-2.5 pb-1 [field-sizing:content] disabled:cursor-not-allowed",
      /** Roomier composer textarea for Chat home's centered prompt box. */
      composerLg: "max-h-48 min-h-[84px] resize-none bg-transparent px-4 pt-3.5 pb-1.5 text-[14px] [field-sizing:content] disabled:cursor-not-allowed",
    },
  },
  { variant: "boxed" },
)

export type TextareaProps = Omit<ComponentProps<typeof BaseTextarea>, "className" | "style"> & VariantProps<typeof area>

/** A multi-line text field: descriptions, comments, the chat composer. */
export function Textarea({ variant, ...props }: TextareaProps) {
  return <BaseTextarea {...props} className={area({ variant })} />
}

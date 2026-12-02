import { Button as BaseButton } from "@ui-sdk/react/button"
import type { ComponentProps } from "react"
import { variants, type VariantProps } from "./variants.ts"

const imageLook = variants(
  "outline-none focus-visible:ring-2 focus-visible:ring-ring",
  {
    variant: {
      /** A screenshot's thumbnail, framed. */
      thumb: "block cursor-zoom-in overflow-hidden rounded border border-line bg-sunken hover:border-line-strong",
      /** A diagram in a page, as wide as the page. */
      diagram: "block w-full cursor-zoom-in rounded-md",
      /** The viewer's image fitted to the panel; a press zooms to full size. */
      fit: "flex size-full cursor-zoom-in items-center justify-center p-4 focus-visible:ring-inset",
      /** The viewer's image at full size; a press fits it again. */
      full: "m-auto shrink-0 cursor-zoom-out focus-visible:ring-inset",
    },
    size: {
      /** As large as the picture inside. */
      auto: "",
      /** A small thumbnail. */
      sm: "h-14 w-20",
      /** A larger thumbnail. */
      md: "h-16 w-24",
    },
  },
  { variant: "thumb", size: "auto" },
)

/** A picture you press to see it larger: a screenshot's thumbnail, a diagram, the viewer's image. Name it with `aria-label`. */
export function ImageButton({ variant, size, type = "button", ...props }: Omit<ComponentProps<typeof BaseButton>, "className" | "style"> & VariantProps<typeof imageLook>) {
  return <BaseButton type={type} {...props} className={imageLook({ variant, size })} />
}

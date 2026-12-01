import { variants, type VariantProps } from "./variants.ts"

const dot = variants(
  "inline-block shrink-0",
  {
    size: {
      sm: "size-2 rounded-[2px]",
      md: "size-2.5 rounded-[3px]",
      lg: "size-3 rounded-[3px]",
    },
  },
  { size: "md" },
)

/** A project's coloured square swatch, shared by the sidebar, breadcrumb, command bar and chat project picker. */
export function ProjectDot({ color, size }: { readonly color: string } & VariantProps<typeof dot>) {
  return <i aria-hidden className={dot({ size })} style={{ background: color }} />
}

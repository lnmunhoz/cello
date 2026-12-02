import { Link, type LinkProps } from "@tanstack/react-router"
import { buttonLook, type VariantProps } from "@cello/ui"
import type { ReactNode } from "react"

export type LinkButtonProps = Omit<LinkProps, "className" | "style"> & VariantProps<typeof buttonLook> & { children: ReactNode }

/** An in-app route link that looks like a button: "Go to the board" on a Not found screen. */
export function LinkButton({ variant, size, ...props }: LinkButtonProps) {
  return <Link {...props} className={buttonLook({ variant, size })} />
}

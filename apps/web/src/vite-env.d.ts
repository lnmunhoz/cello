/// <reference types="vite/client" />
import type { BuildStamp } from "@cello/release/build"

declare global {
  /** The build this bundle is (CEL-37), stamped by apps/web/buildStamp.ts at `vite build` and in dev. */
  const __CELLO_BUILD__: BuildStamp
}

declare module "react" {
  interface CSSProperties {
    /** A CSS custom property, which a Tailwind class like `col-start-(--board-column)` reads. */
    readonly [variable: `--${string}`]: string | number | undefined
  }
}

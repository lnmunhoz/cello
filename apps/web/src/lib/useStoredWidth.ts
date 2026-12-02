import { readWidth, type WidthRule } from "@cello/ui"
import { useState } from "react"
import { readStored, writeStored } from "./storage.ts"

/**
 * A panel's width that the person resizes, remembered on this device under `key`. The setter saves
 * when asked (at the end of a drag, on a key press), not on every move.
 */
export function useStoredWidth(key: string, rule: WidthRule): readonly [number, (width: number, persist: boolean) => void] {
  const [width, setWidth] = useState(() => readWidth(readStored(key), rule))
  const resize = (next: number, persist: boolean) => {
    setWidth(next)
    if (persist) writeStored(key, String(next))
  }
  return [width, resize]
}

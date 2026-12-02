// The library's keyboard shortcuts, re-exported so the app takes them from @cello/ui like everything else.
import { formatShortcut as baseFormat, useShortcut as useBaseShortcut, useShortcutHint as useBaseHint } from "@ui-sdk/react/shortcuts"

/** Binds keys like "mod+shift+c" to a handler while the component is mounted; `null` binds nothing. */
export const useShortcut = useBaseShortcut

/** A shortcut's keys as this platform writes them (⌘S on a Mac, Ctrl+S elsewhere) and its `aria-keyshortcuts`, for a hint by its action. */
export const useShortcutHint = useBaseHint

/** A shortcut's keys as this platform writes them, outside a component (a list of commands, a handler). */
export const formatShortcut = baseFormat

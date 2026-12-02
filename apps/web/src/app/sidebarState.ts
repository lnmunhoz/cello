// The left sidebar: expanded (as wide as you dragged it), collapsed to a rail of icons, or hidden.
// Remembered on this device. Pure, so the rules are tested once here; Sidebar.tsx renders them.
import type { TooltipTrigger, WidthRule } from "@cello/ui"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type { ComponentProps } from "react"
import { CHAT_WIDTH } from "../chat/panelState.ts"

export type SidebarMode = "expanded" | "rail" | "hidden"

export interface SidebarState {
  readonly mode: SidebarMode
  /** What ⌘B collapses it to: the last way it was collapsed with a button. */
  readonly collapsed: "rail" | "hidden"
}

export const DEFAULT_SIDEBAR: SidebarState = { mode: "expanded", collapsed: "rail" }

export const SIDEBAR_KEY = "cello:sidebar"
export const SIDEBAR_WIDTH_KEY = "cello:sidebar-width"
/** ⌘B on a Mac, Ctrl+B elsewhere: free in Chrome, Safari and the desktop app's menus (⌘\ is the desktop panel's). */
export const SIDEBAR_SHORTCUT = "mod+b"

/** In px. It starts as wide as it always was. */
export const SIDEBAR_WIDTH: WidthRule = { initial: 240, min: 200, max: 400, minRest: 480, step: 16 }

const isMode = Schema.is(Schema.Literals(["expanded", "rail", "hidden"]))

/** What localStorage holds, field by field, with the default for anything missing or broken. */
export const readSidebar = (stored: string | null): SidebarState => {
  try {
    const saved: unknown = stored === null ? null : JSON.parse(stored)
    const mode = Predicate.hasProperty(saved, "mode") && isMode(saved.mode) ? saved.mode : DEFAULT_SIDEBAR.mode
    const kept = Predicate.hasProperty(saved, "collapsed") ? saved.collapsed : undefined
    return { mode, collapsed: kept === "rail" || kept === "hidden" ? kept : mode === "hidden" ? "hidden" : "rail" }
  } catch {
    return DEFAULT_SIDEBAR
  }
}

export const writeSidebar = (state: SidebarState): string => JSON.stringify(state)

/** Below this window width (px) the sidebar starts as the rail. */
export const NARROW_WIDTH = 768

/** Minimum room (px) the board column keeps before an expanded sidebar collapses to its rail. */
export const BOARD_MIN_WIDTH = 360

/** Right margin (px) on the main card (`mr-2`). */
const MAIN_RIGHT_MARGIN = 8

/**
 * Whether the shell automatically collapses an expanded sidebar to its icon rail: in a narrow window,
 * while a centered chat thread shows the board docked beside it (so the chat keeps a ~700px measure), or when
 * both the chat panel and another right panel (viewer or task panel) would squeeze the board below 360px.
 */
export const needsSidebarRail = (layout: {
  readonly narrow: boolean
  readonly chatWithBoard: boolean
  readonly windowWidth: number
  readonly sidebarWidth: number
  readonly chatOpen: boolean
  readonly siblingMin: number
}): boolean => {
  if (layout.narrow || layout.chatWithBoard) return true
  if (!layout.chatOpen || layout.siblingMin <= 0 || layout.windowWidth <= 0) return false
  const boardWidth = layout.windowWidth - layout.sidebarWidth - MAIN_RIGHT_MARGIN - CHAT_WIDTH.min - layout.siblingMin
  return boardWidth < BOARD_MIN_WIDTH
}

/**
 * What the sidebar shows. In a narrow window, centered chat, or cramped dual-panel layout an expanded
 * sidebar shows as the rail, unless it was expanded on purpose there (`expandedHere`); that rail is
 * never saved, so leaving that layout shows the saved state again. Buttons and ⌘B act on what's shown.
 */
export const shownSidebar = (
  state: SidebarState,
  window: { readonly narrow: boolean; readonly autoRail?: boolean; readonly expandedHere: boolean },
): SidebarState =>
  (window.narrow || window.autoRail === true) && !window.expandedHere && state.mode === "expanded" ? { ...state, mode: "rail" } : state

/** A button's choice. Collapsing one way makes that the way ⌘B collapses it next time. */
export const setSidebarMode = (state: SidebarState, mode: SidebarMode): SidebarState =>
  mode === "expanded" ? { ...state, mode } : { mode, collapsed: mode }

/** ⌘B: the expanded sidebar collapses (to the rail, or hidden if that's how it was last collapsed); a collapsed one expands. */
export const toggleSidebar = (state: SidebarState): SidebarState =>
  state.mode === "expanded" ? { ...state, mode: state.collapsed } : { ...state, mode: "expanded" }

/** What a rail's one tooltip says for the item under the pointer (or focused): the sidebar's rail and the Issues tab's filter rail. */
export interface RailHint {
  readonly label: string
  readonly shortcut?: string | undefined
}

/** The hint a rail item gave its shared tooltip, read back from the tooltip's untyped payload. */
export const railHintOf = (payload: unknown): RailHint | undefined =>
  Predicate.hasProperty(payload, "label") && typeof payload.label === "string"
    ? { label: payload.label, shortcut: Predicate.hasProperty(payload, "shortcut") && typeof payload.shortcut === "string" ? payload.shortcut : undefined }
    : undefined

/** A rail item's element, which its tooltip trigger renders as. */
export type RailItem = NonNullable<ComponentProps<typeof TooltipTrigger>["render"]>

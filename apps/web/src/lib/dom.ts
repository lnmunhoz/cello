// Type guards for values the page's own DOM hands us (an event's target, the focused element). The disable and
// its reason live here once, instead of beside every check.
/* oxlint-disable @nkzw/no-instanceof -- DOM nodes and events in the page's own realm, where instanceof is the check */

export const isNode = (value: unknown): value is Node => value instanceof Node
export const isElement = (value: unknown): value is Element => value instanceof Element
export const isHTMLElement = (value: unknown): value is HTMLElement => value instanceof HTMLElement
/** A key press or a click: an event that says whether ⌘ or Ctrl was held. */
export const isKeyOrMouseEvent = (value: unknown): value is KeyboardEvent | MouseEvent => value instanceof KeyboardEvent || value instanceof MouseEvent

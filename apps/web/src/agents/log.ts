// The Agents page's live log (CEL-106): the words and numbers only the page shows, kept pure so they're tested
// here. What `cello agents log` shows too (durations, previews, why there's no log) is in @cello/client/sync/agentLog.
/** Text split on its backticks, so what's between a pair can show as code. */
export const codeParts = (text: string): ReadonlyArray<{ readonly text: string; readonly code: boolean }> =>
  text.split("`").map((part, i) => ({ text: part, code: i % 2 === 1 })).filter((part) => part.text !== "")

/** Within this many pixels of the end, the log counts as scrolled to the bottom: it follows new steps. */
export const BOTTOM_SLACK = 24

export const atBottom = (el: { readonly scrollTop: number; readonly clientHeight: number; readonly scrollHeight: number }): boolean =>
  el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK

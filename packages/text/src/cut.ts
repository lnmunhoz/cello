// Long text cut short for a reader with little room: a tool row, a card line, a chat read's answer.

/** `text` cut to `max` characters, by code point so an emoji never splits in half. */
export const cut = (text: string, max: number) => {
  // oxlint-disable-next-line typescript/no-misused-spread -- code points on purpose: the cut never splits a surrogate pair (cut.test.ts)
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text
}

/** `text` on one line: every run of whitespace one space, trimmed, then cut to `max`. */
export const oneLine = (text: string, max: number) => cut(text.replaceAll(/\s+/g, " ").trim(), max)

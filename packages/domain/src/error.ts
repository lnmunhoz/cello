/** A thrown value's message: an Error's own, else the value as text. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

// NDJSON on `cello chat serve`'s stdio (CEL-153): one JSON value per line. CliEnv.readStdin reads stdin whole, so
// chat reads it as a stream of lines instead.
import * as Stream from "effect/Stream"

/** The longest line read: commands are small, so a longer one is dropped unread. */
export const MAX_LINE = 64 * 1024

/** What a line over MAX_LINE reads as. */
export const TOO_LONG: unique symbol = Symbol("too long")

const parse = (line: string): unknown => {
  if (line.length > MAX_LINE) return TOO_LONG
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

/** Each non-empty line's JSON value: null for a line that isn't JSON, TOO_LONG for one over MAX_LINE characters. */
export const jsonLines = <E, R>(input: Stream.Stream<Uint8Array, E, R>): Stream.Stream<unknown, E, R> =>
  input.pipe(Stream.decodeText(), Stream.splitLines, Stream.filter((line) => line.trim() !== ""), Stream.map(parse))

/** `value` as one line. */
export const ndjsonLine = (value: unknown): string => `${JSON.stringify(value)}\n`

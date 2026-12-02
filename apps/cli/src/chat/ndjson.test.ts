import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { jsonLines, MAX_LINE, ndjsonLine, TOO_LONG } from "./ndjson.ts"

const bytes = (...chunks: string[]) => {
  const all = new TextEncoder().encode(chunks.join(""))
  // Cut where the chunks were, in bytes, so a character can be split between two reads.
  const cuts: number[] = []
  for (const chunk of chunks) cuts.push((cuts.at(-1) ?? 0) + new TextEncoder().encode(chunk).length)
  return Stream.fromIterable(cuts.map((end, i) => all.slice(i === 0 ? 0 : cuts[i - 1]!, end)))
}

describe("jsonLines: one value per line of stdin", () => {
  it.effect("joins lines split between reads, splits reads holding several, and keeps the last line without a newline", () =>
    Effect.gen(function* () {
      const values = yield* Stream.runCollect(jsonLines(bytes('{"kind":"sta', 'tus"}\n{"kind":"stop"}\n\n{"text":"ça va"}\n{"kind":"listThreads"}')))
      expect(values).toEqual([{ kind: "status" }, { kind: "stop" }, { text: "ça va" }, { kind: "listThreads" }])
    }))

  it.effect("a line that isn't JSON reads as null, and the lines after it still read", () =>
    Effect.gen(function* () {
      expect(yield* Stream.runCollect(jsonLines(bytes("not json\n", '{"kind":"stop"}\n')))).toEqual([null, { kind: "stop" }])
    }))

  it.effect("a line over 64 KB reads as TOO_LONG, unparsed, and the next line still reads", () =>
    Effect.gen(function* () {
      const long = JSON.stringify({ kind: "send", text: "x".repeat(MAX_LINE) })
      expect(yield* Stream.runCollect(jsonLines(bytes(`${long}\n`, '{"kind":"stop"}\n')))).toEqual([TOO_LONG, { kind: "stop" }])
    }))

  it.effect("a character split between two reads stays whole", () =>
    Effect.gen(function* () {
      const text = JSON.stringify({ text: "日本" })
      const raw = new TextEncoder().encode(`${text}\n`)
      const split = Stream.fromIterable([raw.slice(0, 11), raw.slice(11)])
      expect(yield* Stream.runCollect(jsonLines(split))).toEqual([{ text: "日本" }])
    }))
})

describe("ndjsonLine", () => {
  it("is one line, whatever the text holds", () => {
    expect(ndjsonLine({ kind: "delta", messageId: "m", text: "a\nb" })).toBe('{"kind":"delta","messageId":"m","text":"a\\nb"}\n')
  })
})

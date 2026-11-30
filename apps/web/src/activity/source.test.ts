import type { Actor } from "@cello/contract/entities"
import { describe, expect, it } from "vitest"
import { parseActivitySearch, sourceLabel, sourceOptions } from "./source.ts"

const actor = (id: string, name: string, kind: "human" | "agent"): Actor => ({ id, name, kind, client: name, color: "#888888", createdAt: 0 })
const actors: Record<string, Actor> = {
  me: actor("me", "Lucas", "human"),
  cc: actor("cc", "Claude Code · T3 Code", "agent"),
  codex: actor("codex", "Codex", "agent"),
  codex2: actor("codex2", "Codex", "agent"),
  cli: actor("cli", "CLI", "agent"),
}

describe("the Activity tab's source filter (CEL-45)", () => {
  it("reads ?source= as a non-empty string, and nothing else", () => {
    expect(parseActivitySearch({ source: "Codex" })).toEqual({ source: "Codex" })
    expect(parseActivitySearch({ source: "" })).toEqual({})
    expect(parseActivitySearch({ source: 3 })).toEqual({})
    expect(parseActivitySearch({})).toEqual({})
  })

  it("reads ?source=you, in any case, as You", () => {
    expect(parseActivitySearch({ source: "You" })).toEqual({ source: "you" })
    expect(parseActivitySearch({ source: "YOU" })).toEqual({ source: "you" })
    expect(sourceOptions({ actors }, ["me"], parseActivitySearch({ source: "You" }).source).map((o) => o.label)).toEqual(["All", "You"])
  })

  it("reads ?source=all, in any case, as All", () => {
    expect(parseActivitySearch({ source: "all" })).toEqual({})
    expect(parseActivitySearch({ source: "ALL" })).toEqual({})
    expect(parseActivitySearch({ source: "All" })).toEqual({})
  })

  it("lists All, You, then the agents with activity in the project by name, each name once", () => {
    expect(sourceOptions({ actors }, ["codex", "me", "cc", "codex2"], undefined).map((o) => o.label)).toEqual(["All", "You", "Claude Code · T3 Code", "Codex"])
    expect(sourceOptions({ actors }, ["codex"], undefined).map((o) => o.value)).toEqual(["all", "you", "Codex"])
  })

  it("keeps the chosen source in the list when no change of its is loaded", () => {
    expect(sourceOptions({ actors }, ["me"], "Gemini").map((o) => o.label)).toEqual(["All", "You", "Gemini"])
  })

  it("names a source as the filter and the empty state say it", () => {
    expect(sourceLabel(undefined)).toBe("All")
    expect(sourceLabel("you")).toBe("You")
    expect(sourceLabel("Codex")).toBe("Codex")
  })
})

// Cello is public: anyone can point their agent at it and set it up for their own board (CEL-95).
// What it prints speaks of "the human" who owns the board, or uses the name the board knows them by, never the name of the person who happens to maintain Cello (CEL-98).
import { describe, expect, it } from "vitest"
import { GUIDE } from "@cello/mcp/guide"

const MAINTAINER = /\bLucas\b/

describe("text Cello ships into other people's repos and sessions", () => {
  it("`cello guide` (docs/cli.md, the command reference included) names no particular person", () => {
    const lines = GUIDE.split("\n").filter((line) => MAINTAINER.test(line))
    expect(lines).toEqual([])
  })
})

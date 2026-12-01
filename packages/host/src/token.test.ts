import { describe, expect, it } from "vitest"
import { isTokenText, MIN_SERVER_TOKEN_LENGTH } from "./token.ts"

// One rule for the box's token, which the CLI sends in a header and the board keeps in a cookie.
describe("isTokenText", () => {
  it("takes what `openssl rand -hex 32` and base64 make", () => {
    expect(isTokenText("0123456789abcdef".repeat(4))).toBe(true)
    expect(isTokenText("aB3+/=_-.~!#$%&'()*:<>?@[]^`{|}")).toBe(true)
  })

  it("refuses whitespace, control and non-ASCII characters, and what a cookie can't hold", () => {
    for (const bad of ["", "tok en", "tok\ten", "tok\nen", "tok\u0007en", "tökén", "tok en", "tok\"en", "tok,en", "tok;en", "tok\\en", "tok\u007fen"]) {
      expect(isTokenText(bad), JSON.stringify(bad)).toBe(false)
    }
  })

  it("the server's token is at least 32 characters", () => {
    expect(MIN_SERVER_TOKEN_LENGTH).toBe(32)
  })
})

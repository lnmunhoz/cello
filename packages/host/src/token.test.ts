import { describe, expect, it } from "vitest"
import { isServerToken, isTokenText, MIN_SERVER_TOKEN_LENGTH } from "./token.ts"

// One rule for the box's token, which the CLI sends in a header and the board keeps in a cookie.
describe("isTokenText", () => {
  it("takes what `openssl rand -hex 32` and base64 make", () => {
    expect(isTokenText("0123456789abcdef".repeat(4))).toBe(true)
    expect(isTokenText("aB3+/=_-.~!#$%&'()*:<>?@[]^`{|}")).toBe(true)
  })

  it("refuses whitespace, control and non-ASCII characters, and what a cookie can't hold", () => {
    for (const bad of ["", "tok en", "tok\ten", "tok\nen", "tok\u0007en", "tökén", "tok en", "tok\"en", "tok,en", "tok;en", String.raw`tok\en`, "tok\u007fen"]) {
      expect(isTokenText(bad), JSON.stringify(bad)).toBe(false)
    }
  })

  // There's no rate limit on guesses, so the server's token carries the weight: what `openssl rand -hex 32` makes.
  it("the server's token is at least 64 characters, and not one character repeated", () => {
    expect(MIN_SERVER_TOKEN_LENGTH).toBe(64)
    expect(isServerToken("0123456789abcdef".repeat(4))).toBe(true)
    expect(isServerToken("0123456789abcdef".repeat(4).slice(1))).toBe(false)
    expect(isServerToken("a".repeat(80))).toBe(false)
    expect(isServerToken(`${"0123456789abcdef".repeat(4)};`)).toBe(false)
  })
})

import { describe, expect, it } from "vitest"
import { AUTH_COOKIE } from "@cello/host/token"
import { isAuthorized, isLoginRequest, isPageRequest, sameToken, sessionCookie } from "./Auth.ts"

const TOKEN = "t".repeat(64)

describe("isLoginRequest", () => {
  it("is GET or POST on exactly /login, with or without a query", () => {
    expect(isLoginRequest("GET", "/login")).toBe(true)
    expect(isLoginRequest("POST", "/login?next=/")).toBe(true)
    for (const url of ["//x/login", "//login", "/login/", "/x/login", "/LOGIN"]) expect(isLoginRequest("GET", url)).toBe(false)
    for (const method of ["PUT", "DELETE", "OPTIONS", "HEAD"]) expect(isLoginRequest(method, "/login")).toBe(false)
  })
})

describe("sameToken", () => {
  it("is true only for the exact token", () => {
    expect(sameToken(TOKEN, TOKEN)).toBe(true)
    expect(sameToken(`${TOKEN}x`, TOKEN)).toBe(false)
    expect(sameToken(TOKEN.slice(1), TOKEN)).toBe(false)
    expect(sameToken("", TOKEN)).toBe(false)
    expect(sameToken(undefined, TOKEN)).toBe(false)
  })
})

describe("isAuthorized", () => {
  it("takes the token as a Bearer header or the cello_token cookie", () => {
    expect(AUTH_COOKIE).toBe("cello_token")
    expect(isAuthorized({ authorization: `Bearer ${TOKEN}` }, {}, TOKEN)).toBe(true)
    expect(isAuthorized({ authorization: `bearer ${TOKEN}` }, {}, TOKEN)).toBe(true)
    expect(isAuthorized({}, { cello_token: TOKEN }, TOKEN)).toBe(true)
  })

  it("refuses no token, a wrong one, and other schemes", () => {
    expect(isAuthorized({}, {}, TOKEN)).toBe(false)
    expect(isAuthorized({ authorization: "Bearer nope" }, {}, TOKEN)).toBe(false)
    expect(isAuthorized({ authorization: TOKEN }, {}, TOKEN)).toBe(false)
    expect(isAuthorized({ authorization: `Basic ${TOKEN}` }, {}, TOKEN)).toBe(false)
    expect(isAuthorized({}, { cello_token: "nope" }, TOKEN)).toBe(false)
    expect(isAuthorized({}, { other: TOKEN }, TOKEN)).toBe(false)
  })
})

describe("isPageRequest", () => {
  it("is a GET that accepts HTML", () => {
    expect(isPageRequest("GET", { accept: "text/html,application/xhtml+xml,*/*;q=0.8" })).toBe(true)
    expect(isPageRequest("GET", { accept: "*/*" })).toBe(false)
    expect(isPageRequest("GET", {})).toBe(false)
    expect(isPageRequest("POST", { accept: "text/html" })).toBe(false)
  })
})

describe("sessionCookie", () => {
  it("is HttpOnly, Secure, SameSite=Strict, for the whole site, for 400 days", () => {
    expect(sessionCookie(TOKEN)).toBe(`cello_token=${TOKEN}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=34560000`)
  })
})


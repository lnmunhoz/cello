import { describe, expect, it } from "vitest"
import { loginPage, makeLogin } from "./Login.ts"

const TOKEN = "k".repeat(40)

describe("makeLogin", () => {
  it("is ok for the token and wrong for anything else, until 10 tries in a minute; then limited, even for the token", () => {
    const login = makeLogin(TOKEN)
    expect(login(TOKEN, 0)).toBe("ok")
    for (let i = 1; i < 10; i++) expect(login("nope", i)).toBe("wrong")
    expect(login(TOKEN, 10)).toBe("limited")
    // The try at 0 is a minute old: one slot frees up, and the next fills it.
    expect(login(TOKEN, 60_000)).toBe("ok")
    expect(login(TOKEN, 60_000)).toBe("limited")
    expect(login(undefined, 60_001)).toBe("wrong")
  })
})

describe("loginPage", () => {
  it("is a form posting one password field to /login, with the message when there is one", () => {
    expect(loginPage()).toContain(`<form method="post" action="/login">`)
    expect(loginPage()).toContain(`name="token" type="password"`)
    expect(loginPage()).not.toContain(`role="alert"`)
    expect(loginPage("Wrong token.")).toContain(`<p role="alert">Wrong token.</p>`)
  })
})

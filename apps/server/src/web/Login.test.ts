import { describe, expect, it } from "vitest"
import { loginPage } from "./Login.ts"

describe("loginPage", () => {
  it("is a form posting one password field to /login, with the message when there is one", () => {
    expect(loginPage()).toContain(`<form method="post" action="/login">`)
    expect(loginPage()).toContain(`name="token" type="password"`)
    expect(loginPage()).not.toContain(`role="alert"`)
    expect(loginPage("Wrong token.")).toContain(`<p role="alert">Wrong token.</p>`)
  })
})

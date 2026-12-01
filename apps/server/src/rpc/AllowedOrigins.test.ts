import { describe, expect, it } from "vitest"
import { isAllowedRequest } from "./AllowedOrigins.ts"

describe("isAllowedRequest", () => {
  it("allows 127.0.0.1 and localhost on the server port and the Vite port", () => {
    expect(isAllowedRequest({ host: "127.0.0.1:4748" }, 4748)).toBe(true)
    expect(isAllowedRequest({ host: "localhost:4748", origin: "http://localhost:5199" }, 4748)).toBe(true)
    expect(isAllowedRequest({ host: "localhost:5199", origin: "http://127.0.0.1:5199" }, 4748)).toBe(true)
  })

  it("refuses other hosts, other origins, other ports and a missing Host", () => {
    expect(isAllowedRequest({ host: "evil.example:4748" }, 4748)).toBe(false)
    expect(isAllowedRequest({ host: "127.0.0.1:4748", origin: "http://evil.example" }, 4748)).toBe(false)
    expect(isAllowedRequest({ host: "127.0.0.1:4748", origin: "http://localhost:3000" }, 4748)).toBe(false)
    expect(isAllowedRequest({ host: "127.0.0.1:9999" }, 4748)).toBe(false)
    expect(isAllowedRequest({}, 4748)).toBe(false)
    expect(isAllowedRequest({ host: "127.0.0.1:4748", origin: "null" }, 4748)).toBe(false)
  })
})

describe("isAllowedRequest with allowed hosts (a board behind a proxy, CEL-237)", () => {
  const hosts = ["cello.box"]

  it("accepts each host as a bare Host or on :443, with no origin or exactly https://<host>", () => {
    expect(isAllowedRequest({ host: "cello.box" }, 4747, hosts)).toBe(true)
    expect(isAllowedRequest({ host: "cello.box:443" }, 4747, hosts)).toBe(true)
    expect(isAllowedRequest({ host: "Cello.Box", origin: "https://cello.box" }, 4747, hosts)).toBe(true)
    expect(isAllowedRequest({ host: "cello.box:443", origin: "https://cello.box" }, 4747, hosts)).toBe(true)
  })

  it("refuses any other origin, port or host", () => {
    expect(isAllowedRequest({ host: "cello.box", origin: "http://cello.box" }, 4747, hosts)).toBe(false)
    expect(isAllowedRequest({ host: "cello.box", origin: "https://cello.box:443" }, 4747, hosts)).toBe(false)
    expect(isAllowedRequest({ host: "cello.box", origin: "https://cello.box.evil" }, 4747, hosts)).toBe(false)
    expect(isAllowedRequest({ host: "cello.box", origin: "https://evil.example" }, 4747, hosts)).toBe(false)
    expect(isAllowedRequest({ host: "cello.box", origin: "http://127.0.0.1:4747" }, 4747, hosts)).toBe(false)
    expect(isAllowedRequest({ host: "cello.box:4747" }, 4747, hosts)).toBe(false)
    expect(isAllowedRequest({ host: "cello.box:80" }, 4747, hosts)).toBe(false)
    expect(isAllowedRequest({ host: "other.box" }, 4747, hosts)).toBe(false)
    expect(isAllowedRequest({ host: "127.0.0.1:4747", origin: "https://cello.box" }, 4747, hosts)).toBe(false)
  })

  it("leaves the loopback rules as they were", () => {
    expect(isAllowedRequest({ host: "127.0.0.1:4747" }, 4747, hosts)).toBe(true)
    expect(isAllowedRequest({ host: "localhost:4747", origin: "http://localhost:5199" }, 4747, hosts)).toBe(true)
    expect(isAllowedRequest({ host: "127.0.0.1:4747", origin: "http://evil.example" }, 4747, hosts)).toBe(false)
    // Without allowed hosts, a bare host is refused as before.
    expect(isAllowedRequest({ host: "cello.box" }, 4747)).toBe(false)
    expect(isAllowedRequest({ host: "cello.box" }, 4747, [])).toBe(false)
  })
})

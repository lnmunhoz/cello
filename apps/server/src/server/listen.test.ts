import { serverUrl } from "@cello/host/serverLock"
import { describe, expect, it } from "vitest"
import { DEFAULT_HOST, isLoopback, listenFromEnv, listenProblem, listenUrl } from "./listen.ts"

const TOKEN = "a".repeat(64)
const noFile = (file: string): string => {
  throw new Error(`read ${file}`)
}

describe("listenFromEnv", () => {
  it("is 127.0.0.1 with no allowed hosts and no token when nothing is set", () => {
    expect(DEFAULT_HOST).toBe("127.0.0.1")
    expect(listenFromEnv({}, noFile)).toEqual({ host: "127.0.0.1", allowedHosts: [], token: undefined })
    expect(listenFromEnv({ CELLO_HOST: "", CELLO_ALLOWED_HOSTS: "", CELLO_SERVER_TOKEN: "" }, noFile)).toEqual({ host: "127.0.0.1", allowedHosts: [], token: undefined })
  })

  it("reads the host, the comma-separated allowed hosts (trimmed, lowercased) and the token", () => {
    expect(listenFromEnv({ CELLO_HOST: "0.0.0.0", CELLO_ALLOWED_HOSTS: " Cello.box , other.box,", CELLO_SERVER_TOKEN: TOKEN }, noFile))
      .toEqual({ host: "0.0.0.0", allowedHosts: ["cello.box", "other.box"], token: TOKEN })
  })

  it("reads the token from CELLO_SERVER_TOKEN_FILE, trimmed; CELLO_SERVER_TOKEN wins over it", () => {
    const files = { "/run/secrets/token": `  ${TOKEN}\n` } as Record<string, string>
    const read = (file: string) => files[file] ?? noFile(file)
    expect(listenFromEnv({ CELLO_SERVER_TOKEN_FILE: "/run/secrets/token" }, read).token).toBe(TOKEN)
    expect(listenFromEnv({ CELLO_SERVER_TOKEN_FILE: "/run/secrets/token", CELLO_SERVER_TOKEN: "b".repeat(40) }, read).token).toBe("b".repeat(40))
  })

  it("says which file it couldn't read, never what's in it", () => {
    expect(() => listenFromEnv({ CELLO_SERVER_TOKEN_FILE: "/missing" }, noFile)).toThrow("Couldn't read CELLO_SERVER_TOKEN_FILE (/missing).")
  })
})

describe("isLoopback", () => {
  it("is 127.0.0.0/8, ::1 and localhost", () => {
    for (const host of ["127.0.0.1", "127.1.2.3", "::1", "[::1]", "localhost", "LOCALHOST"]) expect(isLoopback(host)).toBe(true)
    for (const host of ["0.0.0.0", "::", "192.168.1.2", "100.64.0.1", "cello.box", "127.0.0.1.evil", "1270.0.0.1"]) expect(isLoopback(host)).toBe(false)
  })
})

describe("listenProblem (fails closed)", () => {
  it("is nothing for the default: loopback, no token", () => {
    expect(listenProblem({ host: "127.0.0.1", allowedHosts: [], token: undefined })).toBeNull()
    expect(listenProblem({ host: "localhost", allowedHosts: [], token: TOKEN })).toBeNull()
    expect(listenProblem({ host: "0.0.0.0", allowedHosts: ["cello.box"], token: TOKEN })).toBeNull()
  })

  it("refuses an address other machines can reach without a token", () => {
    expect(listenProblem({ host: "0.0.0.0", allowedHosts: [], token: undefined })).toBe(
      "CELLO_HOST=0.0.0.0 lets other machines reach the board: set CELLO_SERVER_TOKEN (or CELLO_SERVER_TOKEN_FILE) too. Make one with `openssl rand -hex 32`.",
    )
    expect(listenProblem({ host: "::", allowedHosts: [], token: undefined })).toContain("set CELLO_SERVER_TOKEN")
  })

  it("refuses allowed hosts without a token: a proxy on this machine would open the board to them", () => {
    expect(listenProblem({ host: "127.0.0.1", allowedHosts: ["cello.box"], token: undefined })).toBe(
      "CELLO_ALLOWED_HOSTS lets other machines reach the board: set CELLO_SERVER_TOKEN (or CELLO_SERVER_TOKEN_FILE) too. Make one with `openssl rand -hex 32`.",
    )
  })

  it("refuses a short token, or one a cookie can't carry, without printing it", () => {
    const short = "s".repeat(31)
    const problem = listenProblem({ host: "0.0.0.0", allowedHosts: [], token: short })
    expect(problem).toBe(
      "The token must be at least 32 characters, with no spaces, quotes, commas, semicolons or backslashes. Make one with `openssl rand -hex 32`.",
    )
    expect(problem).not.toContain(short)
    expect(listenProblem({ host: "127.0.0.1", allowedHosts: [], token: "" })).toBe(problem)
    expect(listenProblem({ host: "127.0.0.1", allowedHosts: [], token: `${TOKEN};x` })).toBe(problem)
    expect(listenProblem({ host: "127.0.0.1", allowedHosts: [], token: `${TOKEN} x` })).toBe(problem)
    expect(listenProblem({ host: "127.0.0.1", allowedHosts: [], token: "s".repeat(32) })).toBeNull()
  })

  it("refuses an allowed host with a scheme, a port or a path", () => {
    for (const bad of ["https://cello.box", "cello.box:443", "cello.box/x"]) {
      expect(listenProblem({ host: "0.0.0.0", allowedHosts: [bad], token: TOKEN })).toBe(
        `CELLO_ALLOWED_HOSTS takes host names like cello.box, without a scheme, port or path: "${bad}".`,
      )
    }
  })
})

describe("listenUrl", () => {
  it("is serverUrl's text for the default host, so the banner stays byte for byte the same", () => {
    expect(listenUrl("127.0.0.1", 4747)).toBe(serverUrl(4747))
    expect(listenUrl("0.0.0.0", 4747)).toBe("http://0.0.0.0:4747")
    expect(listenUrl("::", 4747)).toBe("http://[::]:4747")
  })
})

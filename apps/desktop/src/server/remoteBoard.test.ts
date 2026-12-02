// Opening a board on another machine in the app's sessions (CEL-237), with sessions that record what they're given:
// the token goes as a header to the board's own origins only, and a board that fails, or one given up for another
// or for this Mac's, leaves nothing behind in them.
import { describe, expect, it } from "vitest"
import { TEST_ROOT } from "@cello/host/testing/tls"
import { forgetRemote, openRemote, withToken } from "./remoteBoard.ts"

const board = { kind: "remote" as const, httpUrl: "https://cello.box:8443", wsUrl: "wss://cello.box:8443/rpc", token: "box-token", ca: TEST_ROOT }

type Request = { url: string; resourceType: string; initiatorOrigin?: string }
type Listener = ((details: Request & { requestHeaders: Record<string, string> }, callback: (response: { requestHeaders: Record<string, string> }) => void) => void) | null

type Cookie = { name: string; domain: string; path: string; secure: boolean }
type Filter = { urls: string[] }
interface FakeState {
  verify: unknown
  filter: Filter | null
  listener: Listener
  cookies: Cookie[]
  removed: Array<[string, string]>
}

/** A session that keeps its verify proc, its header listener and its cookies, as Electron's would. */
const fakeSession = (cookies: Cookie[] = []) => {
  const state: FakeState = { verify: null, filter: null, listener: null, cookies, removed: [] }
  const session = {
    setCertificateVerifyProc: (proc: unknown) => void (state.verify = proc),
    webRequest: {
      onBeforeSendHeaders: (filterOrListener: Filter | NonNullable<Listener> | null, listener?: Listener) => {
        state.filter = listener === undefined || typeof filterOrListener === "function" ? null : filterOrListener
        state.listener = listener === undefined ? (typeof filterOrListener === "function" ? filterOrListener : null) : listener
      },
    },
    cookies: {
      get: async (filter: { name?: string }) => state.cookies.filter((c) => c.name === filter.name),
      remove: async (url: string, name: string) => {
        state.removed.push([url, name])
        state.cookies = state.cookies.filter((c) => c.name !== name)
      },
    },
  }
  /** The headers the listener sends for a request to `url`, by default one the board's page made. */
  const send = (url: string, request: Partial<Request> = { resourceType: "xhr", initiatorOrigin: board.httpUrl }) => {
    const sent: Array<Record<string, string>> = []
    state.listener?.({ url, resourceType: "xhr", ...request, requestHeaders: { Accept: "*/*" } }, (response) => sent.push(response.requestHeaders))
    return sent.at(-1) ?? { Accept: "*/*" }
  }
  return { session: session as never, state, send }
}

const answering = (status: number) => {
  const asked: Array<{ url: string; init: RequestInit }> = []
  const fetch = async (url: string, init: RequestInit) => {
    asked.push({ url, init })
    return new Response(null, { status })
  }
  return { fetch, asked }
}

describe("withToken", () => {
  const fromBoard = { resourceType: "xhr", initiatorOrigin: board.httpUrl }

  it("adds the token for the board's http and WebSocket origins only: never another port, host or scheme", () => {
    const token = withToken(board)
    expect(token.urls).toEqual(["https://cello.box:8443/*", "wss://cello.box:8443/*"])
    const bearer = { Authorization: "Bearer box-token" }
    expect(token.headers({ url: "https://cello.box:8443/CEL/board", ...fromBoard }, {})).toEqual(bearer)
    expect(token.headers({ url: "wss://cello.box:8443/rpc", resourceType: "webSocket", initiatorOrigin: board.httpUrl }, {})).toEqual(bearer)
    for (const url of ["https://cello.box:9000/", "http://cello.box:8443/", "ws://cello.box:8443/rpc", "https://cello.box/", "https://cello.box:8443.evil.example/", "not a url"]) {
      expect(token.headers({ url, ...fromBoard }, { Accept: "*/*" })).toEqual({ Accept: "*/*" })
    }
  })

  // A page on another site in the panel could frame the board, or post to it, and have the token sent for it.
  it("adds it only for the board's own page, or a top-level load the app started (no initiator)", () => {
    const token = withToken(board)
    const url = "https://cello.box:8443/CEL/board"
    expect(token.headers({ url, resourceType: "mainFrame" }, {})).toEqual({ Authorization: "Bearer box-token" })
    for (const request of [
      { resourceType: "subFrame", initiatorOrigin: "https://evil.example" },
      { resourceType: "mainFrame", initiatorOrigin: "https://evil.example" },
      { resourceType: "xhr", initiatorOrigin: "https://evil.example" },
      { resourceType: "webSocket", initiatorOrigin: "https://cello.box:9000" },
      { resourceType: "image", initiatorOrigin: "null" },
      { resourceType: "subFrame" },
      { resourceType: "xhr" },
    ]) {
      expect(token.headers({ url, ...request }, {})).toEqual({})
    }
  })
})

describe("openRemote", () => {
  it("checks the board with the token, then both sessions send it to the board and verify its certificate", async () => {
    const [main, panel] = [fakeSession(), fakeSession()]
    const { fetch, asked } = answering(204)
    expect(await openRemote(board, [main.session, panel.session], fetch)).toBeNull()
    expect(asked.map((a) => [a.url, new Headers(a.init.headers).get("authorization")])).toEqual([["https://cello.box:8443/auth/check", "Bearer box-token"]])
    for (const { state, send } of [main, panel]) {
      expect(state.verify).toBeTypeOf("function")
      expect(state.filter).toEqual({ urls: ["https://cello.box:8443/*", "wss://cello.box:8443/*"] })
      expect(send("wss://cello.box:8443/rpc")).toEqual({ Accept: "*/*", Authorization: "Bearer box-token" })
      expect(send("https://cello.box:9000/")).toEqual({ Accept: "*/*" })
    }
  })

  it("leaves nothing behind when the board refuses the token or can't be reached", async () => {
    const main = fakeSession()
    expect(await openRemote(board, [main.session], answering(401).fetch)).toContain("refused this Mac's token")
    expect(main.state).toMatchObject({ verify: null, listener: null })
    const unreachable = async () => { throw new Error("net::ERR_CERT_INVALID"); }
    expect(await openRemote(board, [main.session], unreachable)).toContain("Can't reach the board at https://cello.box:8443 (net::ERR_CERT_INVALID)")
    expect(main.state).toMatchObject({ verify: null, listener: null })
  })
})

describe("forgetRemote", () => {
  it("takes back the verify proc and the header, and removes a cello_token cookie an earlier build set", async () => {
    const main = fakeSession([
      { name: "cello_token", domain: "cello.box", path: "/", secure: true },
      { name: "other", domain: "cello.box", path: "/", secure: true },
    ])
    await openRemote(board, [main.session], answering(204).fetch)
    await forgetRemote([main.session])
    expect(main.state).toMatchObject({ verify: null, listener: null })
    expect(main.send("https://cello.box:8443/")).toEqual({ Accept: "*/*" })
    expect(main.state.removed).toEqual([["https://cello.box/", "cello_token"]])
    expect(main.state.cookies.map((c) => c.name)).toEqual(["other"])
  })
})

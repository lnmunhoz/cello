// CEL-237: a server with a token needs it on every request (Bearer header or the cello_token cookie) except
// /login; AllowedOrigins answers first. Without a token, nothing about the server changes.
import * as fs from "node:fs"
import * as net from "node:net"
import * as path from "node:path"
import * as BunSocket from "@effect/platform-bun/BunSocket"
import { CelloClient, makeClientLayer } from "@cello/client/client"
import { describe, expect, it } from "@effect/vitest"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as WebFiles from "../../src/web/WebFiles.ts"
import { connect, startServer, tempDataDir } from "./harness.ts"

const TOKEN = "0123456789abcdef".repeat(4)
// Only the board frames its pages, and they load images, media and connections only from the board: an
// agent's markdown can't make the human's browser send board data to another site (CEL-239).
const CSP = "frame-ancestors 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'"
const INDEX = "<!doctype html><title>Cello</title>"

const withWeb = (dataDir: string) => {
  const dir = path.join(dataDir, "web")
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "index.html"), INDEX)
  return WebFiles.fromDirectory(dir)
}

/** A board with a token and the web app, and a fetch against it that never follows redirects. */
const tokenBoard = Effect.gen(function* () {
  const dataDir = yield* tempDataDir
  const { port } = yield* startServer(dataDir, { token: TOKEN, web: withWeb(dataDir) })
  const base = `http://127.0.0.1:${port}`
  const get = (pathname: string, init: RequestInit = {}) =>
    Effect.promise(async () => {
      const response = await fetch(`${base}${pathname}`, { redirect: "manual", ...init })
      return {
        status: response.status,
        location: response.headers.get("location"),
        cookie: response.headers.get("set-cookie"),
        csp: response.headers.get("content-security-policy"),
        body: await response.text(),
      }
    })
  return { port, base, get }
})

/** Opens a raw WebSocket to /rpc with `headers`: "open" once the handshake is accepted, else "refused". */
const handshake = (port: number, headers: Record<string, string>) =>
  Effect.promise(() =>
    new Promise<"open" | "refused">((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/rpc`, { headers } as unknown as string[])
      ws.onopen = () => {
        resolve("open")
        ws.close()
      }
      ws.onerror = () => resolve("refused")
    })
  )

/** Sends `lines` as a raw HTTP/1.1 request, exactly as written (fetch would tidy the path), and reads the status. */
const rawStatus = (port: number, lines: ReadonlyArray<string>) =>
  Effect.promise(() =>
    new Promise<number>((resolve, reject) => {
      let text = ""
      const socket = net.connect(port, "127.0.0.1", () => socket.write([...lines, `Host: 127.0.0.1:${port}`, "", ""].join("\r\n")))
      socket.on("data", (chunk) => {
        text += chunk.toString()
        const status = /^HTTP\/1\.1 (\d{3})/.exec(text)
        if (status) {
          resolve(Number(status[1]))
          socket.destroy()
        }
      })
      socket.on("error", reject)
    })
  )

const clientWith = (port: number, headers: Record<string, string>) =>
  Layer.build(makeClientLayer(BunSocket.layerWebSocket(`ws://127.0.0.1:${port}/rpc`, { headers }))).pipe(
    Effect.map((context) => Context.get(context, CelloClient)),
  )

describe("a board with a token", () => {
  it.live("refuses a WebSocket without it; one with the Bearer header or the cookie connects", () =>
    Effect.gen(function* () {
      const { port } = yield* tokenBoard
      expect(yield* handshake(port, {})).toBe("refused")
      expect(yield* handshake(port, { authorization: "Bearer wrong" })).toBe("refused")
      expect(yield* handshake(port, { authorization: `Bearer ${TOKEN}` })).toBe("open")
      expect(yield* handshake(port, { cookie: `cello_token=${TOKEN}` })).toBe("open")
      const client = yield* clientWith(port, { authorization: `Bearer ${TOKEN}` })
      expect((yield* client["snapshot.get"]({})).workspaces).toHaveLength(1)
    }).pipe(Effect.scoped))

  it.live("sends a page load to /login, and answers anything else without the token with 401", () =>
    Effect.gen(function* () {
      const { get } = yield* tokenBoard
      const page = { headers: { accept: "text/html,application/xhtml+xml" } }
      expect(yield* get("/", page)).toMatchObject({ status: 302, location: "/login" })
      expect(yield* get("/CEL/issues", page)).toMatchObject({ status: 302, location: "/login" })
      for (const pathname of ["/", "/rpc", "/attachments/abc", "/auth/check", "/nope"]) {
        expect((yield* get(pathname)).status).toBe(401)
      }
      expect((yield* get("/tasks/abc/uploads?name=a.png", { method: "POST", body: "x" })).status).toBe(401)
      expect((yield* get("/", { headers: { authorization: `Bearer ${TOKEN}`, accept: "text/html" } })).body).toBe(INDEX)
      expect((yield* get("/auth/check", { headers: { cookie: `cello_token=${TOKEN}` } })).status).toBe(204)
    }).pipe(Effect.scoped))

  it.live("/login shows the form, refuses a wrong token, and sets the cookie for the right one", () =>
    Effect.gen(function* () {
      const { get } = yield* tokenBoard
      const form = yield* get("/login", { headers: { accept: "text/html" } })
      // Another site can't frame the form to catch the token.
      expect(form).toMatchObject({ status: 200, csp: CSP })
      expect(form.body).toContain(`name="token" type="password"`)
      const post = (token: string) =>
        get("/login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }) })
      const wrong = yield* post("nope")
      expect(wrong).toMatchObject({ status: 401, cookie: null, csp: CSP })
      expect(wrong.body).toContain("Wrong token.")
      const right = yield* post(TOKEN)
      expect(right).toMatchObject({
        status: 303,
        location: "/",
        cookie: `cello_token=${TOKEN}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=34560000`,
      })
    }).pipe(Effect.scoped))

  it.live("refuses a /login body over 4 KB with 413, without reading the rest", () =>
    Effect.gen(function* () {
      const { get } = yield* tokenBoard
      const form = { "content-type": "application/x-www-form-urlencoded" }
      expect((yield* get("/login", { method: "POST", headers: form, body: `token=${"a".repeat(5000)}` })).status).toBe(413)
      expect((yield* get("/login", { method: "POST", headers: form, body: new URLSearchParams({ token: TOKEN }) })).status).toBe(303)
    }).pipe(Effect.scoped))

  it.live("opens only GET and POST on exactly /login: `//x/login` and other methods need the token", () =>
    Effect.gen(function* () {
      const { port, get } = yield* tokenBoard
      // The router matches `//x/login` as itself, but URL parsing makes its path /login.
      expect(yield* rawStatus(port, ["GET //x/login HTTP/1.1"])).toBe(401)
      expect(yield* rawStatus(port, [
        "GET //rpc/login HTTP/1.1",
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      ])).toBe(401)
      expect(yield* rawStatus(port, ["GET /login?next=/ HTTP/1.1"])).toBe(200)
      for (const method of ["PUT", "DELETE", "PATCH"]) expect((yield* get("/login", { method })).status).toBe(401)
    }).pipe(Effect.scoped))

  it.live("checks the origin first: a foreign page gets 403 with or without the token", () =>
    Effect.gen(function* () {
      const { get } = yield* tokenBoard
      expect((yield* get("/rpc", { headers: { origin: "http://evil.example" } })).status).toBe(403)
      expect((yield* get("/login", { headers: { origin: "http://evil.example" } })).status).toBe(403)
      expect((yield* get("/", { headers: { origin: "http://evil.example", authorization: `Bearer ${TOKEN}` } })).status).toBe(403)
    }).pipe(Effect.scoped))

  it.live("won't start on an address other machines reach without a token, before taking the lock", () =>
    Effect.gen(function* () {
      const dataDir = yield* tempDataDir
      const error = yield* Effect.flip(Effect.scoped(startServer(dataDir, { host: "0.0.0.0" })))
      expect(error).toMatchObject({ _tag: "ListenRefused" })
      expect(error.message).toContain("set CELLO_SERVER_TOKEN")
      expect(fs.readdirSync(dataDir)).toEqual([])
    }))
})

describe("a board without a token", () => {
  it.live("works as before: no /login, no /auth/check, and a socket needs nothing", () =>
    Effect.gen(function* () {
      const dataDir = yield* tempDataDir
      const { port } = yield* startServer(dataDir, { web: withWeb(dataDir) })
      const get = (pathname: string, accept = "text/html") =>
        Effect.promise(async () => {
          const response = await fetch(`http://127.0.0.1:${port}${pathname}`, { redirect: "manual", headers: { accept } })
          return { status: response.status, body: await response.text() }
        })
      expect(yield* get("/")).toEqual({ status: 200, body: INDEX })
      // Client routes, as before: the app, not a login form.
      expect(yield* get("/login")).toEqual({ status: 200, body: INDEX })
      expect(yield* get("/auth/check")).toEqual({ status: 200, body: INDEX })
      expect((yield* get("/attachments/abc", "*/*")).status).toBe(404)
      expect(yield* handshake(port, {})).toBe("open")
      expect((yield* (yield* connect(port))["snapshot.get"]({})).workspaces).toHaveLength(1)
    }).pipe(Effect.scoped))
})

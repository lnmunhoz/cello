// CEL-239: the board's /mcp over real HTTP, as mcpproxy reaches it: behind the board's token and allowed hosts like
// every route, the same 28 tools as `cello mcp`, and each session's writes credited to the client that made them.
// What each tool answers is in apps/cli/test/integration/mcp.test.ts; this file is about the door.
import * as net from "node:net"
import * as BunSocket from "@effect/platform-bun/BunSocket"
import { CelloClient, makeClientLayer, newCommandId } from "@cello/client/client"
import { isReadable } from "@cello/contract/events"
import { describe, expect, it } from "@effect/vitest"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { MAX_MCP_BODY } from "../../src/web/Mcp.ts"
import { startServer, tempDataDir } from "./harness.ts"

const TOKEN = "0123456789abcdef".repeat(4)
const BEARER = { authorization: `Bearer ${TOKEN}` }

/** A 1×1 PNG. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

interface Message {
  readonly result?: { readonly tools?: ReadonlyArray<{ readonly name: string }>; readonly content?: ReadonlyArray<{ readonly text?: string }>; readonly isError?: boolean }
  readonly error?: { readonly message: string }
}

/** One POST to /mcp: its status, session id and JSON-RPC messages (a JSON body, or an event stream's data lines; none for plain text). */
const post = (port: number, body: unknown, headers: Record<string, string> = {}) =>
  Effect.promise(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    const type = response.headers.get("content-type") ?? ""
    const lines = text.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5))
    const messages = (type.includes("event-stream") ? lines : type.includes("json") ? [text] : []).map((json) => JSON.parse(json) as Message)
    return { status: response.status, session: response.headers.get("mcp-session-id"), messages }
  })

/** An MCP session as `clientName`, initialized; `call` runs a tool and answers its text and whether it failed. */
const session = (port: number, clientName: string, auth: Record<string, string> = BEARER) =>
  Effect.gen(function* () {
    const protocolVersion = "2025-11-25"
    const started = yield* post(port, {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion, capabilities: {}, clientInfo: { name: clientName, version: "1.0.0" } },
    }, auth)
    expect(started.status).toBe(200)
    const headers = { ...auth, "mcp-session-id": started.session ?? "", "mcp-protocol-version": protocolVersion }
    expect((yield* post(port, { jsonrpc: "2.0", method: "notifications/initialized" }, headers)).status).toBe(202)
    let id = 0
    const request = (method: string, params: unknown) =>
      Effect.map(post(port, { jsonrpc: "2.0", id: ++id, method, params }, headers), ({ messages }) => messages.at(-1)!)
    const call = (name: string, args: Record<string, unknown>) =>
      Effect.map(request("tools/call", { name, arguments: args }), ({ result }) => ({
        text: result?.content?.map((c) => c.text ?? "").join("\n") ?? "",
        isError: result?.isError === true,
      }))
    /** Ends the session (DELETE /mcp with its id), answering the status; `as` replaces its auth header. */
    const end = (as: Record<string, string> = auth) =>
      Effect.promise(async () => (await fetch(`http://127.0.0.1:${port}/mcp`, { method: "DELETE", headers: { ...headers, ...as } })).status)
    const status = (method: string, params: unknown) => Effect.map(post(port, { jsonrpc: "2.0", id: ++id, method, params }, headers), (r) => r.status)
    return { request, call, end, status }
  })

/** A board on an ephemeral port (with the token unless `token: false`), holding project CEL with CEL-1 "Sidebar". */
const board = (options: { readonly token?: boolean } = {}) =>
  Effect.gen(function* () {
    const token = options.token === false ? undefined : TOKEN
    const { port } = yield* startServer(yield* tempDataDir, { token })
    const socket = BunSocket.layerWebSocket(`ws://127.0.0.1:${port}/rpc`, { headers: token === undefined ? {} : BEARER })
    const human = yield* Effect.map(Layer.build(makeClientLayer(socket)), (context) => Context.get(context, CelloClient))
    const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
    const { result: project } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL" })
    yield* human["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "Sidebar" })
    const sources = Effect.map(human["activity.list"]({ project: { key: "CEL" } }), (page) =>
      page.events.filter(isReadable).map((e) => [e.type, e.source]).reverse())
    return { port, human, sources }
  })

/**
 * Sends a request's head exactly as written, then `body` if given (written as is), and reads the status the server
 * answers, whether or not it read the body.
 */
const headStatus = (port: number, lines: ReadonlyArray<string>, body?: Buffer) =>
  Effect.promise(() =>
    new Promise<number>((resolve, reject) => {
      let text = ""
      const socket = net.connect(port, "127.0.0.1", () => {
        socket.write([...lines, `Host: 127.0.0.1:${port}`, "", ""].join("\r\n"))
        if (body) socket.write(body)
      })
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

describe("the board's /mcp", () => {
  it.live("answers 401 without the board's token, before any MCP handling", () =>
    Effect.gen(function* () {
      const { port } = yield* board()
      const initialize = { jsonrpc: "2.0", id: 0, method: "initialize", params: {} }
      expect((yield* post(port, initialize)).status).toBe(401)
      expect((yield* post(port, initialize, { authorization: "Bearer wrong" })).status).toBe(401)
    }).pipe(Effect.scoped))

  it.live("lists the 28 tools once initialized", () =>
    Effect.gen(function* () {
      const { port } = yield* board()
      const { request } = yield* session(port, "agent-a")
      const { result } = yield* request("tools/list", {})
      expect(result?.tools).toHaveLength(28)
    }).pipe(Effect.scoped))

  it.live("reads the board, and credits a write and its upload to the client's name", () =>
    Effect.gen(function* () {
      const { port, human, sources } = yield* board()
      const { call } = yield* session(port, "agent-a")
      const read = yield* call("task_get", { key: "CEL-1" })
      expect(read).toMatchObject({ isError: false, text: expect.stringContaining("Sidebar") })
      const wrote = yield* call("task_comment", { key: "CEL-1", body: "Done: ![a](shot.png)", files: [{ name: "shot.png", data: PNG }] })
      expect(wrote.isError, wrote.text).toBe(false)
      expect((yield* human["task.get"]({ key: "CEL-1" })).comments[0]!.attachments).toHaveLength(1)
      expect(yield* sources).toEqual([["task.created", null], ["comment.added", "via agent-a"]])
    }).pipe(Effect.scoped))

  it.live("credits two sessions open at once each to its own client", () =>
    Effect.gen(function* () {
      const { port, sources } = yield* board()
      const a = yield* session(port, "agent-a")
      const proxy = yield* session(port, "mcpproxy-go")
      for (const [s, body] of [[a, "one"], [proxy, "two"], [a, "three"]] as const) {
        expect((yield* s.call("task_comment", { key: "CEL-1", body })).isError).toBe(false)
      }
      expect(yield* sources).toEqual([
        ["task.created", null],
        ["comment.added", "via agent-a"],
        ["comment.added", "via mcpproxy"],
        ["comment.added", "via agent-a"],
      ])
    }).pipe(Effect.scoped))

  it.live("refuses a foreign Origin, and with no token works like the board's other routes", () =>
    Effect.gen(function* () {
      const { port } = yield* board({ token: false })
      const initialize = { jsonrpc: "2.0", id: 0, method: "initialize", params: {} }
      expect((yield* post(port, initialize, { origin: "https://evil.example" })).status).toBe(403)
      const { request } = yield* session(port, "agent-a", {})
      expect((yield* request("tools/list", {})).result?.tools).toHaveLength(28)
    }).pipe(Effect.scoped))

  it.live("refuses a file by path: there are no local files on the board's side", () =>
    Effect.gen(function* () {
      const { port } = yield* board()
      const { call } = yield* session(port, "agent-a")
      expect(yield* call("task_comment", { key: "CEL-1", body: "x", files: [{ path: "shot.png" }] })).toEqual({
        isError: true,
        text: "A file by path works only with `cello mcp` on your machine; send it as data (base64) with its name.",
      })
    }).pipe(Effect.scoped))

  // Sessions have no expiry in Effect's HTTP layer: a client that ends one frees it.
  it.live("ends a session on DELETE with the token, and refuses that session's calls after", () =>
    Effect.gen(function* () {
      const { port } = yield* board()
      const a = yield* session(port, "agent-a")
      expect(yield* a.end({ authorization: "Bearer wrong" })).toBe(401)
      expect(yield* a.status("tools/list", {})).toBe(200)
      expect(yield* a.end()).toBe(204)
      expect(yield* a.status("tools/list", {})).toBe(404)
    }).pipe(Effect.scoped))

  it.live("answers 413 to a body over the cap, before reading it", () =>
    Effect.gen(function* () {
      const { port } = yield* board()
      const status = yield* headStatus(port, [
        "POST /mcp HTTP/1.1",
        `Authorization: Bearer ${TOKEN}`,
        "Content-Type: application/json",
        "Accept: application/json, text/event-stream",
        `Content-Length: ${MAX_MCP_BODY + 1}`,
      ])
      expect(status).toBe(413)
    }).pipe(Effect.scoped))

  it.live("answers 413 to a chunked body over the cap too, once its reading reaches the cap", () =>
    Effect.gen(function* () {
      const { port } = yield* board()
      const size = MAX_MCP_BODY + 1
      const status = yield* headStatus(port, [
        "POST /mcp HTTP/1.1",
        `Authorization: Bearer ${TOKEN}`,
        "Content-Type: application/json",
        "Accept: application/json, text/event-stream",
        "Transfer-Encoding: chunked",
      ], Buffer.concat([Buffer.from(`${size.toString(16)}\r\n`), Buffer.alloc(size, " "), Buffer.from("\r\n0\r\n\r\n")]))
      expect(status).toBe(413)
    }).pipe(Effect.scoped))
})

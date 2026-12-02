// The board's MCP endpoint (CEL-239): the same 20 tools as `cello mcp`, over Streamable HTTP at /mcp, for a client
// that can't start `cello` itself (mcpproxy on the box). The board's global middleware guards it like every route
// (AllowedOrigins, then the token: server.ts' access). Each call runs as the MCP client that made it, by the name
// it gave at initialize, over an in-process RPC client: the same handlers and caller middleware as the CLI's calls.
import { CelloClient, type BoardHandlers, makeInProcessClient } from "@cello/client/client"
import { boardErrorText, type BoardPlace, CliFailure } from "@cello/client/output/errors"
import { TaskActions } from "@cello/client/TaskActions"
import { SOURCE_HEADER } from "@cello/contract/rpcs"
import { mcpSourceOf } from "@cello/domain/origin"
import { McpBoard } from "@cello/mcp/McpBoard"
import { INSTRUCTIONS, McpCallers, PROTOCOLS, registrations, SERVER_NAME } from "@cello/mcp/server"
import { APP_VERSION } from "@cello/release/version"
import { MAX_ATTACHMENT_BYTES } from "@cello/text/attachment"
import * as ByteSize from "effect/ByteSize"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import * as McpServer from "effect/ai/McpServer"
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServer from "effect/http/HttpServer"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Uploads from "../upload/Uploads.ts"

export const MCP_PATH = "/mcp"

/** The largest request /mcp reads: a file at the upload cap as base64 (4/3 of it), plus room for the rest of the call. */
export const MAX_MCP_BODY = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 64 * 1024

const tooLarge = HttpServerResponse.text(`Too large: /mcp takes up to ${MAX_MCP_BODY} bytes.`, { status: 413 })

/**
 * 413 for a body its Content-Length says is over the cap, before it's read. A chunked one is read here up to the cap,
 * and 413 too when it goes over; the request keeps the bytes read, so MCP's handler reads them, not the socket, again.
 */
const bodyCap = HttpRouter.middleware((httpEffect) =>
  Effect.flatMap(Effect.service(HttpServerRequest.HttpServerRequest), (request) =>
    Number(request.headers["content-length"] ?? 0) > MAX_MCP_BODY
      ? Effect.succeed(tooLarge)
      : request.arrayBuffer.pipe(
        Effect.matchEffect({
          onFailure: (e) => e.reason._tag === "RequestParseError" && e.reason.reason === "BodyTooLarge" ? Effect.succeed(tooLarge) : httpEffect,
          onSuccess: () => httpEffect,
        }),
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_MCP_BODY)),
      ))
).layer

/** Each MCP client's board: an in-process client sending its source, no project and no local files. */
const callers = (allowedHosts: ReadonlyArray<string>) =>
  Layer.effect(McpCallers, Effect.gen(function* () {
    const handlers = yield* Effect.context<BoardHandlers>()
    const uploads = yield* Uploads.Uploads
    const server = yield* HttpServer.HttpServer
    const port = "port" in server.address ? server.address.port : 0
    // shortcut: links name the first allowed host (the proxy's https address), else loopback; a board served under
    // several names links to the first, upgrade to the request's Host if that matters.
    const place: BoardPlace = allowedHosts[0] === undefined
      ? { kind: "local", port, httpUrl: `http://127.0.0.1:${port}` }
      : { kind: "remote", httpUrl: `https://${allowedHosts[0]}` }
    return McpCallers.of({
      servicesFor: Effect.fn("McpCallers.servicesFor")(function* (clientName: string | undefined) {
        const source = mcpSourceOf(clientName)
        const client = yield* makeInProcessClient({ [SOURCE_HEADER]: source }).pipe(Effect.provide(handlers))
        const board = McpBoard.of({
          httpUrl: place.httpUrl,
          // shortcut: the board doesn't know its build's flavor; served boards are release builds, upgrade if a dev one serves /mcp.
          flavor: "release",
          project: null,
          version: APP_VERSION,
          source,
          explain: (error) => boardErrorText(error, place),
          upload: (name, bytes) =>
            uploads.stage(name, Stream.make(bytes)).pipe(
              Effect.map(({ id }) => id),
              Effect.mapError((e) =>
                new CliFailure({ message: e._tag === "TooLarge" ? `The board refused ${name}: ${e.reason}.` : boardErrorText(e, place) })
              ),
            ),
        })
        return yield* Layer.build(TaskActions.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(Layer.succeed(CelloClient, client), Layer.succeed(McpBoard, board))),
        ))
      }),
    })
  }))

/** /mcp on the board's router; needs the RPC handlers and caller middleware the socket uses. */
export const layer = (allowedHosts: ReadonlyArray<string>) =>
  McpServer.layerHttp({
    name: SERVER_NAME,
    version: APP_VERSION,
    instructions: INSTRUCTIONS,
    path: MCP_PATH,
    protocols: PROTOCOLS,
    registrations,
    // Effect keeps sessions with no expiry, idle timeout or cap: a client's DELETE is what frees one. The board's
    // token guards DELETE as it does POST.
    // shortcut: a client that never sends DELETE leaves its session until the server restarts; upgrade if the
    // library gains session expiry or memory grows.
    allowSessionTermination: true,
  }).pipe(Layer.provide(callers(allowedHosts)), Layer.provide(bodyCap))

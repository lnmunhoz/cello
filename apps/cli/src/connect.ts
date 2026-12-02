// Connecting to a board: the token, the WebSocket (with the pinned CA for an https board) and a client
// that speaks as the caller it's given. The CLI passes its own identity (identityHeaders); chat passes its own.
import { messageOf } from "@cello/domain/error"
import * as BunSocket from "@effect/platform-bun/BunSocket"
import { CelloClient, makeClientLayer } from "@cello/client/client"
import { type Endpoint, readConfigFile, resolveEndpoint } from "@cello/host/endpoint"
import { APP_VERSION } from "@cello/release/version"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as Socket from "effect/socket/Socket"
import { CliEnv } from "./env.ts"
import { CliFailure, explain, isCliFailure, uploadRefused } from "./errors.ts"
import { boxVersionVerdict, tlsFor, webSocketWithTls } from "./remote.ts"

/** The `Authorization` header a remote board needs; none for the local server. */
export const authHeaders = (endpoint: Endpoint): Record<string, string> => endpoint.kind === "remote" ? { authorization: `Bearer ${endpoint.token}` } : {}

/** The WebSocket to a board, with the token and, for an https board, the CA it must chain to (tlsFor). */
export const boardSocket = (endpoint: Endpoint) => {
  const options = { headers: authHeaders(endpoint) }
  const boardTls = tlsFor(endpoint)
  return boardTls === undefined
    ? BunSocket.layerWebSocket(endpoint.wsUrl, options)
    : Socket.layerWebSocket(endpoint.wsUrl, options).pipe(Layer.provide(Layer.succeed(Socket.WebSocketConstructor)(webSocketWithTls(boardTls))))
}

/** `fetch` for a path on the board (`/uploads`), with the token and, for an https board, the CA the WebSocket uses. */
export const boardFetch = (endpoint: Endpoint) => {
  const boardTls = tlsFor(endpoint)
  const tls = boardTls === undefined ? undefined : { ca: [...boardTls.ca] }
  return (route: string, init: RequestInit = {}) => fetch(`${endpoint.httpUrl}${route}`, { ...init, headers: authHeaders(endpoint), tls })
}

/** What POST /uploads answers that the CLI reads: the upload's id (201), or why it was refused. */
const UploadAnswer = Schema.Struct({ id: Schema.optional(Schema.String), reason: Schema.optional(Schema.String) })
const decodeUploadAnswer = Schema.decodeUnknownOption(UploadAnswer)
const NO_ANSWER: typeof UploadAnswer.Type = {}

/**
 * Sends a file's bytes to the board (POST /uploads, CEL-237), which may run on another machine, and answers the
 * upload's id: a page or comment then names the file by its path and that upload. Same address, token and
 * certificate as the WebSocket. A refusal or a board that can't be reached fails with its sentence.
 */
export const postUpload = (endpoint: Endpoint, now: () => number) => {
  const post = boardFetch(endpoint)
  return (name: string, body: BodyInit) =>
    Effect.tryPromise({
      try: async () => {
        const response = await post(`/uploads?name=${encodeURIComponent(name)}`, { method: "POST", body })
        const answer = Option.getOrElse(decodeUploadAnswer(await response.json().catch(() => null)), () => NO_ANSWER)
        if (response.status === 201 && answer.id !== undefined) return answer.id
        throw new CliFailure({ message: uploadRefused(endpoint, name, response.status, answer.reason) })
      },
      catch: (error) =>
        isCliFailure(error)
          ? error
          : new CliFailure({ message: explain({ _tag: "RpcClientError", reason: { cause: error } }, { endpoint, now: now() }) }),
    })
}

/**
 * The board this run talks to (@cello/host/endpoint's rules); a setting it can't use fails with its reason, as
 * does an https board nothing on this Mac can vouch for (tlsFor).
 */
export const endpointOf = Effect.gen(function* () {
  const { env } = yield* CliEnv
  return yield* Effect.try({
    try: () => {
      const endpoint = resolveEndpoint(env, readConfigFile)
      tlsFor(endpoint)
      return endpoint
    },
    catch: (error) => new CliFailure({ message: messageOf(error) }),
  })
})

/** Refuses a box an older minor than this CLI, and warns about an older patch (boxVersionVerdict). */
export const boxVersionCheck = (client: CelloClient["Service"]) =>
  Effect.gen(function* () {
    const mine = (yield* CliEnv).build?.version ?? APP_VERSION
    const { version } = yield* client["server.build"]({})
    const verdict = boxVersionVerdict(version, mine)
    if (verdict === null) return
    if ("warn" in verdict) return yield* Console.error(verdict.warn)
    return yield* new CliFailure({ message: verdict.refuse })
  })

/**
 * Runs `use` with a client connected to `endpoint` as `identity` (the caller headers); any failure becomes a
 * CliFailure. `whenDown` runs instead when no local server answers; a remote board never falls back to this
 * Mac's disk. A remote board older than this CLI is refused first (unless `checkVersion` is false), since it
 * would drop fields it doesn't know without a word.
 */
export const connectTo = <A, E, B = never>(
  endpoint: Endpoint,
  identity: Readonly<Record<string, string>>,
  use: (client: CelloClient["Service"]) => Effect.Effect<A, E | CliFailure, CelloClient>,
  options: { readonly whenDown?: Effect.Effect<B, unknown, CliEnv>; readonly checkVersion?: boolean } = {},
) =>
  Effect.gen(function* () {
    const { now } = yield* CliEnv
    const checked = endpoint.kind === "remote" && options.checkVersion !== false
      ? (client: CelloClient["Service"]) => Effect.andThen(boxVersionCheck(client), use(client))
      : use
    return yield* Effect.flatMap(Effect.service(CelloClient), checked).pipe(
      Effect.provide(makeClientLayer(boardSocket(endpoint), identity)),
      Effect.catch((error): Effect.Effect<A | B, unknown, CliEnv> =>
        options.whenDown !== undefined && endpoint.kind === "local" && Predicate.isTagged(error, "RpcClientError")
          ? options.whenDown
          : Effect.fail(error)),
      Effect.mapError((error) => isCliFailure(error) ? error : new CliFailure({ message: explain(error, { endpoint, now: now() }) })),
    )
  })

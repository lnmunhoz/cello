// Only local pages may talk to the server: the Host (and Origin, when a browser sends one) must be
// 127.0.0.1 or localhost on the server's own port or the Vite dev port. Blocks DNS rebinding and
// other websites opening a socket to the board. A board behind a proxy (cello.box behind Caddy, CEL-237)
// also accepts each allowed host as `Host: cello.box` or `cello.box:443`, with an origin of exactly
// `https://cello.box` when there is one.
import { LOOPBACK_NAMES } from "@cello/host/serverLock"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServer from "effect/http/HttpServer"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"

/** The Vite dev/preview port; worktrees and parallel e2e runs set CELLO_WEB_PORT to avoid clashes. */
export const DEV_WEB_PORT = Number(process.env.CELLO_WEB_PORT ?? 5199)

/**
 * Every Host the server answers to, with the origins a page may send it from. Loopback names on the server's port
 * and the Vite port take any local page's http origin; each allowed host, bare or on :443, takes only
 * https://<host>.
 */
const allowedOrigins = (serverPort: number, allowedHosts: ReadonlyArray<string>): ReadonlyMap<string, ReadonlySet<string>> => {
  const loopback = LOOPBACK_NAMES.flatMap((name) => [serverPort, DEV_WEB_PORT].map((port) => `${name}:${port}`))
  const localPages = new Set(loopback.map((host) => `http://${host}`))
  return new Map([
    ...loopback.map((host) => [host, localPages] as const),
    ...allowedHosts.flatMap((name) => {
      const origin = new Set([`https://${name}`])
      return [[name, origin], [`${name}:443`, origin]] as const
    }),
  ])
}

export const isAllowedRequest = (
  headers: { readonly host?: string | undefined; readonly origin?: string | undefined },
  serverPort: number,
  allowedHosts: ReadonlyArray<string> = [],
): boolean => {
  const origins = headers.host === undefined ? undefined : allowedOrigins(serverPort, allowedHosts).get(headers.host.toLowerCase())
  return origins !== undefined && (headers.origin === undefined || origins.has(headers.origin.toLowerCase()))
}

/** Global HTTP middleware: refuses (403) any request that fails `isAllowedRequest`. */
export const layer = (allowedHosts: ReadonlyArray<string> = []) => HttpRouter.middleware(
  Effect.gen(function* () {
    const server = yield* HttpServer.HttpServer
    const port = "port" in server.address ? server.address.port : 0
    return (httpEffect) =>
      Effect.flatMap(Effect.service(HttpServerRequest.HttpServerRequest), (request) =>
        isAllowedRequest({ host: request.headers["host"], origin: request.headers["origin"] }, port, allowedHosts)
          ? httpEffect
          : Effect.succeed(HttpServerResponse.text("Forbidden: Cello only accepts local pages.", { status: 403 })))
  }),
  { global: true },
)

// The shared token (CEL-237), on only when the server has one (CELLO_SERVER_TOKEN): a board other machines reach,
// such as the box behind Caddy. Every request needs it, /rpc, /attachments, uploads and the web app alike,
// as `Authorization: Bearer <token>` (the CLI) or the `cello_token` cookie (browsers, set by /login). Only
// /login is open. A page load without it goes to /login; anything else gets 401. AllowedOrigins runs first,
// so a foreign page gets 403 before the token is looked at. Without a token none of this is wired in.
import * as crypto from "node:crypto"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { AUTH_COOKIE } from "@cello/host/token"

export { AUTH_COOKIE }
export const LOGIN_PATH = "/login"
/** 400 days, the longest browsers keep a cookie. */
const COOKIE_MAX_AGE = 34_560_000

type Headers = Readonly<Record<string, string | undefined>>

const digest = (text: string) => crypto.createHash("sha256").update(text).digest()

/** Constant time: both sides are hashed to the same length first, so neither the length nor a prefix leaks. */
export const sameToken = (given: string | undefined, token: string): boolean =>
  given !== undefined && crypto.timingSafeEqual(digest(given), digest(token))

/** Does the request carry the token, as a Bearer header or the cookie? */
export const isAuthorized = (headers: Headers, cookies: Headers, token: string): boolean => {
  // Effect 4.1.4 parses Bearer only inside HttpApi security, not for a router middleware.
  const bearer = /^Bearer (.+)$/i.exec(headers["authorization"] ?? "")?.[1]
  return sameToken(bearer, token) || sameToken(cookies[AUTH_COOKIE], token)
}

/** A browser loading a page, which should land on /login rather than a bare 401. */
export const isPageRequest = (method: string, headers: Headers): boolean =>
  method === "GET" && (headers["accept"] ?? "").includes("text/html")

/** The cookie /login sets: the raw token, never readable by scripts or sent from other sites. */
export const sessionCookie = (token: string): string =>
  `${AUTH_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${COOKIE_MAX_AGE}`

/**
 * GET or POST on exactly /login, the only requests open without the token. The path is the request line's up to
 * the query, as the router matches it: URL parsing would read `//x/login` as host x, path /login, while the
 * router serves the web app for it.
 */
export const isLoginRequest = (method: string, url: string): boolean =>
  (method === "GET" || method === "POST") && url.split("?")[0] === LOGIN_PATH

/** Global HTTP middleware: lets through /login and requests with the token; the rest get 302 /login or 401. */
export const layer = (token: string) => HttpRouter.middleware(
  (httpEffect) =>
    Effect.flatMap(Effect.service(HttpServerRequest.HttpServerRequest), (request) =>
      isLoginRequest(request.method, request.url) || isAuthorized(request.headers, request.cookies, token)
        ? httpEffect
        : Effect.succeed(isPageRequest(request.method, request.headers)
          ? HttpServerResponse.redirect(LOGIN_PATH, { status: 302 })
          : HttpServerResponse.text("Unauthorized: this board needs its token.", { status: 401 }))),
  { global: true },
)

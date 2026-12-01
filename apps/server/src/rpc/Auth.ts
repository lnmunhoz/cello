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

export const AUTH_COOKIE = "cello_token"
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
  const bearer = /^Bearer (.+)$/i.exec(headers["authorization"] ?? "")?.[1]
  return sameToken(bearer, token) || sameToken(cookies[AUTH_COOKIE], token)
}

/** A browser loading a page, which should land on /login rather than a bare 401. */
export const isPageRequest = (method: string, headers: Headers): boolean =>
  method === "GET" && (headers["accept"] ?? "").includes("text/html")

/** The cookie /login sets: the raw token, never readable by scripts or sent from other sites. */
export const sessionCookie = (token: string): string =>
  `${AUTH_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${COOKIE_MAX_AGE}`

export const LOGIN_LIMIT = { tries: 10, perMillis: 60_000 } as const

/** A sliding-window limiter: `allow(now)` is true and counts the try while fewer than `tries` fell in the last `perMillis`. */
export const rateLimit = (limit: { readonly tries: number; readonly perMillis: number }) => {
  const tries: number[] = []
  return (now: number): boolean => {
    while (tries.length > 0 && tries[0]! <= now - limit.perMillis) tries.shift()
    if (tries.length >= limit.tries) return false
    tries.push(now)
    return true
  }
}

const pathnameOf = (url: string): string | null => URL.parse(url, "http://cello.local")?.pathname ?? null

/** Global HTTP middleware: lets through /login and requests with the token; the rest get 302 /login or 401. */
export const layer = (token: string) => HttpRouter.middleware(
  (httpEffect) =>
    Effect.flatMap(Effect.service(HttpServerRequest.HttpServerRequest), (request) =>
      pathnameOf(request.url) === LOGIN_PATH || isAuthorized(request.headers, request.cookies, token)
        ? httpEffect
        : Effect.succeed(isPageRequest(request.method, request.headers)
          ? HttpServerResponse.redirect(LOGIN_PATH, { status: 302 })
          : HttpServerResponse.text("Unauthorized: this board needs its token.", { status: 401 }))),
  { global: true },
)

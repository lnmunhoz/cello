// Signing a browser in to a board that has a token (CEL-237): GET /login is a form with one password field;
// POST /login with the right token sets the `cello_token` cookie and goes to the board (303 /). A wrong one
// gets the form again with 401. There is no rate limit, since a shared one would let anyone lock the human
// out; the token is 64 characters or more instead. GET /auth/check sits behind the token like everything
// else: 204 means the cookie still works, and the web app goes to /login on its 401. The form refuses to be framed by
// another site, and a body over 4 KB gets 413 unread.
import * as ByteSize from "effect/ByteSize"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as UrlParams from "effect/http/UrlParams"
import * as Option from "effect/Option"
import { LOGIN_PATH, sameToken, sessionCookie } from "../rpc/Auth.ts"
import { FRAME_ANCESTORS } from "./WebFiles.ts"

export const loginPage = (message?: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cello: sign in</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: Canvas; color: CanvasText; }
  form { display: grid; gap: 12px; width: min(320px, calc(100vw - 32px)); }
  input, button { font: inherit; padding: 10px 12px; border-radius: 8px; border: 1px solid GrayText; }
  button { cursor: pointer; }
  p { margin: 0; }
</style></head>
<body><form method="post" action="${LOGIN_PATH}">
  <h1>Cello</h1>
  <label for="token">This board's token</label>
  <input id="token" name="token" type="password" autocomplete="current-password" required autofocus>
  ${message === undefined ? "" : `<p role="alert">${message}</p>`}
  <button type="submit">Sign in</button>
</form></body></html>
`

const page = (status: number, message?: string) =>
  HttpServerResponse.html(loginPage(message)).pipe(HttpServerResponse.setStatus(status), HttpServerResponse.setHeaders(FRAME_ANCESTORS))

/** A token is 64 characters or so: anything near this is no sign-in. */
const MAX_FORM_BYTES = ByteSize.bytes(4096)

/** The /login and /auth/check routes, for a server with `token`. */
export const layer = (token: string) =>
  Layer.mergeAll(
    HttpRouter.add("GET", LOGIN_PATH, Effect.succeed(page(200))),
    HttpRouter.add("POST", LOGIN_PATH, Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      // Over the limit the read fails as BodyTooLarge, which the server answers with 413; a form it can't parse is none.
      const form = yield* request.urlParamsBody.pipe(
        Effect.catchIf((error) => error.reason._tag !== "RequestParseError" || error.reason.reason !== "BodyTooLarge", () => Effect.succeed(UrlParams.empty)),
        Effect.provideService(HttpServerRequest.MaxBodySize, MAX_FORM_BYTES),
      )
      const submitted = Option.getOrUndefined(UrlParams.getFirst(form, "token"))
      return sameToken(submitted, token)
        ? HttpServerResponse.redirect("/", { status: 303, headers: { "set-cookie": sessionCookie(token) } })
        : page(401, "Wrong token.")
    })),
    HttpRouter.add("GET", "/auth/check", Effect.succeed(HttpServerResponse.empty({ status: 204 }))),
  )

// Signing a browser in to a board that has a token (CEL-237): GET /login is a form with one password field;
// POST /login with the right token sets the `cello_token` cookie and goes to the board (303 /). A wrong one
// gets the form again with 401, and over 10 tries a minute get 429. GET /auth/check sits behind the token
// like everything else: 204 means the cookie still works, and the web app goes to /login on its 401.
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as UrlParams from "effect/http/UrlParams"
import * as Option from "effect/Option"
import { LOGIN_LIMIT, LOGIN_PATH, rateLimit, sameToken, sessionCookie } from "../rpc/Auth.ts"

export type LoginResult = "ok" | "wrong" | "limited"

/** Checks a submitted token, counting it against the limit first. */
export const makeLogin = (token: string, allow: (now: number) => boolean = rateLimit(LOGIN_LIMIT)) =>
  (submitted: string | undefined, now: number): LoginResult =>
    !allow(now) ? "limited" : sameToken(submitted, token) ? "ok" : "wrong"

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

const page = (status: number, message?: string) => HttpServerResponse.html(loginPage(message)).pipe(HttpServerResponse.setStatus(status))

/** The /login and /auth/check routes, for a server with `token`. */
export const layer = (token: string) => {
  const login = makeLogin(token)
  return Layer.mergeAll(
    HttpRouter.add("GET", LOGIN_PATH, Effect.succeed(page(200))),
    HttpRouter.add("POST", LOGIN_PATH, Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const form = yield* Effect.orElseSucceed(request.urlParamsBody, () => UrlParams.empty)
      const submitted = Option.getOrUndefined(UrlParams.getFirst(form, "token"))
      switch (login(submitted, yield* Clock.currentTimeMillis)) {
        case "ok":
          return HttpServerResponse.redirect("/", { status: 303, headers: { "set-cookie": sessionCookie(token) } })
        case "wrong":
          return page(401, "Wrong token.")
        case "limited":
          return page(429, "Too many tries. Wait a minute.")
      }
    })),
    HttpRouter.add("GET", "/auth/check", Effect.succeed(HttpServerResponse.empty({ status: 204 }))),
  )
}

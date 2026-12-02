// A board on another machine (CEL-237) in the app's sessions, the board's and the browser panel's. The token goes as
// an Authorization header on requests the board's page makes to its own origins (the page and its WebSocket), and on
// the app's own top-level loads of it, never as a cookie: a
// cookie isn't scoped by port, and on an http board it isn't Secure, so it would reach every port on that host. Only
// the root `cello remote set` pinned vouches for the board's host (boardCertificate.ts). A board that fails, or one
// given up, leaves neither behind, so Try Again after `cello remote clear` or a new address starts clean.
import { messageOf } from "@cello/domain/error"
import { AUTH_COOKIE } from "@cello/host/token"
import { boardCertificateCheck } from "./boardCertificate.ts"
import type { RemoteBoard } from "./plan.ts"

type BoardSession = Pick<Electron.Session, "setCertificateVerifyProc" | "webRequest" | "cookies">
type Headers = Record<string, string>

/** What the header listener knows of a request (Electron's details). */
type Request = { readonly url: string; readonly resourceType: string; readonly initiatorOrigin?: string | undefined }

/**
 * The board's origins, http and WebSocket (`new URL(...).origin`), their URL patterns, and the headers for a request:
 * the token goes to those origins only, and only when the board's own page asked (its WebSocket's initiator is the
 * page too) or the app loaded the board top-level itself (no initiator). A page on another site in the panel that
 * frames the board, or posts to it, gets nothing.
 */
export const withToken = (board: Pick<RemoteBoard, "httpUrl" | "wsUrl" | "token">) => {
  const origins = [new URL(board.httpUrl).origin, new URL(board.wsUrl).origin]
  const page = new URL(board.httpUrl).origin
  return {
    urls: origins.map((origin) => `${origin}/*`),
    // The patterns filter already; the exact origin is checked again here, so nothing else ever gets the token.
    headers: (request: Request, headers: Headers): Headers =>
      origins.includes(URL.parse(request.url)?.origin ?? "") &&
        (request.initiatorOrigin === page || (request.initiatorOrigin === undefined && request.resourceType === "mainFrame"))
        ? { ...headers, Authorization: `Bearer ${board.token}` }
        : headers,
  }
}

/** Takes back what openRemote gave the sessions, and removes the cookie earlier builds kept the token in. */
export const forgetRemote = async (sessions: ReadonlyArray<BoardSession>): Promise<void> => {
  for (const target of sessions) {
    target.setCertificateVerifyProc(null)
    target.webRequest.onBeforeSendHeaders(null)
    for (const cookie of await target.cookies.get({ name: AUTH_COOKIE })) {
      await target.cookies.remove(`${cookie.secure ? "https" : "http"}://${(cookie.domain ?? "").replace(/^\./, "")}${cookie.path ?? "/"}`, AUTH_COOKIE)
    }
  }
}

/**
 * Opens `board` in `sessions`, then asks it, as the board's page will, whether it answers and takes the token
 * (`fetch` is the board session's). Null when it does; else why not, with the sessions as they were.
 */
export const openRemote = async (
  board: RemoteBoard,
  sessions: ReadonlyArray<BoardSession>,
  fetch: (url: string, init: RequestInit) => Promise<Response>,
): Promise<string | null> => {
  await forgetRemote(sessions)
  const check = boardCertificateCheck(board)
  const token = withToken(board)
  for (const target of sessions) {
    target.setCertificateVerifyProc((request, callback) => callback(check(request)))
    target.webRequest.onBeforeSendHeaders({ urls: token.urls }, (details, callback) => callback({ requestHeaders: token.headers(details, details.requestHeaders) }))
  }
  const answer = await fetch(`${board.httpUrl}/auth/check`, {
    headers: { Authorization: `Bearer ${board.token}` },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  }).then((response) => response.status, (error: unknown) => messageOf(error))
  if (typeof answer === "number" && answer < 300) return null
  await forgetRemote(sessions)
  const clear = "or `cello remote clear` to use the board on this Mac"
  if (answer === 401) return `The board at ${board.httpUrl} refused this Mac's token. Run \`cello remote set ${board.httpUrl}\` again with its token, ${clear}.`
  return typeof answer === "number"
    ? `The board at ${board.httpUrl} answered HTTP ${answer}.`
    : `Can't reach the board at ${board.httpUrl} (${answer}). Check that it runs and this Mac is on its network; a certificate the root \`cello remote set\` pinned didn't sign is refused too. Or run \`cello remote clear\` to use the board on this Mac.`
}

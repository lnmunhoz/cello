// Where the server listens and who may reach it (CEL-237): the bind address, the extra host names a proxy
// serves it under (cello.box behind Caddy), and the shared token. Unset, it's 127.0.0.1 with no token: the
// board on this Mac, exactly as before. It fails closed: a board other machines can reach needs a token.
//   CELLO_HOST           the bind address; default 127.0.0.1
//   CELLO_ALLOWED_HOSTS  host names, comma-separated, accepted as Host on 443 with origin https://<host>
//   CELLO_SERVER_TOKEN   the token, or CELLO_SERVER_TOKEN_FILE: a file holding it (trimmed)
import { isLoopback, LOOPBACK_HOST } from "@cello/host/serverLock"
import { isServerToken, MIN_SERVER_TOKEN_LENGTH } from "@cello/host/token"
import * as Schema from "effect/Schema"

type Env = Readonly<Record<string, string | undefined>>

/** The settings above, which the desktop app keeps from its own server: that one stays on loopback, without a token. */
export const SERVER_NETWORK_ENV: ReadonlyArray<string> = ["CELLO_HOST", "CELLO_ALLOWED_HOSTS", "CELLO_SERVER_TOKEN", "CELLO_SERVER_TOKEN_FILE"]

export interface Listen {
  readonly host: string
  readonly allowedHosts: ReadonlyArray<string>
  /** Undefined: auth is off, as on the Mac. */
  readonly token: string | undefined
}

export const DEFAULT_HOST = LOOPBACK_HOST

const MAKE_ONE = "Make one with `openssl rand -hex 32`."

/** The settings in `env`; throws when CELLO_SERVER_TOKEN_FILE can't be read. The message names the file, never its text. */
export const listenFromEnv = (env: Env, readFile: (file: string) => string): Listen => {
  const fromFile = () => {
    const file = env.CELLO_SERVER_TOKEN_FILE
    if (!file) return undefined
    try {
      return readFile(file).trim()
    } catch {
      throw new Error(`Couldn't read CELLO_SERVER_TOKEN_FILE (${file}).`)
    }
  }
  return {
    host: env.CELLO_HOST || DEFAULT_HOST,
    allowedHosts: (env.CELLO_ALLOWED_HOSTS ?? "").split(",").map((host) => host.trim().toLowerCase()).filter((host) => host !== ""),
    token: env.CELLO_SERVER_TOKEN || fromFile(),
  }
}

const HOST_NAME = /^[a-z0-9.-]+$/

/** Why the server must not start with `listen`, or null. Never quotes the token. */
export const listenProblem = (listen: Listen): string | null => {
  const badHost = listen.allowedHosts.find((host) => !HOST_NAME.test(host))
  if (badHost !== undefined) return `CELLO_ALLOWED_HOSTS takes host names like cello.box, without a scheme, port or path: "${badHost}".`
  if (listen.token === undefined) {
    if (!isLoopback(listen.host)) return `CELLO_HOST=${listen.host} lets other machines reach the board: set CELLO_SERVER_TOKEN (or CELLO_SERVER_TOKEN_FILE) too. ${MAKE_ONE}`
    if (listen.allowedHosts.length > 0) return `CELLO_ALLOWED_HOSTS lets other machines reach the board: set CELLO_SERVER_TOKEN (or CELLO_SERVER_TOKEN_FILE) too. ${MAKE_ONE}`
    return null
  }
  // Cookie-safe too, since the board's cookie holds the raw token.
  return isServerToken(listen.token)
    ? null
    : `The token must be at least ${MIN_SERVER_TOKEN_LENGTH} characters, not one character repeated, with no spaces, quotes, commas, semicolons ` +
      `or backslashes. ${MAKE_ONE}`
}

/** The address the startup banner prints. For 127.0.0.1 it's serverUrl's, which the desktop app's parseBanner reads. */
export const listenUrl = (host: string, port: number): string => `http://${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}`

/** The server refuses to start with these settings (listenProblem's reason). */
export class ListenRefused extends Schema.TaggedError<ListenRefused>()("ListenRefused", { reason: Schema.String }) {
  override get message(): string {
    return this.reason
  }
}

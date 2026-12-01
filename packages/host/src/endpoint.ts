// Where the CLI finds the board (CEL-237): the local server on this Mac, or a board on another machine (the
// box, behind Caddy) named by CELLO_URL or ~/.config/cello/config.json. Pure apart from readConfigFile; the
// caller passes the reader, so tests never read the real config file.
import * as fs from "node:fs"
import * as path from "node:path"
import { homeOf, portOf, serverUrl } from "./serverLock.ts"
import { isTokenText, TOKEN_CHARACTERS } from "./token.ts"

export type Endpoint =
  | { readonly kind: "local"; readonly port: number; readonly httpUrl: string; readonly wsUrl: string }
  | { readonly kind: "remote"; readonly httpUrl: string; readonly wsUrl: string; readonly token: string }

/** A config file's text and its `stat` mode. */
export interface ConfigFile {
  readonly text: string
  readonly mode: number
}

/** A setting that can't be used; the message says what to fix. */
export class EndpointError extends Error {}

/** Where `cello remote set` saves the board's address and token. */
export const configPath = (home: string): string => path.join(home, ".config", "cello", "config.json")

/**
 * A board's web address, the bare origin (`https://host[:port]`); null unless it's http or https with no path
 * but `/`, query, fragment or user name. Page links already start with the project key, so a path prefix would
 * be doubled, and the token goes in a header, never in the address.
 */
export const parseBoardUrl = (raw: string): string | null => {
  const url = URL.parse(raw.trim())
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password || raw.includes("?") || raw.includes("#")) return null
  return url.origin
}

const withWs = (httpUrl: string) => `${httpUrl.replace(/^http/, "ws")}/rpc`

/** The server on this machine, on `port`. */
export const localEndpoint = (port: number): Endpoint => ({ kind: "local", port, httpUrl: serverUrl(port), wsUrl: withWs(serverUrl(port)) })

/** A board elsewhere, at `httpUrl` (as parseBoardUrl gives it), reached with `token`. */
export const remoteEndpoint = (httpUrl: string, token: string): Endpoint => ({ kind: "remote", httpUrl, wsUrl: withWs(httpUrl), token })

/**
 * The file's text and mode; undefined when it can't be read at all (missing, a file where its folder should be,
 * no permission), so local mode never breaks on it. A file that is there but wrong fails in resolveEndpoint.
 */
export const readConfigFile = (file: string): ConfigFile | undefined => {
  try {
    return { mode: fs.statSync(file).mode, text: fs.readFileSync(file, "utf8") }
  } catch {
    return undefined
  }
}

const savedConfig = (file: string, readFile: (path: string) => ConfigFile | undefined) => {
  const found = readFile(file)
  if (found === undefined) return undefined
  // The token is a password to the whole board.
  if ((found.mode & 0o077) !== 0) throw new EndpointError(`config.json must be mode 600: run \`chmod 600 ${file}\`.`)
  const invalid = (reason: string) => new EndpointError(`config.json is not valid: ${reason} (${file}). Run \`cello remote set\` again, or \`cello remote clear\`.`)
  let value: { url?: unknown; token?: unknown }
  try {
    value = JSON.parse(found.text) ?? {}
  } catch {
    // Not the parser's message: it can quote the file, token included.
    throw invalid("not valid JSON")
  }
  const url = typeof value.url === "string" ? parseBoardUrl(value.url) : null
  if (url === null) throw invalid("url must be an http or https address")
  const token = typeof value.token === "string" ? value.token.trim() : ""
  if (token === "") throw invalid("token is missing")
  if (!isTokenText(token)) throw invalid(`the token has a character a token can't have: ${TOKEN_CHARACTERS}`)
  return { url, token }
}

/**
 * The board this run talks to, by the first rule that applies: CELLO_URL (its token from CELLO_TOKEN, else the
 * file); else ~/.config/cello/config.json, unless CELLO_PORT or CELLO_DATA_DIR is set (dev servers and tests
 * stay local); else the local server on CELLO_PORT, 4747 by default. Throws an EndpointError for a setting
 * it can't use.
 */
export const resolveEndpoint = (env: Readonly<Record<string, string | undefined>>, readFile: (path: string) => ConfigFile | undefined): Endpoint => {
  const fileApplies = !env.CELLO_PORT && !env.CELLO_DATA_DIR
  const saved = () => fileApplies ? savedConfig(configPath(homeOf(env)), readFile) : undefined
  if (env.CELLO_URL) {
    const url = parseBoardUrl(env.CELLO_URL)
    if (url === null) throw new EndpointError(`CELLO_URL must be an http or https address, like https://cello.box; it is "${env.CELLO_URL}".`)
    // The file's token only goes to the host it was saved for.
    const sameOrigin = (config: { url: string } | undefined) => config !== undefined && new URL(config.url).origin === new URL(url).origin
    // Trimmed, so a blank CELLO_TOKEN counts as unset.
    const fromEnv = env.CELLO_TOKEN?.trim() || undefined
    if (fromEnv !== undefined && !isTokenText(fromEnv)) throw new EndpointError(`CELLO_TOKEN has a character a token can't have: ${TOKEN_CHARACTERS}.`)
    const config = fromEnv ? undefined : saved()
    const token = fromEnv ?? (sameOrigin(config) ? config!.token : undefined)
    if (!token) throw new EndpointError("CELLO_URL is set but no token: set CELLO_TOKEN too, or save one with `cello remote set`.")
    return remoteEndpoint(url, token)
  }
  const config = saved()
  return config ? remoteEndpoint(config.url, config.token) : localEndpoint(portOf(env))
}

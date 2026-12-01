// Where the CLI finds the board (CEL-237): the local server on this Mac, or a board on another machine (the
// box, behind Caddy) named by CELLO_URL or ~/.config/cello/config.json. Pure apart from readConfigFile; the
// caller passes the reader, so tests never read the real config file.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { DEFAULT_PORT, serverUrl } from "./serverLock.ts"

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

/** A board's web address without the trailing slash; null unless it's http or https. */
export const parseBoardUrl = (raw: string): string | null => {
  const url = URL.parse(raw.trim())
  return url && (url.protocol === "http:" || url.protocol === "https:") ? url.href.replace(/\/+$/, "") : null
}

const withWs = (httpUrl: string) => `${httpUrl.replace(/^http/, "ws")}/rpc`

/** The server on this machine, on `port`. */
export const localEndpoint = (port: number): Endpoint => ({ kind: "local", port, httpUrl: serverUrl(port), wsUrl: withWs(serverUrl(port)) })

/** A board elsewhere, at `httpUrl` (as parseBoardUrl gives it), reached with `token`. */
export const remoteEndpoint = (httpUrl: string, token: string): Endpoint => ({ kind: "remote", httpUrl, wsUrl: withWs(httpUrl), token })

/** The file's text and mode; undefined when there's no file. */
export const readConfigFile = (file: string): ConfigFile | undefined => {
  try {
    return { mode: fs.statSync(file).mode, text: fs.readFileSync(file, "utf8") }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw new EndpointError(`Can't read ${file}: ${(error as Error).message}`)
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
  } catch (error) {
    throw invalid((error as Error).message)
  }
  const url = typeof value.url === "string" ? parseBoardUrl(value.url) : null
  if (url === null) throw invalid("url must be an http or https address")
  if (typeof value.token !== "string" || value.token === "") throw invalid("token is missing")
  return { url, token: value.token }
}

/**
 * The board this run talks to, by the first rule that applies: CELLO_URL (its token from CELLO_TOKEN, else the
 * file); else ~/.config/cello/config.json, unless CELLO_PORT or CELLO_DATA_DIR is set (dev servers and tests
 * stay local); else the local server on CELLO_PORT, 4747 by default. Throws an EndpointError for a setting
 * it can't use.
 */
export const resolveEndpoint = (env: Readonly<Record<string, string | undefined>>, readFile: (path: string) => ConfigFile | undefined): Endpoint => {
  const fileApplies = !env.CELLO_PORT && !env.CELLO_DATA_DIR
  const saved = () => fileApplies ? savedConfig(configPath(env.HOME || os.homedir()), readFile) : undefined
  if (env.CELLO_URL) {
    const url = parseBoardUrl(env.CELLO_URL)
    if (url === null) throw new EndpointError(`CELLO_URL must be an http or https address, like https://cello.box; it is "${env.CELLO_URL}".`)
    const token = env.CELLO_TOKEN || saved()?.token
    if (!token) throw new EndpointError("CELLO_URL is set but no token: set CELLO_TOKEN too, or save one with `cello remote set`.")
    return remoteEndpoint(url, token)
  }
  const config = saved()
  return config ? remoteEndpoint(config.url, config.token) : localEndpoint(Number(env.CELLO_PORT || DEFAULT_PORT))
}

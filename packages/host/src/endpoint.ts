// Where the CLI finds the board (CEL-237): the local server on this Mac, or a board on another machine (the
// box, behind Caddy) named by CELLO_URL or ~/.config/cello/config.json. Pure apart from readConfigFile; the
// caller passes the reader, so tests never read the real config file.
import * as fs from "node:fs"
import * as path from "node:path"
import { parseCa } from "./boardCa.ts"
import { errorCode, field, hasField, isString } from "./field.ts"
import { homeOf, isLoopback, portOf, serverUrl } from "./serverLock.ts"
import { isTokenText, TOKEN_CHARACTERS } from "./token.ts"

export type Endpoint =
  | { readonly kind: "local"; readonly port: number; readonly httpUrl: string; readonly wsUrl: string }
  | {
    readonly kind: "remote"
    readonly httpUrl: string
    readonly wsUrl: string
    readonly token: string
    /** The one root CA (PEM) an https board's certificate must chain to; undefined: the system's certificates. */
    readonly ca: string | undefined
  }

/** A config file's text and its `stat` mode. */
export interface ConfigFile {
  readonly text: string
  readonly mode: number
}

/** A setting that can't be used; the message says what to fix. */
export class EndpointError extends Error {}

/** The settings that name a board on another machine for this run, over the file (resolveEndpoint). */
export const REMOTE_ENV: ReadonlyArray<string> = ["CELLO_URL", "CELLO_TOKEN", "CELLO_CA"]

/** `env` for a child process: without the variables `drop` names and without unset ones. */
export const envWithout = (env: Readonly<Record<string, string | undefined>>, drop: (name: string) => boolean) =>
  Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && !drop(entry[0])))

/** `env` without REMOTE_ENV and `also`: a child that must not follow this run's remote board. */
export const withoutRemoteEnv = (env: Readonly<Record<string, string | undefined>>, also: ReadonlyArray<string> = []): Record<string, string> =>
  envWithout(env, (name) => REMOTE_ENV.includes(name) || also.includes(name))

/**
 * The commands that update the board on the box, run there in order (docs/self-hosting.md, "Update the box"). The
 * CLI's version check and the release's deploy print them.
 */
export const BOX_UPDATE_COMMANDS: ReadonlyArray<string> = [
  "cd ~/cello-docker",
  "git -C src pull",
  "CELLO_BUILD_COMMIT=$(git -C src rev-parse --short HEAD) docker compose build",
  "docker compose up -d",
]

/** Where `cello remote set` saves the board's address and token. */
export const configPath = (home: string): string => path.join(home, ".config", "cello", "config.json")

/** What a board's address must be, for messages. */
export const BOARD_ADDRESS = "an https address, like https://cello.box (http only for this machine)"

/**
 * A board's web address, the bare origin (`https://host[:port]`); null unless it's https, or http on this machine
 * (the token would cross the network in the clear), with no path but `/`, query, fragment or user name. Page links
 * already start with the project key, so a path prefix would be doubled, and the token goes in a header, never in
 * the address.
 */
export const parseBoardUrl = (raw: string): string | null => {
  const url = URL.parse(raw.trim())
  if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname)))) return null
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password || raw.includes("?") || raw.includes("#")) return null
  return url.origin
}

const withWs = (httpUrl: string) => `${httpUrl.replace(/^http/, "ws")}/rpc`

/** The server on this machine, on `port`. */
export const localEndpoint = (port: number): Endpoint => ({ kind: "local", port, httpUrl: serverUrl(port), wsUrl: withWs(serverUrl(port)) })

/** A board elsewhere, at `httpUrl` (as parseBoardUrl gives it), reached with `token`, its certificate signed by `ca`. */
export const remoteEndpoint = (httpUrl: string, token: string, ca?: string): Endpoint => ({ kind: "remote", httpUrl, wsUrl: withWs(httpUrl), token, ca })

/**
 * The file's text and mode; undefined when there's none (missing, or a file where its folder should be). One that's
 * there but can't be read (no permission, a folder) is an EndpointError, as is one that's wrong (resolveEndpoint):
 * going on with this Mac's board instead would quietly split the data.
 */
export const readConfigFile = (file: string): ConfigFile | undefined => {
  try {
    return { mode: fs.statSync(file).mode, text: fs.readFileSync(file, "utf8") }
  } catch (error) {
    const code = errorCode(error)
    if (code === "ENOENT" || code === "ENOTDIR") return undefined
    throw new EndpointError(`Can't read ${file} (${code}). Fix it, or run \`cello remote clear\`.`)
  }
}

const savedConfig = (file: string, readFile: (path: string) => ConfigFile | undefined) => {
  const found = readFile(file)
  if (found === undefined) return undefined
  // The token is a password to the whole board.
  if ((found.mode & 0o077) !== 0) throw new EndpointError(`config.json must be mode 600: run \`chmod 600 ${file}\`.`)
  const invalid = (reason: string) => new EndpointError(`config.json is not valid: ${reason} (${file}). Run \`cello remote set\` again, or \`cello remote clear\`.`)
  let value: unknown
  try {
    value = JSON.parse(found.text)
  } catch {
    // Not the parser's message: it can quote the file, token included.
    throw invalid("not valid JSON")
  }
  const rawUrl = field(value, "url", isString)
  const rawToken = field(value, "token", isString)
  const rawCa = field(value, "ca", isString)
  const url = rawUrl === undefined ? null : parseBoardUrl(rawUrl)
  if (url === null) throw invalid("url must be an https address (http only for this machine)")
  const token = rawToken === undefined ? "" : rawToken.trim()
  if (token === "") throw invalid("token is missing")
  if (!isTokenText(token)) throw invalid(`the token has a character a token can't have: ${TOKEN_CHARACTERS}`)
  const ca = rawCa === undefined ? undefined : parseCa(rawCa)
  if (ca === null) throw invalid("ca is not a PEM certificate")
  if (ca === undefined && url.startsWith("https:")) {
    throw new EndpointError(`config.json has no pinned certificate for ${url}: run \`cello remote set\` again to pin the board's certificate.`)
  }
  return { url, token, ca }
}

/**
 * Could the config file hold a pin for `url`, though it can't be used? One that can't be read might; one that
 * isn't JSON might when it names the board. Going on without that pin would trust any root added on this Mac.
 */
const mayPin = (file: string, url: string, readFile: (path: string) => ConfigFile | undefined): boolean => {
  let text: string | undefined
  try {
    text = readFile(file)?.text
  } catch {
    return true
  }
  if (text === undefined) return false
  try {
    const value: unknown = JSON.parse(text)
    const pinnedUrl = field(value, "url", isString)
    return pinnedUrl !== undefined && parseBoardUrl(pinnedUrl) === url && hasField(value, "ca")
  } catch {
    return text.includes(url)
  }
}

/** The certificate in the file CELLO_CA names, for a CELLO_URL board with none pinned; undefined when it's unset. */
const envCa = (file: string | undefined, readFile: (path: string) => ConfigFile | undefined) => {
  if (!file) return undefined
  const ca = parseCa(readFile(file)?.text ?? "")
  if (ca === null) throw new EndpointError(`CELLO_CA must be a PEM certificate file; can't use ${file}.`)
  return ca
}

/**
 * The board this run talks to, by the first rule that applies: CELLO_URL (its token from CELLO_TOKEN, else the
 * file); else ~/.config/cello/config.json, unless CELLO_PORT or CELLO_DATA_DIR is set (dev servers and tests
 * stay local); else the local server on CELLO_PORT, 4747 by default. An https board's certificate must chain to
 * the root the file pinned for it; a CELLO_URL board the file pins nothing for uses CELLO_CA, else (ca undefined)
 * the roots added on this machine, never a public CA. Throws an EndpointError for a setting it can't use.
 */
export const resolveEndpoint = (env: Readonly<Record<string, string | undefined>>, readFile: (path: string) => ConfigFile | undefined): Endpoint => {
  const fileApplies = !env.CELLO_PORT && !env.CELLO_DATA_DIR
  const saved = () => fileApplies ? savedConfig(configPath(homeOf(env)), readFile) : undefined
  if (env.CELLO_URL) {
    const url = parseBoardUrl(env.CELLO_URL)
    if (url === null) throw new EndpointError(`CELLO_URL must be ${BOARD_ADDRESS}; it is "${env.CELLO_URL}".`)
    // Trimmed, so a blank CELLO_TOKEN counts as unset.
    const fromEnv = env.CELLO_TOKEN?.trim() || undefined
    if (fromEnv !== undefined && !isTokenText(fromEnv)) throw new EndpointError(`CELLO_TOKEN has a character a token can't have: ${TOKEN_CHARACTERS}.`)
    // The file's token and pinned certificate only go to the board they were saved for. With CELLO_TOKEN the
    // env names the board on its own and the file is only asked for a pin, so one that can't be used is no pin,
    // unless it may hold one for this board.
    const config = fromEnv === undefined ? saved() : (() => {
      try {
        return saved()
      } catch (error) {
        if (mayPin(configPath(homeOf(env)), url, readFile)) throw error
        return undefined
      }
    })()
    const same = config !== undefined && config.url === url ? config : undefined
    const token = fromEnv ?? same?.token
    if (!token) throw new EndpointError("CELLO_URL is set but no token: set CELLO_TOKEN too, or save one with `cello remote set`.")
    return remoteEndpoint(url, token, same?.ca ?? envCa(env.CELLO_CA, readFile))
  }
  const config = saved()
  return config ? remoteEndpoint(config.url, config.token, config.ca) : localEndpoint(portOf(env))
}

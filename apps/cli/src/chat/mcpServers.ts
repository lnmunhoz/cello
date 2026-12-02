// The user's own MCP servers for Cello chat (CEL-241, docs/internals/chat-agent.md). The chat child reads them
// from Claude Code's config itself, at each query's start, so a server's command, URL, env and headers never
// leave this process except to `claude` (over stdin: the SDK's default `mcpServersDelivery`). Only user scope:
// `mcpServers` at the top of `.claude.json`, not a project's `.mcp.json` or a plugin's servers. The panel sees a
// name, a transport and a summary: the command's name or the URL's host, never its arguments, env or headers.
import * as path from "node:path"
import * as fs from "node:fs"
import * as fsp from "node:fs/promises"
import type { McpServerInfo } from "@cello/domain/chat"
import { isRecord } from "@cello/domain/record"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

type Env = Readonly<Record<string, string | undefined>>

const Strings = Schema.Record(Schema.String, Schema.String)
// Fields chat doesn't load (oauth, timeout, …) are dropped as the struct decodes.
const Stdio = Schema.Struct({
  type: Schema.optionalKey(Schema.Literal("stdio")),
  command: Schema.String.check(Schema.isMinLength(1)),
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  env: Schema.optionalKey(Strings),
})
const Remote = Schema.Struct({ type: Schema.Literals(["http", "sse"]), url: Schema.String, headers: Schema.optionalKey(Strings) })
const decodeStdio = Schema.decodeUnknownOption(Stdio)
const decodeRemote = Schema.decodeUnknownOption(Remote)

/** A server as the SDK's `mcpServers` takes it. `alwaysLoad`: its tools are in the prompt, since chat refuses ToolSearch. */
export type ServerConfig =
  | { readonly type: "stdio"; readonly command: string; readonly args?: string[]; readonly env?: Record<string, string>; readonly alwaysLoad: true }
  | { readonly type: "http" | "sse"; readonly url: string; readonly headers?: Record<string, string>; readonly alwaysLoad: true }

export interface FoundServer {
  readonly name: string
  readonly transport: "stdio" | "http" | "sse" | null
  readonly summary: string
  /** Null when chat can't load it (`problem`). */
  readonly config: ServerConfig | null
  /** `unsupported`: a type or shape chat can't load, or a name Claude Code would rewrite. `reserved`: `cello`, Cello's own. */
  readonly problem: "unsupported" | "reserved" | null
}

/**
 * A name Claude Code uses as is in its tools' names (`mcp__<name>__<tool>`), with no `__`, and no `_` at either end,
 * that would blur where it ends: `cello_` would read as `cello`.
 */
const NAME = /^[A-Za-z0-9-](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9-])?$/

/** `.claude.json` in $CLAUDE_CONFIG_DIR when it's set, else in the home folder: where Claude Code keeps user-scope servers. */
export const claudeConfigFile = (env: Env): string | null => {
  const dir = env.CLAUDE_CONFIG_DIR || env.HOME
  return dir ? path.join(dir, ".claude.json") : null
}

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host || null
  } catch {
    return null
  }
}

const serverOf = (name: string, raw: unknown): FoundServer => {
  const none = { name, transport: null, summary: "", config: null } as const
  if (name.toLowerCase() === "cello") return { ...none, problem: "reserved" }
  if (!NAME.test(name) || name.includes("__")) return { ...none, problem: "unsupported" }
  const stdio = Option.getOrNull(decodeStdio(raw))
  if (stdio !== null) {
    const { command, args, env } = stdio
    const config = { type: "stdio", command, ...(args ? { args: [...args] } : {}), ...(env ? { env: { ...env } } : {}), alwaysLoad: true } as const
    // Only the program's name: a command line can carry its arguments, a token among them.
    return { name, transport: "stdio", summary: path.basename(command.trim().split(/\s+/)[0]!), config, problem: null }
  }
  const remote = Option.getOrNull(decodeRemote(raw))
  const host = remote === null ? null : hostOf(remote.url)
  if (remote === null || host === null) return { ...none, problem: "unsupported" }
  const config = { type: remote.type, url: remote.url, ...(remote.headers ? { headers: { ...remote.headers } } : {}), alwaysLoad: true } as const
  return { name, transport: remote.type, summary: host, config, problem: null }
}

/** The servers in a `.claude.json`'s text, in its order; null when it isn't JSON (one read mid-write, say). */
const parseServers = (text: string): ReadonlyArray<FoundServer> | null => {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  const servers = isRecord(parsed) ? parsed.mcpServers : undefined
  if (!isRecord(servers) || Array.isArray(servers)) return []
  return Object.entries(servers).map(([name, raw]) => serverOf(name, raw))
}

/** The servers in Claude Code's config, in its order; none when the file is missing or isn't JSON. */
export const readServers = (env: Env, readFile: (file: string) => string = (file) => fs.readFileSync(file, "utf8")): ReadonlyArray<FoundServer> => {
  const file = claudeConfigFile(env)
  if (file === null) return []
  try {
    return parseServers(readFile(file)) ?? []
  } catch {
    return []
  }
}

/**
 * readServers for each message: `.claude.json` is often several MB, so it is read and parsed again only when its
 * mtime, size or inode changed, and never on the event loop. A text that isn't JSON (read mid-write) isn't kept.
 */
export const serverReader = (
  env: Env,
  files: { stat(file: string): Promise<{ readonly mtimeMs: number; readonly size: number; readonly ino: number }>; read(file: string): Promise<string> } = {
    stat: (file) => fsp.stat(file),
    read: (file) => fsp.readFile(file, "utf8"),
  },
): () => Promise<ReadonlyArray<FoundServer>> => {
  let last: { readonly key: string; readonly servers: ReadonlyArray<FoundServer> } | null = null
  return async () => {
    const file = claudeConfigFile(env)
    if (file === null) return []
    try {
      const { mtimeMs, size, ino } = await files.stat(file)
      const key = `${ino}:${mtimeMs}:${size}`
      if (last?.key === key) return last.servers
      const servers = parseServers(await files.read(file))
      last = servers === null ? null : { key, servers }
      return servers ?? []
    } catch {
      last = null
      return []
    }
  }
}

/** The configs a query loads: the names switched on that the config has and chat can load. */
export const chosenServers = (found: ReadonlyArray<FoundServer>, names: ReadonlyArray<string>): Record<string, ServerConfig> =>
  Object.fromEntries(found.flatMap((s) => (s.config !== null && names.includes(s.name) ? [[s.name, s.config]] : [])))

/**
 * What Settings shows: every server in the config, then each name switched on that it no longer has. `statuses`:
 * what the last chat's Claude Code said of each. `outdated`: the Claude Code found can't load servers.
 */
export const serverList = (
  found: ReadonlyArray<FoundServer>,
  names: ReadonlyArray<string>,
  statuses: ReadonlyMap<string, McpServerInfo["status"]>,
  outdated = false,
): ReadonlyArray<McpServerInfo> => [
  ...found.map(({ name, transport, summary, problem }): McpServerInfo => ({
    name,
    transport,
    summary,
    status: problem ?? (!names.includes(name) ? "off" : outdated ? "outdated" : statuses.get(name) ?? "waiting"),
  })),
  ...names.flatMap((name): McpServerInfo[] => (found.some((s) => s.name === name) ? [] : [{ name, transport: null, summary: "", status: "missing" }])),
]

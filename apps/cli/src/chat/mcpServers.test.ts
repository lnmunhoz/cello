import { describe, expect, it } from "vitest"
import { chosenServers, claudeConfigFile, readServers, serverList, serverReader } from "./mcpServers.ts"

const SECRET = "sk-fake-secret-1234"

const file = (mcpServers: unknown) => () => JSON.stringify({ numStartups: 3, projects: {}, mcpServers })

const CONFIG = {
  proxy: { type: "http", url: `https://mcp.example.com:8443/mcp?key=${SECRET}`, headers: { Authorization: `Bearer ${SECRET}` }, oauth: { clientId: "x" } },
  local: { command: "/usr/local/bin/my-server", args: ["--token", SECRET], env: { API_KEY: SECRET } },
  events: { type: "sse", url: "https://events.example.org/sse" },
  typed: { type: "stdio", command: "npx", args: ["-y", "pkg"] },
  future: { type: "websocket", url: "wss://x.example" },
  broken: { type: "http" },
  "bad name": { command: "x" },
  "a__b": { command: "x" },
  cello_: { command: "x" },
  _a: { command: "x" },
  Cello: { command: "x" },
  flags: { command: "npx -y srv --token=sk-9" },
  wrapped: { command: "/usr/bin/env API_KEY=sk-9 node x" },
}

describe("readServers: the user-scope MCP servers in Claude Code's config (CEL-241)", () => {
  it("reads stdio, http and sse servers, in the config's order, with only the command's name or the URL's host", () => {
    const found = readServers({ HOME: "/home/me" }, file(CONFIG))
    expect(found.map(({ name, transport, summary, problem }) => ({ name, transport, summary, problem }))).toEqual([
      { name: "proxy", transport: "http", summary: "mcp.example.com:8443", problem: null },
      { name: "local", transport: "stdio", summary: "my-server", problem: null },
      { name: "events", transport: "sse", summary: "events.example.org", problem: null },
      { name: "typed", transport: "stdio", summary: "npx", problem: null },
      { name: "future", transport: null, summary: "", problem: "unsupported" },
      { name: "broken", transport: null, summary: "", problem: "unsupported" },
      { name: "bad name", transport: null, summary: "", problem: "unsupported" },
      { name: "a__b", transport: null, summary: "", problem: "unsupported" },
      { name: "cello_", transport: null, summary: "", problem: "unsupported" },
      { name: "_a", transport: null, summary: "", problem: "unsupported" },
      { name: "Cello", transport: null, summary: "", problem: "reserved" },
      { name: "flags", transport: "stdio", summary: "npx", problem: null },
      { name: "wrapped", transport: "stdio", summary: "env", problem: null },
    ])
  })

  it("keeps the fields chat loads and drops the rest", () => {
    const found = readServers({ HOME: "/home/me" }, file(CONFIG))
    expect(found.find((s) => s.name === "proxy")!.config).toEqual({ type: "http", url: CONFIG.proxy.url, headers: CONFIG.proxy.headers, alwaysLoad: true })
    expect(found.find((s) => s.name === "local")!.config).toEqual({ type: "stdio", command: CONFIG.local.command, args: CONFIG.local.args, env: CONFIG.local.env, alwaysLoad: true })
    expect(found.find((s) => s.name === "future")!.config).toBeNull()
  })

  it("puts no secret in what the panel sees", () => {
    const found = readServers({ HOME: "/home/me" }, file(CONFIG))
    const list = serverList(found, found.map((s) => s.name), new Map())
    expect(JSON.stringify(list)).not.toContain(SECRET)
    expect(JSON.stringify(list)).not.toContain("--token")
    expect(JSON.stringify(list)).not.toContain("sk-9")
  })

  it("a missing file, malformed JSON, or a config with no servers has none", () => {
    expect(readServers({ HOME: "/home/me" }, () => {
      throw Object.assign(new Error("no file"), { code: "ENOENT" })
    })).toEqual([])
    expect(readServers({ HOME: "/home/me" }, () => "{not json")).toEqual([])
    expect(readServers({ HOME: "/home/me" }, () => JSON.stringify({ projects: {} }))).toEqual([])
    expect(readServers({ HOME: "/home/me" }, () => JSON.stringify({ mcpServers: [1, 2] }))).toEqual([])
    expect(readServers({}, file(CONFIG))).toEqual([])
  })

  it("lives in $CLAUDE_CONFIG_DIR when it is set, else in the home folder", () => {
    expect(claudeConfigFile({ HOME: "/home/me" })).toBe("/home/me/.claude.json")
    expect(claudeConfigFile({ HOME: "/home/me", CLAUDE_CONFIG_DIR: "/cfg" })).toBe("/cfg/.claude.json")
    expect(claudeConfigFile({})).toBeNull()
  })
})

describe("serverReader: the config read again only when it changed (CEL-241)", () => {
  it("parses once per mtime and size, again after a change, and a file that's gone has none", async () => {
    let stat: { mtimeMs: number; size: number; ino: number } | null = { mtimeMs: 1, size: 10, ino: 7 }
    let reads = 0
    const read = serverReader({ HOME: "/home/me" }, {
      stat: async () => {
        if (stat === null) throw Object.assign(new Error("no file"), { code: "ENOENT" })
        return stat
      },
      read: async (file) => {
        reads++
        expect(file).toBe("/home/me/.claude.json")
        return JSON.stringify({ mcpServers: { local: { command: `server-${reads}` } } })
      },
    })
    expect((await read()).map((s) => s.summary)).toEqual(["server-1"])
    expect((await read()).map((s) => s.summary)).toEqual(["server-1"])
    expect(reads).toBe(1)
    stat = { mtimeMs: 2, size: 10, ino: 7 }
    expect((await read()).map((s) => s.summary)).toEqual(["server-2"])
    stat = { mtimeMs: 2, size: 11, ino: 7 }
    expect((await read()).map((s) => s.summary)).toEqual(["server-3"])
    // Replaced by a rename (another file, same time and size): read again.
    stat = { mtimeMs: 2, size: 11, ino: 8 }
    expect((await read()).map((s) => s.summary)).toEqual(["server-4"])
    stat = null
    expect(await read()).toEqual([])
  })

  it("a file read half-written isn't kept: the next read parses it again, though its time and size match", async () => {
    let text = '{"mcpServers": {"local": {"comm'
    let reads = 0
    const read = serverReader({ HOME: "/home/me" }, {
      stat: async () => ({ mtimeMs: 1, size: 40, ino: 7 }),
      read: async () => {
        reads++
        return text
      },
    })
    expect(await read()).toEqual([])
    text = JSON.stringify({ mcpServers: { local: { command: "whole" } } })
    expect((await read()).map((s) => s.summary)).toEqual(["whole"])
    expect(await read()).toHaveLength(1)
    expect(reads).toBe(2)
  })
})

describe("chosenServers: what a query loads", () => {
  const found = readServers({ HOME: "/home/me" }, file(CONFIG))

  it("only the names switched on that the config has and chat can load; never one named cello", () => {
    expect(Object.keys(chosenServers(found, ["local", "events", "nope", "future", "Cello", "cello"]))).toEqual(["local", "events"])
    expect(chosenServers(found, [])).toEqual({})
  })
})

describe("serverList: what Settings shows", () => {
  const found = readServers({ HOME: "/home/me" }, file({ proxy: CONFIG.proxy, local: CONFIG.local, future: CONFIG.future }))

  it("off, waiting until a chat starts, then as Claude Code reported it; a saved name the config lost is missing", () => {
    expect(serverList(found, ["local", "gone"], new Map([["local", "failed"]]))).toEqual([
      { name: "proxy", transport: "http", summary: "mcp.example.com:8443", status: "off" },
      { name: "local", transport: "stdio", summary: "my-server", status: "failed" },
      { name: "future", transport: null, summary: "", status: "unsupported" },
      { name: "gone", transport: null, summary: "", status: "missing" },
    ])
    expect(serverList(found, ["proxy"], new Map())[0]!.status).toBe("waiting")
  })

  it("with a Claude Code too old to load them, the ones switched on say so", () => {
    expect(serverList(found, ["proxy"], new Map(), true)[0]!.status).toBe("outdated")
  })
})

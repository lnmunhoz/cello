import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import { parseBoardUrl, configPath, type ConfigFile, readConfigFile, resolveEndpoint } from "./endpoint.ts"

const HOME = "/Users/lucas"
const CONFIG = "/Users/lucas/.config/cello/config.json"
const saved = (value: unknown, mode = 0o100600): Record<string, ConfigFile> => ({
  [CONFIG]: { text: typeof value === "string" ? value : JSON.stringify(value), mode },
})
/** A reader over `files`; it never touches the disk, so no test reads the real ~/.config/cello. */
const reader = (files: Record<string, ConfigFile> = {}) => (file: string) => files[file]
const box = saved({ url: "https://cello.box", token: "saved-token" })

describe("resolveEndpoint", () => {
  it("is the local server on 4747 with no setting", () => {
    expect(resolveEndpoint({ HOME }, reader())).toEqual({
      kind: "local",
      port: 4747,
      httpUrl: "http://127.0.0.1:4747",
      wsUrl: "ws://127.0.0.1:4747/rpc",
    })
  })

  it("reads the board's address and token from ~/.config/cello/config.json", () => {
    expect(configPath(HOME)).toBe(CONFIG)
    expect(resolveEndpoint({ HOME }, reader(box))).toEqual({
      kind: "remote",
      httpUrl: "https://cello.box",
      wsUrl: "wss://cello.box/rpc",
      token: "saved-token",
    })
  })

  it("lets CELLO_URL win over the file, with CELLO_TOKEN, else the file's token", () => {
    expect(resolveEndpoint({ HOME, CELLO_URL: "http://other.box:8080/", CELLO_TOKEN: "env-token" }, reader(box))).toEqual({
      kind: "remote",
      httpUrl: "http://other.box:8080",
      wsUrl: "ws://other.box:8080/rpc",
      token: "env-token",
    })
    expect(resolveEndpoint({ HOME, CELLO_URL: "https://other.box" }, reader(box))).toMatchObject({ httpUrl: "https://other.box", token: "saved-token" })
  })

  it("fails when CELLO_URL has no token, or isn't a web address", () => {
    expect(() => resolveEndpoint({ HOME, CELLO_URL: "https://cello.box" }, reader())).toThrow("CELLO_URL is set but no token")
    expect(() => resolveEndpoint({ HOME, CELLO_URL: "cello.box", CELLO_TOKEN: "t" }, reader())).toThrow("CELLO_URL must be an http or https address")
  })

  it("ignores the file when CELLO_PORT or CELLO_DATA_DIR is set, so dev servers and tests stay local", () => {
    expect(resolveEndpoint({ HOME, CELLO_PORT: "4748" }, reader(box))).toEqual({
      kind: "local",
      port: 4748,
      httpUrl: "http://127.0.0.1:4748",
      wsUrl: "ws://127.0.0.1:4748/rpc",
    })
    expect(resolveEndpoint({ HOME, CELLO_DATA_DIR: "/tmp/board" }, reader(box))).toMatchObject({ kind: "local", port: 4747 })
    // Nor does it lend CELLO_URL its token then.
    expect(() => resolveEndpoint({ HOME, CELLO_PORT: "0", CELLO_URL: "https://cello.box" }, reader(box))).toThrow("no token")
  })

  it("fails on a file that isn't valid JSON, or lacks the address or the token", () => {
    expect(() => resolveEndpoint({ HOME }, reader(saved("{")))).toThrow("config.json is not valid: ")
    expect(() => resolveEndpoint({ HOME }, reader(saved({ token: "t" })))).toThrow("config.json is not valid: url must be an http or https address")
    expect(() => resolveEndpoint({ HOME }, reader(saved({ url: "https://cello.box", token: "" })))).toThrow("config.json is not valid: token is missing")
  })

  it("fails on a file group or others can read", () => {
    expect(() => resolveEndpoint({ HOME }, reader(saved({ url: "https://cello.box", token: "t" }, 0o100644)))).toThrow("config.json must be mode 600")
    expect(() => resolveEndpoint({ HOME }, reader(saved({ url: "https://cello.box", token: "t" }, 0o100640)))).toThrow("config.json must be mode 600")
  })
})

describe("parseBoardUrl", () => {
  it("keeps http and https addresses without the trailing slash, and nothing else", () => {
    expect(parseBoardUrl(" https://cello.box/ ")).toBe("https://cello.box")
    expect(parseBoardUrl("http://127.0.0.1:4747")).toBe("http://127.0.0.1:4747")
    expect(parseBoardUrl("ftp://cello.box")).toBeNull()
    expect(parseBoardUrl("cello.box")).toBeNull()
  })
})

describe("readConfigFile", () => {
  it("reads the text and the mode, and is undefined for a missing file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-endpoint-"))
    const file = path.join(dir, "config.json")
    expect(readConfigFile(file)).toBeUndefined()
    fs.writeFileSync(file, "{}", { mode: 0o600 })
    expect(readConfigFile(file)).toEqual({ text: "{}", mode: fs.statSync(file).mode })
  })
})

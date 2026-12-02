import { describe, expect, it } from "vitest"
import { parseCa } from "@cello/host/boardCa"
import { type ConfigFile, EndpointError } from "@cello/host/endpoint"
import { renderPlist } from "@cello/host/launchAgent"
import { TEST_ROOT } from "@cello/host/testing/tls"
import {
  celloCommand,
  chatEnv,
  isAlreadyRunning,
  isBoardTooNew,
  parseBanner,
  planBoard,
  planServer,
  serviceFor,
  serviceInstaller,
  sidecarEnv,
  takenPortMessage,
} from "./plan.ts"

describe("planBoard: a board on another machine (CEL-237)", () => {
  const HOME = "/Users/me"
  const CONFIG = "/Users/me/.config/cello/config.json"
  /** A reader over `files` that never touches the disk, so no test reads the real ~/.config/cello. */
  const reader = (files: Record<string, ConfigFile>) => (file: string) => files[file]
  const box = { [CONFIG]: { text: JSON.stringify({ url: "https://cello.box", token: "box-token", ca: TEST_ROOT }), mode: 0o100600 } }

  it("is remote when ~/.config/cello/config.json names a board: the app starts nothing and opens that one", () => {
    expect(planBoard({ HOME }, reader(box))).toEqual({
      kind: "remote",
      httpUrl: "https://cello.box",
      wsUrl: "wss://cello.box/rpc",
      token: "box-token",
      ca: parseCa(TEST_ROOT),
    })
  })

  it("is the app's own local board with no config, and when CELLO_DATA_DIR or CELLO_PORT set the board (dev, e2e)", () => {
    expect(planBoard({ HOME }, reader({}))).toEqual({ kind: "local" })
    expect(planBoard({ HOME, CELLO_DATA_DIR: "/tmp/b" }, reader(box))).toEqual({ kind: "local" })
    expect(planBoard({ HOME, CELLO_PORT: "4757" }, reader(box))).toEqual({ kind: "local" })
  })

  it("takes the board from the file only: CELLO_URL, CELLO_TOKEN and CELLO_CA in the app's environment don't change it", () => {
    const env = { HOME, CELLO_URL: "https://elsewhere.example", CELLO_TOKEN: "t", CELLO_CA: "/ca.pem" }
    expect(planBoard(env, reader({}))).toEqual({ kind: "local" })
    expect(planBoard(env, reader(box))).toMatchObject({ kind: "remote", httpUrl: "https://cello.box", token: "box-token" })
  })

  it("is a problem, never the local board, when the config can't be used: the app mustn't quietly split the data", () => {
    const open = { [CONFIG]: { ...box[CONFIG], mode: 0o100644 } }
    expect(planBoard({ HOME }, reader(open))).toEqual({ kind: "problem", message: expect.stringContaining("config.json must be mode 600") })
    // One it can't read at all (main.ts reads it with readConfigFile).
    const unreadable = () => {
      throw new EndpointError(`Can't read ${CONFIG} (EACCES). Fix it, or run \`cello remote clear\`.`)
    }
    expect(planBoard({ HOME }, unreadable)).toEqual({ kind: "problem", message: expect.stringContaining(`Can't read ${CONFIG}`) })
  })

  // The token would cross the network in the clear.
  it("is a problem for an http board on another machine; http on this machine opens", () => {
    const http = (url: string) => reader({ [CONFIG]: { text: JSON.stringify({ url, token: "t" }), mode: 0o100600 } })
    expect(planBoard({ HOME }, http("http://cello.box:4747"))).toEqual({ kind: "problem", message: expect.stringContaining("url must be an https address") })
    expect(planBoard({ HOME }, http("http://127.0.0.1:4747"))).toMatchObject({ kind: "remote", httpUrl: "http://127.0.0.1:4747" })
  })
})

describe("sidecarEnv", () => {
  it("drops the remote board's settings and the server's network ones: the app's own server is local, on loopback, without a token", () => {
    const env = {
      HOME: "/Users/me",
      PATH: "/usr/bin",
      CELLO_WEB_DIR: "/w",
      CELLO_URL: "https://cello.box",
      CELLO_TOKEN: "t",
      CELLO_CA: "/ca.pem",
      CELLO_HOST: "0.0.0.0",
      CELLO_ALLOWED_HOSTS: "cello.box",
      CELLO_SERVER_TOKEN: "s",
      CELLO_SERVER_TOKEN_FILE: "/s",
    }
    expect(sidecarEnv(env)).toEqual({ HOME: "/Users/me", PATH: "/usr/bin", CELLO_WEB_DIR: "/w" })
  })
})

describe("chatEnv (CEL-153)", () => {
  const env = { HOME: "/Users/me", PATH: "/usr/bin", CELLO_URL: "https://cello.box", CELLO_TOKEN: "t", CELLO_HOST: "0.0.0.0" }

  it("points `cello chat serve` at this Mac's board by its server's port and its folder, with chat's own folder", () => {
    expect(chatEnv(env, { url: "http://127.0.0.1:4757", dataDir: "/tmp/b" }, "/u/chat")).toEqual({
      HOME: "/Users/me",
      PATH: "/usr/bin",
      CELLO_PORT: "4757",
      CELLO_DATA_DIR: "/tmp/b",
      CELLO_CHAT_DIR: "/u/chat",
    })
  })

  it("names no board for one on another machine: the child reads ~/.config/cello/config.json, as planBoard did", () => {
    expect(chatEnv(env, null, "/u/chat")).toEqual({ HOME: "/Users/me", PATH: "/usr/bin", CELLO_CHAT_DIR: "/u/chat" })
  })
})

describe("planServer", () => {
  it("starts the bundled server when nothing answers and no live server holds the data folder", () => {
    expect(planServer({ port: 4747, portAnswers: false, lock: null, service: false, defaultBoard: true })).toEqual({ kind: "start" })
  })

  it("joins the server on the default board's port, ~/.cello on 4747, even without its lock (Lucas's terminal `cello start`)", () => {
    expect(planServer({ port: 4747, portAnswers: true, lock: null, service: false, defaultBoard: true })).toEqual({ kind: "join", url: "http://127.0.0.1:4747" })
  })

  it("CEL-149: never joins a server another board's folder holds: a port that answers without this folder's lock on it is taken", () => {
    // ~/.cello-test typed in Settings on 4747, where the live board's server answers.
    expect(planServer({ port: 4747, portAnswers: true, lock: null, service: false, defaultBoard: false })).toEqual({ kind: "taken", port: 4747 })
    const stale = { pid: 123, port: 4747, alive: false, answers: false }
    expect(planServer({ port: 4747, portAnswers: true, lock: stale, service: false, defaultBoard: false })).toEqual({ kind: "taken", port: 4747 })
  })

  it("CEL-149: joins a board's own server on its port, as before", () => {
    const lock = { pid: 123, port: 4757, alive: true, answers: true }
    expect(planServer({ port: 4757, portAnswers: true, lock, service: false, defaultBoard: false })).toEqual({ kind: "join", url: "http://127.0.0.1:4757" })
  })

  it("CEL-149: waits for this folder's own server rather than join another one on the port", () => {
    const lock = { pid: 123, port: 4800, alive: true, answers: false }
    expect(planServer({ port: 4747, portAnswers: true, lock, service: false, defaultBoard: false })).toEqual({ kind: "wait", url: "http://127.0.0.1:4800", pid: 123 })
  })

  it("says why a port is taken, and what to do", () => {
    expect(takenPortMessage(4747)).toBe("Port 4747 is already used by another Cello board or another program; pick another port for this board.")
  })

  it("starts over a lock left by a dead process: the new server takes it over", () => {
    const lock = { pid: 123, port: 4747, alive: false, answers: false }
    expect(planServer({ port: 4747, portAnswers: false, lock, service: false, defaultBoard: true })).toEqual({ kind: "start" })
  })

  it("joins the server that holds the data folder, on its own port, even when CELLO_PORT differs", () => {
    const lock = { pid: 123, port: 4800, alive: true, answers: true }
    expect(planServer({ port: 4747, portAnswers: true, lock, service: false, defaultBoard: true })).toEqual({ kind: "join", url: "http://127.0.0.1:4800" })
  })

  it("never starts a second server for a held data folder: it waits for the holder to answer", () => {
    const lock = { pid: 123, port: 4800, alive: true, answers: false }
    expect(planServer({ port: 4747, portAnswers: false, lock, service: false, defaultBoard: true })).toEqual({ kind: "wait", url: "http://127.0.0.1:4800", pid: 123 })
  })

  it("waits on CELLO_PORT when the holder hasn't recorded its port yet", () => {
    const lock = { pid: 123, port: 0, alive: true, answers: false }
    expect(planServer({ port: 4747, portAnswers: false, lock, service: false, defaultBoard: true })).toEqual({ kind: "wait", url: "http://127.0.0.1:4747", pid: 123 })
  })
})

describe("planServer with the background service installed (CEL-81)", () => {
  it("joins it when it answers, like any server", () => {
    const lock = { pid: 44568, port: 4747, alive: true, answers: true }
    expect(planServer({ port: 4747, portAnswers: true, lock, service: true, defaultBoard: true })).toEqual({ kind: "join", url: "http://127.0.0.1:4747" })
  })

  it("never starts a server of its own beside it: it asks launchd to start the service and waits for it", () => {
    expect(planServer({ port: 4747, portAnswers: false, lock: null, service: true, defaultBoard: true })).toEqual({ kind: "service", url: "http://127.0.0.1:4747" })
    const stale = { pid: 123, port: 4747, alive: false, answers: false }
    expect(planServer({ port: 4747, portAnswers: false, lock: stale, service: true, defaultBoard: true })).toEqual({ kind: "service", url: "http://127.0.0.1:4747" })
  })
})

describe("serviceFor", () => {
  const plist = renderPlist({
    program: ["/Users/me/cello/apps/cli/dist/cello", "start"],
    home: "/Users/me",
    path: "/usr/bin:/bin",
    dataDir: "/Users/me/.cello",
    port: 4747,
    logPath: "/Users/me/.cello/logs/server.log",
  })

  it("is true for an installed plist that serves this data folder", () => {
    expect(serviceFor(plist, "/Users/me/.cello")).toBe(true)
  })

  it("is false with no plist, a broken one, or one for another data folder", () => {
    expect(serviceFor(null, "/Users/me/.cello")).toBe(false)
    expect(serviceFor("not a plist", "/Users/me/.cello")).toBe(false)
    expect(serviceFor(plist, "/tmp/cello-e2e")).toBe(false)
  })
})

describe("serviceInstaller", () => {
  const exists = (file: string) => file === "/Users/me/.local/bin/cello" || file === "/opt/bin/cello"

  it("installs with the cello Lucas runs: CELLO_BIN, else the one in CELLO_BIN_DIR or ~/.local/bin, else the app's own", () => {
    expect(serviceInstaller({ env: { CELLO_BIN: "/x/cello", HOME: "/Users/me" }, exists, fallback: "/App/Resources/cello" })).toBe("/x/cello")
    expect(serviceInstaller({ env: { HOME: "/Users/me" }, exists, fallback: "/App/Resources/cello" })).toBe("/Users/me/.local/bin/cello")
    expect(serviceInstaller({ env: { HOME: "/Users/me", CELLO_BIN_DIR: "/opt/bin" }, exists, fallback: null })).toBe("/opt/bin/cello")
    expect(serviceInstaller({ env: { HOME: "/Users/other" }, exists, fallback: "/App/Resources/cello" })).toBe("/App/Resources/cello")
    expect(serviceInstaller({ env: { HOME: "/Users/other" }, exists, fallback: null })).toBeNull()
  })
})

describe("server output and lock", () => {
  it("reads the URL from `cello start`'s banner", () => {
    expect(parseBanner("Cello is running at http://127.0.0.1:4791 (data in /tmp/x)\n")).toBe("http://127.0.0.1:4791")
    expect(parseBanner("Cello is runn")).toBeNull()
  })

  it("recognises the refusal to start a second server", () => {
    expect(isAlreadyRunning("Cello is already running for /Users/x/.cello (pid 9, http://127.0.0.1:4747).\n")).toBe(true)
    expect(isAlreadyRunning("Couldn't listen on that port")).toBe(false)
  })

  it("recognises the refusal of a board a newer Cello migrated (CEL-149)", () => {
    const refusal = "This board (/Users/x/.cello) was opened by a newer Cello (migration 0028_x); this cello is v0.4.2. Update Cello, or use another board. Nothing was changed."
    expect(isBoardTooNew(refusal)).toBe(true)
    expect(isBoardTooNew("Cello is already running for /Users/x/.cello (pid 9, http://127.0.0.1:4747).")).toBe(false)
  })
})

describe("celloCommand", () => {
  const exists = (file: string) => file === "/repo/apps/cli/dist/cello"

  it("prefers CELLO_BIN, then the binary bundled in the app, then the repo's compiled CLI", () => {
    expect(celloCommand({ env: { CELLO_BIN: "/opt/cello" }, isPackaged: true, resourcesPath: "/App/Resources", repoRoot: "/repo", exists })).toBe("/opt/cello")
    expect(celloCommand({ env: {}, isPackaged: true, resourcesPath: "/App/Resources", repoRoot: "/repo", exists })).toBe("/App/Resources/cello")
    expect(celloCommand({ env: {}, isPackaged: false, resourcesPath: "/x", repoRoot: "/repo", exists })).toBe("/repo/apps/cli/dist/cello")
  })

  it("has none in dev when the CLI isn't built", () => {
    expect(celloCommand({ env: {}, isPackaged: false, resourcesPath: "/x", repoRoot: "/elsewhere", exists })).toBeNull()
  })
})

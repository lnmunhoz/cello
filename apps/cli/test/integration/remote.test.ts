// A board on another machine (CEL-237): CELLO_URL or `cello remote set` point every command at it, the token
// rides on the WebSocket handshake, and nothing falls back to this machine's data folder. A server on port 0
// stands in for the box (it doesn't check tokens yet; slice 2 adds that).
import * as fs from "node:fs"
import * as path from "node:path"
import { newCommandId } from "@cello/client/client"
import { configPath } from "@cello/host/endpoint"
import { APP_VERSION } from "@cello/release/version"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { connect } from "../../../server/test/integration/harness.ts"
import { cello } from "./cli.ts"

/** A board with project CEL, and a `cello` that reaches it only through CELLO_URL (no CELLO_PORT, a data folder of its own). */
const setup = Effect.gen(function* () {
  const dir = yield* tempDataDir
  const running = yield* Scope.make()
  const { port } = yield* startServer(path.join(dir, "box")).pipe(Scope.provide(running))
  const human = yield* connect(port).pipe(Scope.provide(running))
  const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
  yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL" })
  const home = path.join(dir, "home")
  // This machine's data folder: CELLO_PORT and CELLO_DATA_DIR are left empty, since either makes a run ignore the config file.
  const localData = path.join(home, ".cello")
  const url = `http://127.0.0.1:${port}`
  const env = { HOME: home, CELLO_PORT: "", CELLO_DATA_DIR: "" }
  const run = (extra: Record<string, string> = {}, stdin?: string) =>
    cello({ port, cwd: dir, env: { ...env, CELLO_URL: url, CELLO_TOKEN: "secret", ...extra }, ...(stdin === undefined ? {} : { stdin }) })
  return { dir, port, url, home, localData, env, run, stop: Scope.close(running, Exit.void) }
})

describe("CELLO_URL", () => {
  it.live("sends every command to that board, and its links carry the board's address", () =>
    Effect.gen(function* () {
      const { run, url } = yield* setup
      const created = yield* run()("task", "create", "Remote task", "--project", "CEL")
      expect(created.failure).toBeNull()
      expect(created.out).toContain("CEL-1")
      const page = yield* run({}, "# Notes\n\nFrom the Mac.\n")("doc", "publish", "-", "--project", "CEL", "--slug", "notes", "--json")
      expect(page.failure).toBeNull()
      expect(JSON.parse(page.out).url).toBe(`${url}/CEL/pages/notes`)
    }).pipe(Effect.scoped))

  it.live("puts the token on the WebSocket handshake; a board that refuses it can't be reached", () =>
    Effect.gen(function* () {
      const seen: Array<string | null> = []
      const box = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            port: 0,
            hostname: "127.0.0.1",
            fetch: (request) => {
              seen.push(request.headers.get("authorization"))
              return new Response("no", { status: 401 })
            },
          })
        ),
        (server) => Effect.promise(() => server.stop(true)),
      )
      const { run } = yield* setup
      const url = `http://127.0.0.1:${box.port}`
      const result = yield* run({ CELLO_URL: url })("task", "list", "--project", "CEL")
      expect(seen).toEqual(["Bearer secret"])
      expect(result.failure).toMatch(new RegExp(`^Can't reach the board at ${url.replace(/\./g, "\\.")}\\b.*401.*\`cello remote status\`\\.$`))
    }).pipe(Effect.scoped))
})

describe("a remote board that's down", () => {
  it.live("fails backup and backup list with its address, and never touches this machine's data folder", () =>
    Effect.gen(function* () {
      const { run, url, localData, stop } = yield* setup
      yield* stop
      const reach = `Can't reach the board at ${url}`
      expect((yield* run()("backup")).failure).toContain(reach)
      expect((yield* run()("backup", "list")).failure).toContain(reach)
      expect((yield* run()("task", "list", "--project", "CEL")).failure).toContain(reach)
      expect(fs.existsSync(localData)).toBe(false)
    }).pipe(Effect.scoped))
})

describe("restore", () => {
  // The rollback restores the Mac's frozen copy while the remote setting is still in place.
  it.live("stays on this machine's data folder with a remote board set, and never reads the config file", () =>
    Effect.gen(function* () {
      const { run, home, localData } = yield* setup
      fs.mkdirSync(path.dirname(configPath(home)), { recursive: true })
      fs.writeFileSync(configPath(home), "not json", { mode: 0o644 }) // would fail any command that read it
      expect((yield* run()("restore", "20261115-120000")).failure).toBe(
        `No backup 20261115-120000 in ${path.join(localData, "backups")}. Run \`cello backup list\` to see them.`,
      )
    }).pipe(Effect.scoped))
})

describe("the version check", () => {
  it.live("refuses a box older than this cello, before the command runs, and lets an equal or newer one through", () =>
    Effect.gen(function* () {
      const { port, dir, env, url } = yield* setup
      const as = (version: string) =>
        cello({ port, cwd: dir, env: { ...env, CELLO_URL: url, CELLO_TOKEN: "secret" }, build: { commit: null, version } })
      const refused = yield* as("99.0.0")("task", "create", "Not made", "--project", "CEL")
      expect(refused.failure).toBe(
        `The box runs ${APP_VERSION}, this cello is 99.0.0. Update the box first: \`cello backup\`, then on the box ` +
          "`docker compose build cello && docker compose up -d`.",
      )
      expect((yield* as(APP_VERSION)("task", "list", "--project", "CEL")).out).not.toContain("Not made")
      expect((yield* as("0.0.1")("task", "list", "--project", "CEL")).failure).toBeNull()
    }).pipe(Effect.scoped))
})

describe("cello remote", () => {
  it.live("set saves the address and token (mode 600) and checks the board; commands then use it; clear goes back to this Mac", () =>
    Effect.gen(function* () {
      const { port, dir, env, url, home } = yield* setup
      const run = () => cello({ port, cwd: dir, env, build: { commit: "c602f25aaaa" } })
      // `remote set` checks the board it saves; CELLO_PORT=1 only keeps the harness's live-board guard happy before the file exists.
      const set = (stdin: string) => cello({ port, cwd: dir, env: { ...env, CELLO_PORT: "1" }, stdin })

      // Port 1, where nothing answers: a test never reaches the real board on 4747.
      expect((yield* cello({ port, cwd: dir, env: { ...env, CELLO_PORT: "1" }, build: { commit: "c602f25aaaa" } })("remote", "status")).out).toBe([
        "Board     http://127.0.0.1:1 (this Mac; no remote set)",
        "Server    Cello isn't running on 127.0.0.1:1. Start it with `cello start`.",
        `This CLI  Cello ${APP_VERSION} (build c602f25)`,
      ].join("\n"))

      const saved = yield* set("secret\n")("remote", "set", `${url}/`)
      const file = configPath(home)
      expect(saved).toEqual({ out: `Saved ${url} in ${file}. Every cello command now uses that board (Cello ${APP_VERSION}).`, failure: null })
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ url, token: "secret" })

      expect((yield* run()("remote", "status")).out).toBe([
        `Board     ${url} (from ${file})`,
        `Server    Cello ${APP_VERSION} (build dev)`,
        `This CLI  Cello ${APP_VERSION} (build c602f25)`,
      ].join("\n"))
      expect((yield* run()("task", "create", "Through the file", "--project", "CEL")).failure).toBeNull()

      expect((yield* run()("remote", "clear")).out).toBe("Removed the remote board; cello uses this Mac's server again.")
      expect(fs.existsSync(file)).toBe(false)
      // CELLO_PORT=1: with no file the run would be local, and the harness keeps tests off the live board's 4747.
      expect((yield* cello({ port, cwd: dir, env: { ...env, CELLO_PORT: "1" } })("remote", "clear")).out).toBe("No remote board was set; nothing to remove.")
    }).pipe(Effect.scoped))

  it.live("set refuses an empty token or a bad address and saves nothing; a board that doesn't answer is saved but reported", () =>
    Effect.gen(function* () {
      const { port, dir, env, url, home, stop } = yield* setup
      const run = (stdin: string) => cello({ port, cwd: dir, env: { ...env, CELLO_PORT: "1" }, stdin })
      expect((yield* run("")("remote", "set", url)).failure).toBe("No token on stdin. Pipe it in: `cello remote set https://cello.box < token.txt`.")
      expect((yield* run("t")("remote", "set", "cello.box")).failure).toBe("Give the board's address with http:// or https://, like https://cello.box.")
      expect(fs.existsSync(configPath(home))).toBe(false)
      yield* stop
      expect((yield* run("t")("remote", "set", url)).failure).toMatch(new RegExp(`^Saved ${url.replace(/\./g, "\\.")} in .*, but: Can't reach the board at `))
      expect(fs.existsSync(configPath(home))).toBe(true)
    }).pipe(Effect.scoped))

  it.live("a config file others can read fails every command with how to fix it", () =>
    Effect.gen(function* () {
      const { port, dir, env, home } = yield* setup
      fs.mkdirSync(path.dirname(configPath(home)), { recursive: true })
      fs.writeFileSync(configPath(home), JSON.stringify({ url: "https://cello.box", token: "t" }), { mode: 0o644 })
      // CELLO_URL without a token reads the token from the file; were the file skipped, port 1 answers nothing.
      expect((yield* cello({ port, cwd: dir, env: { ...env, CELLO_URL: "http://127.0.0.1:1" } })("task", "list", "--project", "CEL")).failure).toBe(
        `config.json must be mode 600: run \`chmod 600 ${configPath(home)}\`.`,
      )
    }).pipe(Effect.scoped))
})

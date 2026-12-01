// Runs `cello` commands in this process against a real server, capturing what they print.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { DEFAULT_PORT, portOf } from "@cello/host/serverLock"
import { readConfigFile, resolveEndpoint } from "@cello/host/endpoint"
import { tempDataDir } from "@cello/server/testing/servers"
import * as BunServices from "@effect/platform-bun/BunServices"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { CliEnv, run } from "../../src/cli.ts"
import type { CliBuild } from "../../src/env.ts"
import type { Env } from "../../src/identity.ts"

export interface Output {
  /** Everything printed to stdout, lines joined with "\n". */
  readonly out: string
  /** The failure's message, or null when the command succeeded. */
  readonly failure: string | null
  /** Warnings printed to stderr, lines joined with "\n"; left out when there were none. */
  readonly err?: string
}

/**
 * HOME for every command a test runs, unless the test sets its own: a temp path that's never created.
 * The default data folder (~/.cello) then resolves inside it, so a test that forgets CELLO_DATA_DIR
 * finds nothing there instead of reaching Lucas's real board.
 */
export const TEST_HOME = path.join(os.tmpdir(), `cello-test-home-${process.pid}-never-created`)

export const cello = (options: {
  readonly port: number
  readonly env?: Env
  readonly cwd: string
  readonly stdin?: string
  /** The CLI's own build, as bin.ts or the compiled binary passes it. */
  readonly build?: CliBuild
  /** Hears each line the command prints to stderr as it prints it (a waiter saying it's waiting). */
  readonly onErr?: (line: string) => void
  /** Hears each line the command prints to stdout as it prints it (`cello agents log --follow`'s new steps). */
  readonly onOut?: (line: string) => void
  /**
   * Stands in for the system's opener (`cello open`). Without it, opening fails: a test never opens
   * anything on the machine it runs on.
   */
  readonly open?: (link: string) => Promise<void>
  /** The command this `cello` runs as (`cello service install` writes it into the plist). */
  readonly self?: ReadonlyArray<string>
  /**
   * Lets CELLO_PORT and CELLO_DATA_DIR be unset, so the command reads ~/.config/cello/config.json under the
   * test's HOME, as long as the board it resolves isn't local and the command isn't `start` or `service`.
   */
  readonly readsConfigFile?: true
}) =>
  (...args: string[]): Effect.Effect<Output> =>
    Effect.gen(function* () {
      const lines: string[] = []
      const errors: string[] = []
      const console: Console.Console = Object.assign(Object.create(globalThis.console), {
        log: (...parts: ReadonlyArray<unknown>) => {
          lines.push(parts.join(" "))
          options.onOut?.(parts.join(" "))
        },
        error: (...parts: ReadonlyArray<unknown>) => {
          errors.push(parts.join(" "))
          options.onErr?.(parts.join(" "))
        },
      })
      const env = { CELLO_PORT: String(options.port), HOME: TEST_HOME, CELLO_DATA_DIR: path.join(TEST_HOME, ".cello"), ...options.env }
      // Never the human's real home: its config.json would point the command at a real board.
      const home = env.HOME ? path.resolve(options.cwd, env.HOME) : ""
      const tmp = [os.tmpdir(), fs.realpathSync(os.tmpdir())]
      if (!tmp.some((dir) => home.startsWith(dir + path.sep))) throw new Error(`A test command needs a HOME inside ${os.tmpdir()}; it is "${env.HOME ?? ""}".`)
      // The human's live board answers on 4747: a test that would reach it fails here instead.
      const endpoint = (() => {
        try {
          return resolveEndpoint(env, readConfigFile)
        } catch {
          return null // the command itself reports a setting it can't use
        }
      })()
      const fileTest = options.readsConfigFile === true && endpoint?.kind !== "local" && args[0] !== "start" && args[0] !== "service"
      if (portOf(env) === DEFAULT_PORT && !fileTest) throw new Error("A test command would reach the live board on 4747: set CELLO_PORT.")
      const exit = yield* run(args).pipe(
        Effect.provideService(CliEnv, {
          env,
          cwd: options.cwd,
          now: () => Date.now(),
          readStdin: () => Promise.resolve(options.stdin ?? ""),
          web: () => undefined,
          open: options.open ?? (() => Promise.reject(new Error("tests don't open links"))),
          ...(options.build ? { build: options.build } : {}),
          ...(options.self ? { self: options.self } : {}),
        }),
        Effect.provideService(Console.Console, console),
        Effect.provide(BunServices.layer),
        Effect.exit,
      )
      const failure = Exit.isFailure(exit)
        ? (exit.cause.reasons.map((r) => ("error" in r ? (r.error as { message?: string }).message : String(r))).join("\n") ?? "")
        : null
      return { out: lines.join("\n"), failure, ...(errors.length ? { err: errors.join("\n") } : {}) }
    })

export { UNDER_LOAD } from "./underLoad.ts"

/** A git repository at `dir/name`, for project-from-folder tests. */
export const gitRepo = (dir: string, name: string) => {
  const repo = path.join(dir, name)
  fs.mkdirSync(path.join(repo, "src"), { recursive: true })
  Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: repo })
  return fs.realpathSync(repo)
}

const BIN = path.resolve(import.meta.dirname, "../../src/bin.ts")

// ── `cello start` as its own process ───────────────────────────────────────────────────────────


/** Runs `cello start` as its own process; it's killed (by its pid) when the scope closes. */
export const spawnStart = (env: Record<string, string>) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn([process.execPath, BIN, "start"], {
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
        stdout: "pipe",
        stderr: "pipe",
      })
    ),
    (proc) => Effect.promise(async () => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL")
      await proc.exited
    }),
  )

/** Reads a stream until `pattern` matches what has arrived so far. */
export const readUntil = (stream: ReadableStream<Uint8Array>, pattern: RegExp) =>
  Effect.promise(async () => {
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    let text = ""
    while (!pattern.test(text)) {
      const { value, done } = await reader.read()
      if (done) break
      text += decoder.decode(value)
    }
    reader.releaseLock()
    return text
  })

export const RUNNING = /Cello is running at http:\/\/127\.0\.0\.1:(\d+) .*\n/

/** Starts `cello start` (daily backup on, as in production) and waits for its banner. */
export const startProcess = (dataDir: string, env: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const proc = yield* spawnStart({ CELLO_DATA_DIR: dataDir, CELLO_PORT: "0", ...env })
    const banner = yield* readUntil(proc.stdout, RUNNING)
    return { proc, port: Number(RUNNING.exec(banner)![1]) }
  })

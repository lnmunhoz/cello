// `cello mcp` (CEL-239): Cello's MCP tools over stdio, for an agent that starts it as a child (Claude Code, Codex,
// T3 Code). Same board, token and identity as any `cello` command; the working folder picks the default project.
import { makeClientLayer } from "@cello/client/client"
import { CliFailure, tooBigText } from "@cello/client/output/errors"
import { TaskActions } from "@cello/client/TaskActions"
import { cleanSource, sourceOf } from "@cello/domain/origin"
import type { Endpoint } from "@cello/host/endpoint"
import { LocalFiles, McpBoard } from "@cello/mcp/McpBoard"
import { INSTRUCTIONS, oneCaller, PROTOCOLS, registrations, SERVER_NAME } from "@cello/mcp/server"
import { APP_VERSION } from "@cello/release/version"
import { MAX_ATTACHMENT_BYTES } from "@cello/text/attachment"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as McpServer from "effect/ai/McpServer"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { boardSocket, endpointOf, postUpload } from "./connect.ts"
import { CliEnv, flavorOf, stderrLogger } from "./env.ts"
import { explain, isCliFailure } from "./errors.ts"
import { identityHeaders } from "./identity.ts"
import { repoRootFor } from "./repo.ts"

/** A path from a folder that leaves it. */
const outside = (from: string) => from.startsWith("..") || path.isAbsolute(from)

/**
 * A file under `cwd` (the folder `cello mcp` runs in), by its path from there. Links are followed first, so nothing
 * outside it goes up (the board's token sits in ~/.config). Nothing goes up by path when `cwd` holds the home folder,
 * and no dotfile or dot-folder ever does (.env, .git, .ssh). Read through one handle, capped on the bytes read, so a
 * file that grows after a size check can't pass the cap. A missing, outside or too-big file fails with its sentence.
 */
export const readLocalFile = (cwd: string) => (file: string) =>
  Effect.try({
    try: () => {
      const root = fs.realpathSync(cwd)
      if (!outside(path.relative(root, fs.realpathSync(os.homedir())))) {
        throw new CliFailure({
          message: `\`cello mcp\` runs in ${cwd}, which holds your home folder: it sends no file by path from there. Start it in a project folder, or send the file as data (base64) with its name.`,
        })
      }
      // `from`: the file's path from the folder. Checked as asked, then again with links followed, and as asked
      // before looking at the disk, so a path outside is refused the same whether a file is there or not.
      const allowed = (from: string) => {
        if (outside(from)) {
          throw new CliFailure({
            message: `${file} isn't under ${cwd}, the folder \`cello mcp\` runs in: only files there go up by path. Send another as data (base64) with its name.`,
          })
        }
        if (from.split(path.sep).some((segment) => segment.startsWith("."))) {
          throw new CliFailure({
            message: `${file} is a dotfile or in a dot-folder, which \`cello mcp\` never sends by path. Send it as data (base64) with its name.`,
          })
        }
      }
      const wanted = path.resolve(cwd, file)
      allowed(path.relative(path.resolve(cwd), wanted))
      const missing = () => new CliFailure({ message: `There's no file at ${wanted}.` })
      if (!fs.existsSync(wanted)) throw missing()
      const full = fs.realpathSync(wanted)
      allowed(path.relative(root, full))
      // A FIFO or a device isn't opened at all: opening a FIFO waits for a writer, forever.
      const seen = fs.statSync(full)
      if (!seen.isFile()) throw missing()
      // `full` has no links left, so the open follows none (O_NOFOLLOW) and never waits (O_NONBLOCK); the handle
      // must be the file just checked, not one swapped in since.
      const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants
      const fd = fs.openSync(full, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
      try {
        const opened = fs.fstatSync(fd)
        if (!opened.isFile() || opened.dev !== seen.dev || opened.ino !== seen.ino) throw missing()
        const chunks: Buffer[] = []
        let total = 0
        for (let n = -1; n !== 0;) {
          const chunk = Buffer.alloc(1024 * 1024)
          n = fs.readSync(fd, chunk)
          total += n
          if (total > MAX_ATTACHMENT_BYTES) throw new CliFailure({ message: tooBigText(path.basename(full), Math.max(total, fs.fstatSync(fd).size)) })
          chunks.push(chunk.subarray(0, n))
        }
        return { path: full, bytes: new Uint8Array(Buffer.concat(chunks)) }
      } finally {
        fs.closeSync(fd)
      }
    },
    catch: (error) => isCliFailure(error) ? error : new CliFailure({ message: `Can't read ${file}.` }),
  })

/** Everything the tools need, for this caller on `endpoint`: the client as `cello` would connect, and the folder's project. */
export const mcpBoardLayer = (endpoint: Endpoint, cli: Pick<CliEnv["Service"], "env" | "cwd" | "now" | "build">) => {
  const repoPath = repoRootFor(cli.cwd)
  return oneCaller.pipe(Layer.provide(Layer.mergeAll(
    Layer.succeed(McpBoard, {
      httpUrl: endpoint.httpUrl,
      flavor: flavorOf(cli.build),
      version: cli.build?.version ?? APP_VERSION,
      project: repoPath === null ? null : { repoPath },
      source: cleanSource(sourceOf(cli.env)),
      explain: (error) => explain(error, { endpoint, now: cli.now() }),
      // A copy: fetch takes only bytes over a plain ArrayBuffer.
      upload: (name, bytes) => postUpload(endpoint, cli.now)(name, new Uint8Array(bytes)),
    }),
    Layer.succeed(LocalFiles, { read: readLocalFile(cli.cwd) }),
    TaskActions.layer,
  ).pipe(Layer.provideMerge(makeClientLayer(boardSocket(endpoint), identityHeaders(cli.env))))))
}

/** Serves the tools on stdin and stdout until the client closes them. Logs go to stderr. */
export const serve = Effect.gen(function* () {
  const cli = yield* CliEnv
  const endpoint = yield* endpointOf
  return yield* Layer.launch(
    McpServer.layerStdio({
      name: SERVER_NAME,
      version: cli.build?.version ?? APP_VERSION,
      instructions: INSTRUCTIONS,
      protocols: PROTOCOLS,
      registrations,
    }).pipe(Layer.provide(mcpBoardLayer(endpoint, cli))),
  )
}).pipe(Effect.provide(stderrLogger))

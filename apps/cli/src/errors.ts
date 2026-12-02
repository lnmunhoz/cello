// Every error a command can end with, as one sentence that says what to do next. One table, keyed
// by error tag; commands fail with CliFailure carrying that sentence.
import type { HumanOnly, Invalid, KeyTaken, NotFound, VersionConflict } from "@cello/contract/errors"
import type { Endpoint } from "@cello/host/endpoint"
import { serverUrl } from "@cello/host/serverLock"
import type { BackupDamaged, BackupFailed, BackupNotFound, BackupTooNew, NothingToBackUp, RestoreBlocked, RestoreFailed } from "@cello/server/backup/offline"
import type { ServerAlreadyRunning } from "@cello/server/server/ServerLock"
import * as Data from "effect/Data"
import * as Predicate from "effect/Predicate"

/** A command's failure, already explained. `cello` prints the message to stderr and exits 1. */
export class CliFailure extends Data.TaggedError("CliFailure")<{ readonly message: string }> {}

export const isCliFailure = (error: unknown): error is CliFailure => Predicate.isTagged(error, "CliFailure")

/** A thrown value's message: an Error's own, else the value as text. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** What `explain` reads of a lost connection: effect's RpcClientError, or an upload's failure wrapped as one (cli.ts). */
interface ConnectionLost {
  readonly _tag: "RpcClientError"
  readonly reason?: { readonly _tag?: string; readonly cause?: unknown }
}

/** Every error `explain` has a sentence for. */
type Explained =
  | NotFound
  | Invalid
  | KeyTaken
  | VersionConflict
  | HumanOnly
  | ConnectionLost
  | RestoreBlocked
  | RestoreFailed
  | BackupFailed
  | ServerAlreadyRunning
  | BackupNotFound
  | BackupTooNew
  | BackupDamaged
  | NothingToBackUp
  | CliFailure

const EXPLAINED: ReadonlySet<string> = new Set<Explained["_tag"]>([
  "NotFound",
  "Invalid",
  "KeyTaken",
  "VersionConflict",
  "HumanOnly",
  "RpcClientError",
  "RestoreBlocked",
  "RestoreFailed",
  "BackupFailed",
  "ServerAlreadyRunning",
  "BackupNotFound",
  "BackupTooNew",
  "BackupDamaged",
  "NothingToBackUp",
  "CliFailure",
])

const isExplained = (error: unknown): error is Explained =>
  Predicate.hasProperty(error, "_tag") && typeof error._tag === "string" && EXPLAINED.has(error._tag)

/** The message of a WebSocket's failure, when it has one. */
const socketMessage = (cause: unknown): string | null =>
  Predicate.hasProperty(cause, "message") && typeof cause.message === "string" && cause.message !== "" ? cause.message : null

export interface Where {
  /** The board this run talks to. */
  readonly endpoint: Endpoint
  readonly now: number
}

export const explain = (error: unknown, where: Where): string => {
  if (!isExplained(error)) return `Something went wrong: ${messageOf(error)}`
  const e = error
  const { endpoint } = where
  const port = endpoint.kind === "local" ? endpoint.port : null
  switch (e._tag) {
    case "NotFound":
      switch (e.entity) {
        case "task":
          return `No task ${e.id}. Run \`cello task list\` to see open tasks.`
        case "project":
          return String(e.id).startsWith("/")
            ? `No project is linked to ${e.id}. Run \`cello init\` to make this repo a Cello project, or pass --project KEY.`
            : `No project with key ${e.id}. Check the key, or run \`cello context\` inside a project's folder.`
        case "document":
          return `No document ${e.id}. Run \`cello doc list\` to see the project's documents.`
        case "document version": {
          const at = String(e.id).lastIndexOf("@")
          return `No version ${String(e.id).slice(at + 1)} of ${String(e.id).slice(0, at)}. Run \`cello doc list\` to see the project's documents.`
        }
        default:
          return `That ${e.entity} (${e.id}) no longer exists. Run \`cello context\` to see the current state.`
      }
    case "Invalid":
      return `${capitalize(String(e.reason))}.`
    case "KeyTaken":
      return `The key ${e.key} is taken by ${e.projectName}. Pick another with --key, or leave --key out and Cello picks a free one.`
    case "VersionConflict":
      return `It was changed by ${e.changedBy} in the meantime. Run the command again.`
    case "HumanOnly":
      return `Only ${e.human} can ${e.action}.`
    case "RpcClientError":
      // Connected, then cut off: the server stopped mid-command, and a write it had started still commits.
      if (["SocketCloseError", "SocketReadError", "SocketWriteError"].includes(e.reason?._tag ?? "")) {
        return `${port === null ? `The board at ${endpoint.httpUrl}` : `Cello on 127.0.0.1:${port}`} closed the connection before answering; ` +
          "it may have stopped or restarted. If this command changes something, the change may have gone through: check (for example " +
          "with `cello task get`) before running it again, because a rerun is a new command."
      }
      if (port === null) {
        // A refused token, a TLS failure and a box that's down all fail the WebSocket's opening.
        // Bun's ErrorEvent: "WebSocket connection to '<url>' failed: Expected 101 status code: 401".
        const message = socketMessage(e.reason?.cause)
        const cause = message === null ? "" : ` (${message.replace(/^WebSocket connection to .* failed: /, "")})`
        return `Can't reach the board at ${endpoint.httpUrl}${cause}. Check that the box is up and on your tailnet, ` +
          "and that the token is right: `cello remote status`."
      }
      return `Cello isn't running on 127.0.0.1:${port}. Start it with \`cello start\`.`
    // Backups and restore, which work on the data folder itself while no server runs.
    case "RestoreBlocked":
      return `Cello is running for ${e.dataDir} (pid ${e.pid}, ${serverUrl(e.port)}), and restore only runs while it's stopped; ` +
        "nothing was changed. Stop it: press Ctrl-C in the terminal running `cello start`, or quit the Cello desktop app " +
        `(there's no \`cello stop\` yet). Then run \`cello restore ${e.id}\` again.`
    case "RestoreFailed": {
      const what = `The restore of ${e.id} failed while ${e.step} (${e.reason})`
      const undo = e.safetyId ? `run \`cello restore ${e.safetyId}\` (the safety backup taken just before)` : null
      if (e.unchanged) {
        return `${what}. Nothing was changed: your data is as it was${e.safetyId ? `, and safety backup ${e.safetyId} holds it too` : ""}.`
      }
      if (e.keptAt) {
        return `${what}, and moving your files back failed too. Don't start Cello yet: your data is in ${e.keptAt}/previous. ` +
          `Move everything in it back into ${e.dataDir}, replacing what's there${undo ? `, or ${undo}` : ""}.`
      }
      return `${what}, and moving files back failed too, so ${e.dataDir} may be half restored. Don't start Cello yet: ` +
        (undo ? `${undo.charAt(0).toUpperCase()}${undo.slice(1)}.` : "it held no data before the restore, so nothing was lost; run the restore again.")
    }
    case "BackupFailed":
      return `The backup failed (${e.reason}). Nothing was saved, and your data and earlier backups are untouched. ` +
        `Check that the disk has room, that every file in ${e.dataDir}/assets can be read and that ${e.dataDir}/backups can be written, ` +
        "then run `cello backup` again."
    case "ServerAlreadyRunning":
      return `Cello is running for ${e.dataDir} (pid ${e.pid}) but doesn't answer on 127.0.0.1:${port}. ` +
        `Run the command again with CELLO_PORT=${e.port}.`
    case "BackupNotFound":
      return `No backup ${e.id} in ${e.dir}. Run \`cello backup list\` to see them.`
    case "BackupTooNew":
      return `Backup ${e.id} was made by a newer Cello (schema level ${e.schemaLevel}; this one knows up to ${e.known}). ` +
        "Update Cello, then restore it."
    case "BackupDamaged":
      return `Backup ${e.id}'s database fails SQLite's integrity check (${e.problems}). Nothing was changed; ` +
        "pick another one from `cello backup list`."
    case "NothingToBackUp":
      return `There's no Cello database in ${e.dataDir} yet, so there's nothing to back up.`
    case "CliFailure":
      return e.message
  }
}

/**
 * Why the board refused an upload (POST /uploads) with `status`. A server from before uploads (the desktop app's
 * bundled one, an old box) has no such route and answers 404.
 */
export const uploadRefused = (endpoint: Endpoint, name: string, status: number, reason?: string): string => {
  if (status === 404) return `The board's server at ${endpoint.httpUrl} is older than this cello and can't take uploads; update it.`
  const refused = `The board at ${endpoint.httpUrl} refused ${name} (HTTP ${status})`
  if (endpoint.kind === "remote" && (status === 401 || status === 403)) return `${refused}. Check the token: \`cello remote status\`.`
  return `${refused}${reason === undefined ? "" : `: ${reason}`}.`
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

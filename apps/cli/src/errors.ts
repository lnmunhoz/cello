// Every error a command can end with, as one sentence that says what to do next: the board's errors from
// @cello/client's boardErrorText, the backup and restore ones here. Commands fail with CliFailure carrying it.
import type { Endpoint } from "@cello/host/endpoint"
import { serverUrl } from "@cello/host/serverLock"
import type { BackupDamaged, BackupFailed, BackupNotFound, BackupTooNew, NothingToBackUp, RestoreBlocked, RestoreFailed } from "@cello/server/backup/offline"
import type { ServerAlreadyRunning } from "@cello/server/server/ServerLock"
import * as Predicate from "effect/Predicate"
import { boardErrorText, CliFailure } from "@cello/client/output/errors"

export { CliFailure }

export const isCliFailure = (error: unknown): error is CliFailure => Predicate.isTagged(error, "CliFailure")

/** The CLI's own errors, from backups and restore, which work on the data folder itself while no server runs. */
type Explained =
  | RestoreBlocked
  | RestoreFailed
  | BackupFailed
  | ServerAlreadyRunning
  | BackupNotFound
  | BackupTooNew
  | BackupDamaged
  | NothingToBackUp

const EXPLAINED: ReadonlySet<string> = new Set<Explained["_tag"]>([
  "RestoreBlocked",
  "RestoreFailed",
  "BackupFailed",
  "ServerAlreadyRunning",
  "BackupNotFound",
  "BackupTooNew",
  "BackupDamaged",
  "NothingToBackUp",
])

const isExplained = (error: unknown): error is Explained =>
  Predicate.hasProperty(error, "_tag") && typeof error._tag === "string" && EXPLAINED.has(error._tag)

export interface Where {
  /** The board this run talks to. */
  readonly endpoint: Endpoint
  readonly now: number
}

export const explain = (error: unknown, where: Where): string => {
  const { endpoint } = where
  if (!isExplained(error)) return boardErrorText(error, endpoint)
  const e = error
  const port = endpoint.kind === "local" ? endpoint.port : null
  switch (e._tag) {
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

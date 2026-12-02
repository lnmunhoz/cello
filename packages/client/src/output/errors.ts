// The CLI's failure, its words for names that matched nothing, and a sentence for every error the board answers
// with, shared by `cello`, `cello mcp` and the board's own /mcp (CEL-239) so all of them say the same thing.
// The CLI's backup and restore errors stay in apps/cli/src/errors.ts.
import type { HumanOnly, Invalid, KeyTaken, NotFound, VersionConflict } from "@cello/contract/errors"
import { messageOf } from "@cello/domain/error"
import { milestoneProblem } from "@cello/domain/milestone"
import { type NameKind, type NameProblem, nameProblemText } from "@cello/domain/names"
import { MAX_ATTACHMENT_BYTES, megabytes } from "@cello/text/attachment"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import type { BoardTimeout, NamesNotFound } from "../TaskActions.ts"
import { unknownLabelsText } from "./labels.ts"

/** A command's failure, already explained. `cello` prints the message to stderr and exits 1; a tool returns it as an error. */
export class CliFailure extends Data.TaggedError("CliFailure")<{ readonly message: string }> {}

const KIND_LISTS: Partial<Record<NameKind, string>> = { status: "Statuses", label: "Labels", workspace: "Workspaces" }

/** "No status named "Doing". Statuses: Backlog, Todo." */
export const namedText = (problem: NameProblem) => `${nameProblemText(problem)}. ${KIND_LISTS[problem.kind]}: ${problem.names.join(", ") || "none yet"}.`

/** Why a priority can't be read (@cello/domain/names' priorityOf missed). */
export const priorityProblem = (name: string): string => `No priority "${name}". Use urgent, high, medium, low or none.`

/** A file over the per-file cap: "shot.png is 30 MB; the limit is 25 MB." */
export const tooBigText = (name: string, bytes: number): string => `${name} is ${megabytes(bytes)}; the limit is ${megabytes(MAX_ATTACHMENT_BYTES)}.`

/** Names TaskActions couldn't find, in the words each command has always used; `task label` lists every unknown label. */
export const namesFailure = (labelChange = false) => <A, E, R>(effect: Effect.Effect<A, E | NamesNotFound, R>) =>
  Effect.catchIf(effect, (e): e is NamesNotFound => Predicate.isTagged(e, "NamesNotFound"), ({ problems }) => {
    const first = problems[0]!
    return Effect.fail(new CliFailure({
      message: labelChange && first.kind === "label"
        ? unknownLabelsText(problems)
        : first.kind === "milestone"
        ? `${milestoneProblem(first, { projectKey: first.projectKey, allowNone: true })}.`
        : first.kind === "priority"
        ? priorityProblem(first.name)
        : namedText(first),
    }))
  })

/** Where the board is, as its error sentences name it: this Mac's server by port, or a board elsewhere by URL. */
export type BoardPlace =
  | { readonly kind: "local"; readonly port: number; readonly httpUrl: string }
  | { readonly kind: "remote"; readonly httpUrl: string }

/** What `boardErrorText` reads of a lost connection: effect's RpcClientError, or an upload's failure wrapped as one. */
interface ConnectionLost {
  readonly _tag: "RpcClientError"
  readonly reason?: { readonly _tag?: string; readonly cause?: unknown }
}

/** Every board error there's a sentence for. */
type BoardError = NotFound | Invalid | KeyTaken | VersionConflict | HumanOnly | BoardTimeout | ConnectionLost | CliFailure

const BOARD_ERRORS: ReadonlySet<string> = new Set<BoardError["_tag"]>([
  "NotFound",
  "Invalid",
  "KeyTaken",
  "VersionConflict",
  "HumanOnly",
  "BoardTimeout",
  "RpcClientError",
  "CliFailure",
])

/** Whether `boardErrorText` has a sentence for `error`; for anything else it passes the error's own message on. */
export const isBoardError = (error: unknown): error is BoardError =>
  Predicate.hasProperty(error, "_tag") && typeof error._tag === "string" && BOARD_ERRORS.has(error._tag)

/**
 * What an agent over MCP reads for an error with no sentence (CEL-239), in place of its message: a SQLite or file
 * system message can name the server's paths. The detail goes to the log instead; the CLI prints it to its own user.
 */
export const UNEXPECTED_FOR_AGENT =
  "Something went wrong on the board's side; Cello logged the detail. Try again, and tell the human if it keeps failing."

/** The message of a WebSocket's failure, when it has one. */
const socketMessage = (cause: unknown): string | null =>
  Predicate.hasProperty(cause, "message") && typeof cause.message === "string" && cause.message !== "" ? cause.message : null

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** One sentence that says what went wrong and what to do next, for any error a call to the board ends with. */
export const boardErrorText = (error: unknown, place: BoardPlace): string => {
  if (!isBoardError(error)) return `Something went wrong: ${messageOf(error)}`
  const e = error
  const port = place.kind === "local" ? place.port : null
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
    case "BoardTimeout":
      return `${port === null ? `The board at ${place.httpUrl}` : `Cello on 127.0.0.1:${port}`} didn't answer in time, so nothing was changed. Try again.`
    case "RpcClientError":
      // Connected, then cut off: the server stopped mid-command, and a write it had started still commits.
      if (["SocketCloseError", "SocketReadError", "SocketWriteError"].includes(e.reason?._tag ?? "")) {
        return `${port === null ? `The board at ${place.httpUrl}` : `Cello on 127.0.0.1:${port}`} closed the connection before answering; ` +
          "it may have stopped or restarted. If this command changes something, the change may have gone through: check (for example " +
          "with `cello task get`) before running it again, because a rerun is a new command."
      }
      if (port === null) {
        // A refused token, a TLS failure and a box that's down all fail the WebSocket's opening.
        // Bun's ErrorEvent: "WebSocket connection to '<url>' failed: Expected 101 status code: 401".
        const message = socketMessage(e.reason?.cause)
        const cause = message === null ? "" : ` (${message.replace(/^WebSocket connection to .* failed: /, "")})`
        return `Can't reach the board at ${place.httpUrl}${cause}. Check that the box is up and on your tailnet, ` +
          "and that the token is right: `cello remote status`."
      }
      return `Cello isn't running on 127.0.0.1:${port}. Start it with \`cello start\`.`
    case "CliFailure":
      return e.message
  }
}

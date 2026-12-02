// The CLI's failure and its words for names that matched nothing, shared with the MCP tools (CEL-239) so both
// say the same sentence. The board's other errors are explained by the caller (apps/cli/src/errors.ts' explain).
import { milestoneProblem } from "@cello/domain/milestone"
import { type NameKind, type NameProblem, nameProblemText } from "@cello/domain/names"
import { MAX_ATTACHMENT_BYTES, megabytes } from "@cello/text/attachment"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import type { NamesNotFound } from "../TaskActions.ts"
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

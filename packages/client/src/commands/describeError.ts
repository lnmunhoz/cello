// One sentence for a toast or a field, from any error a command can fail with.
import { messageOf } from "@cello/domain/error"
import type * as Errors from "@cello/contract/errors"
import * as Cause from "effect/Cause"
import * as Predicate from "effect/Predicate"
import type { RpcClientError } from "effect/rpc/RpcClientError"

/** Every error a command can fail with: each tagged error the contract exports, and a lost connection. */
export type CommandError = InstanceType<(typeof Errors)[keyof typeof Errors]> | RpcClientError

export interface DescribeOptions {
  /** What a VersionConflict names, like a task key. */
  readonly subject?: string
}

/** A new error kind fails typecheck here (no ending return) until it gets its sentence. */
const sentence = (error: CommandError, options: DescribeOptions): string => {
  switch (error._tag) {
    case "VersionConflict":
      return options.subject ? `${options.subject} was changed by ${error.changedBy} since you opened it` : `Changed by ${error.changedBy} since you opened it`
    case "KeyTaken":
      return `${error.key} is used by ${error.projectName}`
    case "NotFound":
      return `That ${error.entity} no longer exists`
    case "Invalid":
      return error.reason
    case "HumanOnly":
      return `Only ${error.human} can ${error.action}`
    case "TooLarge":
      return error.reason
    case "SnapshotRequired":
      return "The board missed some changes and is catching up"
    case "RpcClientError":
      return "Can't reach the Cello server"
  }
}

const TAGS: Readonly<Record<CommandError["_tag"], true>> = {
  VersionConflict: true,
  KeyTaken: true,
  NotFound: true,
  Invalid: true,
  HumanOnly: true,
  TooLarge: true,
  SnapshotRequired: true,
  RpcClientError: true,
}

// shortcut: trusts the tag, not the fields (a field it lacks reads "undefined"); decode with the contract's schemas if that ever matters.
const isCommandError = (error: unknown): error is CommandError =>
  Predicate.hasProperty(error, "_tag") && typeof error._tag === "string" && Object.hasOwn(TAGS, error._tag)

/**
 * For a value that may not be a command's error: a defect, a thrown value, a cause's squashed failure.
 * A command's error gets its sentence; anything else reads "Something went wrong".
 */
export const describeFailure = (error: unknown, options: DescribeOptions = {}): string =>
  isCommandError(error) ? sentence(error, options) : `Something went wrong: ${messageOf(error)}`

/** The sentence for a command's error. A new error kind fails typecheck until `sentence` has one. */
export const describeError = (error: CommandError, options: DescribeOptions = {}): string => sentence(error, options)

/** The sentence for a failed command's cause: its own error when it has one, else the defect's. */
export const describeCause = (cause: Cause.Cause<CommandError>, options: DescribeOptions = {}): string => {
  const error = Cause.findErrorOption(cause)
  return error._tag === "Some" ? describeError(error.value, options) : describeFailure(Cause.squash(cause), options)
}

// One sentence for a toast, from any error a command can fail with.
import * as Predicate from "effect/Predicate"

/** A field of the error as text, as `String` shows it: a missing one reads "undefined". */
const said = (error: unknown, key: string): string => (Predicate.hasProperty(error, key) ? String(error[key]) : String(undefined))

export const describeError = (error: unknown, options: { readonly subject?: string } = {}): string => {
  switch (Predicate.hasProperty(error, "_tag") ? error._tag : undefined) {
    case "VersionConflict":
      return options.subject
        ? `${options.subject} was changed by ${said(error, "changedBy")} since you opened it`
        : `Changed by ${said(error, "changedBy")} since you opened it`
    case "KeyTaken":
      return `${said(error, "key")} is used by ${said(error, "projectName")}`
    case "NotFound":
      return `That ${said(error, "entity")} no longer exists`
    case "Invalid":
      return said(error, "reason")
    case "HumanOnly":
      return `Only ${said(error, "human")} can ${said(error, "action")}`
    case "RpcClientError":
      return "Can't reach the Cello server"
  }
  return `Something went wrong: ${error instanceof Error ? error.message : String(error)}`
}

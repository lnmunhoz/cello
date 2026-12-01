// `cello task edit` (CEL-63): the pure part, turning its flags into task.update's fields, and the CLI's
// words for a priority it can't read (`task create` too).
import type { Priority } from "@cello/contract/entities"
import { priorityOf } from "@cello/domain/names"

/** Why a priority can't be read (@cello/domain/names' priorityOf missed). */
export const priorityProblem = (name: string): string => `No priority "${name}". Use urgent, high, medium, low or none.`

export interface EditFields {
  readonly title?: string
  readonly description?: string
  readonly priority?: Priority
}

/** The fields `task edit` changes; a string is why it can't (nothing given, an unknown priority). */
export const editFields = (
  key: string,
  input: {
    readonly title?: string | undefined
    readonly description?: string | undefined
    readonly priority?: string | undefined
    /** `--milestone` (CEL-113): changed with its own call, so it only counts as something to change here. */
    readonly milestone?: string | undefined
  },
): EditFields | string => {
  if (input.title === undefined && input.description === undefined && input.priority === undefined && input.milestone === undefined) {
    return `Say what to change: cello task edit ${key.toUpperCase()} --title "…", --description "…" ` +
      "(or --body-file - for markdown from stdin), --priority high, or --milestone M3."
  }
  const priority = input.priority === undefined ? undefined : priorityOf(input.priority)
  if (priority !== undefined && "problem" in priority) return priorityProblem(input.priority!)
  return {
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(priority === undefined ? {} : { priority: priority.found }),
  }
}

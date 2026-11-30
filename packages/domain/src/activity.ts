// What a project's Activity tab lists (CEL-45): the rule, once, for the server's query and the client's
// live updates. Structural, because domain can't import the contract's event types.

/**
 * How a migration marks the events it writes (CEL-113): their command id starts with this. They stay in
 * each entity's history but are left out of activity, which would otherwise fill with them on deploy.
 */
export const MIGRATION_COMMAND_PREFIX = "migration:"

/**
 * The event types that are activity. Left out: comment edits and deletes, reactions, document
 * republishes and archives, renames of columns, labels and milestones, and the types Cello no longer writes.
 */
export const ACTIVITY_EVENT_TYPES = [
  "task.created",
  "task.updated",
  "task.moved",
  "task.labels_changed",
  "task.milestone_changed",
  "task.archived",
  "task.unarchived",
  "comment.added",
  "document.published",
  "milestone.created",
  "milestone.closed",
  "milestone.reopened",
  "status.created",
  "status.deleted",
] as const
export type ActivityEventType = (typeof ACTIVITY_EVENT_TYPES)[number]

const TYPES: ReadonlySet<string> = new Set(ACTIVITY_EVENT_TYPES)

/** The fields `isActivity` reads; any event has them. */
export interface ActivityCandidate {
  readonly type: string
  readonly commandId?: string
  readonly from?: { readonly statusId: string }
  readonly to?: { readonly statusId: string }
}

/** Whether an event is activity: one of its types, not a migration's, and not a reorder within a column. */
export const isActivity = (e: ActivityCandidate): boolean =>
  TYPES.has(e.type) &&
  !(e.commandId ?? "").startsWith(MIGRATION_COMMAND_PREFIX) &&
  !(e.type === "task.moved" && e.from?.statusId === e.to?.statusId)

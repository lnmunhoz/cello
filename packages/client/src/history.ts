// One plain line per history event, for the task panel and `cello task get`.
import type { BoardState } from "./sync/applyEvents.ts"
import { isReadable, type StreamedEvent } from "@cello/contract/events"
import { andList } from "@cello/domain/words"

const FIELD_NAMES: Record<string, string> = { title: "title", description: "description", priority: "priority", dueDate: "due date", parentId: "parent" }

const MILESTONE_FIELDS: Record<string, string> = { name: "name", goal: "goal", targetDate: "target date", position: "place in the order" }

/** The names an event's line needs. */
export type HistoryNames = Pick<BoardState, "actors" | "statuses" | "labels"> & {
  /** Milestones by id (CEL-113); without them a milestone reads as "a milestone". */
  readonly milestones?: BoardState["milestones"]
}

/**
 * `name`: who did it, when the caller knows better than the actor's name; else the actor's name, which is
 * the change's source for an agent (CEL-232). An event this build can't read (a newer server's, CEL-135)
 * says only that a change happened.
 */
export const describeEvent = (e: StreamedEvent, state: HistoryNames, name?: string): string => {
  if (!isReadable(e)) return "A change this version of Cello can't show"
  const who = name ?? state.actors[e.actorId]?.name ?? "Someone"
  const status = (id: string) => state.statuses[id]?.name ?? "another status"
  const label = (id: string) => state.labels[id]?.name ?? "a label"
  const milestone = (id: string) => state.milestones?.[id]?.name ?? "a milestone"
  switch (e.type) {
    case "task.created":
      return `${who} created the task`
    case "task.updated":
      return `${who} changed the ${andList(Object.keys(e.after).map((k) => FIELD_NAMES[k] ?? k))}`
    case "task.moved":
      return e.from.statusId === e.to.statusId
        ? `${who} reordered it in ${status(e.to.statusId)}`
        : `${who} moved it from ${status(e.from.statusId)} to ${status(e.to.statusId)}`
    case "task.labels_changed": {
      const parts = [
        ...(e.added.length ? [`added ${andList(e.added.map(label))}`] : []),
        ...(e.removed.length ? [`removed ${andList(e.removed.map(label))}`] : []),
      ]
      return `${who} ${parts.join(" and ")}`
    }
    case "task.milestone_changed": {
      // The migration that turned Milestone labels into milestones (CEL-113) was Cello's doing.
      if (e.fromLabels && e.after !== null) {
        const [kept, ...others] = e.fromLabels
        const also = others.length ? ` (it also had ${andList(others)}; a task is in one milestone, so the later one)` : ""
        return `Cello turned its ${kept} label into the milestone ${milestone(e.after)}${also}`
      }
      if (e.before === null) return `${who} put it in ${e.after === null ? "no milestone" : milestone(e.after)}`
      if (e.after === null) return `${who} took it out of ${milestone(e.before)}`
      return `${who} moved it from ${milestone(e.before)} to ${milestone(e.after)}`
    }
    case "milestone.created":
      return `${who} created the milestone ${e.milestone.name}`
    case "milestone.updated":
      return `${who} changed ${milestone(e.id)}'s ${andList(Object.keys(e.after).map((k) => MILESTONE_FIELDS[k] ?? k))}`
    case "milestone.closed":
      return `${who} closed ${milestone(e.id)}`
    case "milestone.reopened":
      return `${who} reopened ${milestone(e.id)}`
    case "task.archived":
      return `${who} archived it`
    case "task.unarchived":
      return `${who} restored it`
    case "comment.added":
      return `${who} commented`
    case "comment.edited":
      return `${who} edited a comment`
    case "comment.deleted":
      return `${who} deleted a comment`
    case "reaction.added":
      return `${who} reacted ${e.reaction.emoji} to a comment`
    case "reaction.removed":
      return `${who} took back their ${e.reaction.emoji}`
    case "document.published":
      return `${who} published the ${e.document.kind} “${e.document.title}”`
    case "document.updated":
      return `${who} updated the ${e.document.kind} “${e.document.title}”`
    case "document.archived":
      return `${who} archived a document`
    case "profile.changed": {
      const verb = (c: (typeof e.changes)[number]) => c.after === null ? "unset" : c.before?.value === c.after.value ? "confirmed" : "set"
      const [only] = e.changes
      if (e.changes.length === 1 && only) {
        const what = `the testing profile's ${only.field}`
        return verb(only) === "set" ? `${who} set ${what} to \`${only.after!.value}\`` : `${who} ${verb(only)} ${what}`
      }
      return `${who} changed the testing profile: ${e.changes.map((c) => `${verb(c)} ${c.field}`).join(", ")}`
    }
    // Types Cello no longer writes (CEL-231/232/233): old rows keep a plain line; their details aren't kept.
    case "task.claimed":
    case "task.claim_taken":
      return `${who} claimed it`
    case "task.released":
    case "task.claim_ended":
      return `${who} released it`
    case "task.reopened":
      return `${who} reopened it`
    case "task.stage_changed":
      return `${who} changed the stage`
    case "review.submitted":
      return `${who} submitted a review`
    case "review.decided":
    case "review.withdrawn":
      return `${who} closed a review`
    case "ask.created":
      return `${who} asked a question`
    case "ask.answered":
      return `${who} answered a question`
    case "ask.withdrawn":
      return `${who} withdrew a question`
    case "comment.delivered":
      return `${who} read a comment`
    case "tests.finished":
      return `${who} ran tests`
    case "session.seen":
    case "agent.seen":
      return `${who} checked in`
    case "session.waiting":
      return `${who} waited for a reply`
    case "session.wake_scheduled":
    case "session.not_woken":
    case "session.run_started":
    case "session.run_ended":
    case "session.orchestrating":
    case "wake.settings_changed":
      return `${who} changed how Cello ran agents`
    default:
      return `${who} changed it`
  }
}

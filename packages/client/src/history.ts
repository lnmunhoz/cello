// One plain line per history event, for the task panel and `cello task get`.
import type { BoardState } from "./sync/applyEvents.ts"
import { type CelloEvent, isReadable, type StreamedEvent } from "@cello/contract/events"
import { andList } from "@cello/domain/words"

const FIELD_NAMES: ReadonlyMap<string, string> = new Map([["title", "title"], ["description", "description"], ["priority", "priority"], ["dueDate", "due date"], ["parentId", "parent"]])

const MILESTONE_FIELDS: ReadonlyMap<string, string> = new Map([["name", "name"], ["goal", "goal"], ["targetDate", "target date"], ["position", "place in the order"]])

/** The names an event's line needs. */
export type HistoryNames = Pick<BoardState, "actors" | "statuses" | "labels"> & {
  /** Milestones by id (CEL-113); without them a milestone reads as "a milestone". */
  readonly milestones?: BoardState["milestones"]
  /** Documents by id, for a page's title now; without them it reads as it was published. */
  readonly documents?: BoardState["documents"]
}

/**
 * `name`: who did it, when the caller knows better than the actor's name; else the actor's name, which is
 * the change's source for an agent (CEL-232). An event this build can't read (a newer server's, CEL-135)
 * says only that a change happened.
 */
export const describeEvent = (e: StreamedEvent, state: HistoryNames, name?: string): string => {
  if (!isReadable(e)) return "A change this version of Cello can't show"
  // The migration that turned Milestone labels into milestones (CEL-113) was Cello's doing.
  if (e.type === "task.milestone_changed" && e.fromLabels && e.after !== null) {
    const [kept, ...others] = e.fromLabels
    const also = others.length ? ` (it also had ${andList(others)}; a task is in one milestone, so the later one)` : ""
    return `Cello turned its ${kept} label into the milestone ${state.milestones?.[e.after]?.name ?? "a milestone"}${also}`
  }
  return `${name ?? state.actors[e.actorId]?.name ?? "Someone"} ${changeOf(e, state)}`
}

/**
 * What an event did, without who did it: "moved it from Todo to In Progress". A column, milestone or page
 * goes by its name now while the board has it, else by the name the event carried. The Activity tab's rows
 * (CEL-45) pass `{ it: false }`: they name the task after the text, so "moved from Todo to In Progress".
 */
export const changeOf = (e: CelloEvent, state: HistoryNames, options: { readonly it?: boolean } = {}): string => {
  const it = options.it === false ? "" : " it"
  const status = (id: string) => state.statuses[id]?.name ?? "another status"
  const column = (id: string) => (state.statuses[id] ? `the column ${state.statuses[id].name}` : "a column")
  const label = (id: string) => state.labels[id]?.name ?? "a label"
  const milestone = (id: string) => state.milestones?.[id]?.name ?? "a milestone"
  switch (e.type) {
    case "task.created":
      return "created the task"
    case "task.updated":
      return `changed the ${andList(Object.keys(e.after).map((k) => FIELD_NAMES.get(k) ?? k))}`
    case "task.moved":
      return e.from.statusId === e.to.statusId
        ? `reordered it in ${status(e.to.statusId)}`
        : `moved${it} from ${status(e.from.statusId)} to ${status(e.to.statusId)}${
          e.because === "status.deleted" ? ` when ${status(e.from.statusId)} was deleted` : ""
        }`
    case "task.labels_changed": {
      const parts = [
        ...(e.added.length ? [`added ${andList(e.added.map(label))}`] : []),
        ...(e.removed.length ? [`removed ${andList(e.removed.map(label))}`] : []),
      ]
      return parts.join(" and ")
    }
    case "task.milestone_changed": {
      if (e.before === null) return `${it ? "put it in" : "added to"} ${e.after === null ? "no milestone" : milestone(e.after)}`
      if (e.after === null) return `${it ? "took it out of" : "removed from"} ${milestone(e.before)}`
      return `moved${it} from ${milestone(e.before)} to ${milestone(e.after)}`
    }
    case "status.created":
      return `added the column ${state.statuses[e.status.id]?.name ?? e.status.name}`
    case "status.deleted":
      return `deleted ${column(e.id)}${e.movedTo === null ? "" : ` and moved its tasks to ${status(e.movedTo)}`}`
    case "milestone.created":
      return `created the milestone ${state.milestones?.[e.milestone.id]?.name ?? e.milestone.name}`
    case "milestone.updated":
      return `changed ${milestone(e.id)}'s ${andList(Object.keys(e.after).map((k) => MILESTONE_FIELDS.get(k) ?? k))}`
    case "milestone.closed":
      return `closed ${milestone(e.id)}`
    case "milestone.reopened":
      return `reopened ${milestone(e.id)}`
    case "task.archived":
      return `archived${it}`
    case "task.unarchived":
      return `restored${it}`
    case "comment.added":
      return "commented"
    case "comment.edited":
      return "edited a comment"
    case "comment.deleted":
      return "deleted a comment"
    case "reaction.added":
      return `reacted ${e.reaction.emoji} to a comment`
    case "reaction.removed":
      return `took back their ${e.reaction.emoji}`
    case "document.published": {
      const doc = state.documents?.[e.document.id] ?? e.document
      return `published the ${doc.kind} “${doc.title}”`
    }
    case "document.updated":
      return `updated the ${e.document.kind} “${e.document.title}”`
    case "document.archived":
      return "archived a document"
    // Types Cello no longer writes (CEL-231/232/233/235): old rows keep a plain line; their details aren't kept.
    case "profile.changed":
      return "changed the testing profile"
    case "task.claimed":
    case "task.claim_taken":
      return "claimed it"
    case "task.released":
    case "task.claim_ended":
      return "released it"
    case "task.reopened":
      return "reopened it"
    case "task.stage_changed":
      return "changed the stage"
    case "review.submitted":
      return "submitted a review"
    case "review.decided":
    case "review.withdrawn":
      return "closed a review"
    case "ask.created":
      return "asked a question"
    case "ask.answered":
      return "answered a question"
    case "ask.withdrawn":
      return "withdrew a question"
    case "comment.delivered":
      return "read a comment"
    case "tests.finished":
      return "ran tests"
    case "session.seen":
    case "agent.seen":
      return "checked in"
    case "session.waiting":
      return "waited for a reply"
    case "session.wake_scheduled":
    case "session.not_woken":
    case "session.run_started":
    case "session.run_ended":
    case "session.orchestrating":
    case "wake.settings_changed":
      return "changed how Cello ran agents"
    default:
      return "changed it"
  }
}

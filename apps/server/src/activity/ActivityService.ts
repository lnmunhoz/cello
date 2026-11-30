// A project's activity (CEL-45): what happened to its tasks, docs, milestones and columns, newest first,
// a page at a time. Names come from the board's state on the client; this returns events only.
import type { ProjectRef } from "@cello/contract/entities"
import { Invalid, type NotFound } from "@cello/contract/errors"
import type { ActivityPage } from "@cello/contract/views"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as EventStore from "../events/EventStore.ts"
import * as ProjectService from "../project/ProjectService.ts"

export interface ActivityQuery {
  readonly project: ProjectRef
  /** The previous page's `next`. */
  readonly before?: number | undefined
  /** How many of the project's events, 1 to 200. */
  readonly limit?: number | undefined
  /** Only these actors' changes. */
  readonly actorIds?: ReadonlyArray<string> | undefined
}

export const DEFAULT_LIMIT = 50
export const MAX_LIMIT = 200

export class ActivityService extends Context.Service<ActivityService, {
  readonly list: (query: ActivityQuery) => Effect.Effect<ActivityPage, NotFound | Invalid>
}>()("cello/ActivityService") {}

const make = Effect.gen(function* () {
  const store = yield* EventStore.EventStore
  const projects = yield* ProjectService.ProjectService

  const list = Effect.fn("ActivityService.list")(function* (query: ActivityQuery) {
    const limit = query.limit ?? DEFAULT_LIMIT
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      return yield* new Invalid({ field: "limit", reason: `the number of events to list (limit) must be a whole number from 1 to ${MAX_LIMIT}` })
    }
    if (query.before !== undefined && !Number.isInteger(query.before)) {
      return yield* new Invalid({ field: "before", reason: "before must be an event's seq" })
    }
    const project = yield* projects.resolve(query.project)
    const page = yield* store.activity({ projectId: project.id, workspaceId: project.workspaceId, before: query.before, limit, actorIds: query.actorIds })
    return query.before === undefined ? { ...page, actorIds: yield* store.activityActors({ projectId: project.id, workspaceId: project.workspaceId }) } : page
  })

  return ActivityService.of({ list })
})

export const layer = Layer.effect(ActivityService, make)

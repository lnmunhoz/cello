// The Activity tab's older pages (CEL-45): page one and its live events come from `activityFamily`; each
// page after it is read once with `activityPageFamily`, starting from page one's `next`. This joins the
// first `pages` of them, in order, stopping at one still loading or failed.
import type { ActivityQuery } from "@cello/client/atoms"
import type { StreamedEvent } from "@cello/contract/events"
import type { ActivityPage } from "@cello/contract/views"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Atom from "effect/reactivity/Atom"
import { activityPageFamily } from "../lib/cello.ts"

export interface OlderQuery {
  readonly query: ActivityQuery
  /** Page one's `next`. */
  readonly from: number
  /** How many pages after page one to read. */
  readonly pages: number
}

export interface Older {
  /** Every event of the pages read so far, newest first. */
  readonly events: ReadonlyArray<StreamedEvent>
  /** Where the next page starts (null: the project's first change is loaded), or the page still loading or failed. */
  readonly next: number | null
  readonly loading: boolean
  readonly failed: boolean
}

/** The `before` of page `i` after page one is the `next` of the page before it. */
export const olderFamily = Atom.family(({ query, from, pages }: OlderQuery) =>
  Atom.make((get): Older => {
    const events: StreamedEvent[] = []
    let next: number | null = from
    for (let i = 0; i < pages && next !== null; i++) {
      const page: AsyncResult.AsyncResult<ActivityPage, unknown> = get(activityPageFamily({ ...query, before: next }))
      if (AsyncResult.isFailure(page)) return { events, next, loading: false, failed: true }
      if (!AsyncResult.isSuccess(page)) return { events, next, loading: true, failed: false }
      events.push(...page.value.events)
      next = page.value.next
    }
    return { events, next, loading: false, failed: false }
  }))

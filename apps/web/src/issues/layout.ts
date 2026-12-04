// Which layout a project's Issues tab shows, and how cards are ordered in it. Both live in the URL
// (`?layout=list&order=newest`), so a link and a reload keep them. The board and manual order are the
// defaults and have no param. Without `?layout`, the layout last picked for this project on this device
// applies, so coming back from another project keeps the list; without `?order`, the ordering last picked
// for this project and layout.
import { parseFilterSearch, type FilterSearch } from "@cello/client/sync/filters"
import { parseOrdering, type Ordering } from "@cello/client/sync/ordering"
import type { SearchParams } from "../lib/searchParams.ts"

export type Layout = "board" | "list"

/** What the board groups cards by: columns by status (the default), or swimlanes by milestone too (CEL-132). */
export type Grouping = "status" | "milestone"

/** The layout, the ordering, the grouping and the filter (CEL-52, `?label=bug&who=agent`; see ./useFilter.ts). */
export interface IssuesSearch extends FilterSearch {
  readonly layout?: "list"
  readonly order?: Ordering
  readonly group?: "milestone"
}

/** The project route's `validateSearch`: keeps `layout=list`, a known `order` and the filter's params, and drops anything it doesn't know. */
export const parseIssuesSearch = (search: SearchParams): IssuesSearch => {
  const order = parseOrdering(search["order"])
  return {
    ...(search["layout"] === "list" ? { layout: "list" as const } : {}),
    ...(order ? { order } : {}),
    ...(search["group"] === "milestone" ? { group: "milestone" as const } : {}),
    ...parseFilterSearch(search),
  }
}

/** The grouping shown: milestone swimlanes are the board's only, so the list keeps its status groups. */
export const groupingOf = (search: IssuesSearch, layout: Layout): Grouping => (search.group === "milestone" && layout === "board" ? "milestone" : "status")

/** The search to navigate with after picking a grouping. Status removes the param. */
export const groupSearch = (grouping: Grouping): IssuesSearch => ({ group: grouping === "milestone" ? "milestone" : undefined })

/** Where this device keeps the layout last picked for a project. */
export const layoutKey = (projectKey: string): string => `cello:layout:${projectKey.toUpperCase()}`

/** The layout shown: the URL's, else the one saved for the project, else the board. */
export const layoutOf = (search: IssuesSearch, stored: string | null = null): Layout => search.layout ?? (stored === "list" ? "list" : "board")

/**
 * The search to navigate with. The board sets `layout` to undefined, which removes the param. It
 * drops `order` too, so the new layout shows the ordering saved for it.
 */
export const searchFor = (layout: Layout): IssuesSearch => ({ layout: layout === "list" ? "list" : undefined, order: undefined })

/** Where this device keeps the ordering last picked for a project's layout. */
export const orderingKey = (projectKey: string, layout: Layout): string => `cello:order:${projectKey.toUpperCase()}:${layout}`

/** The ordering shown: the URL's, else the saved one, else manual. */
export const orderingOf = (search: IssuesSearch, stored: string | null): Ordering => search.order ?? parseOrdering(stored) ?? "manual"

/** The search to navigate with after picking an ordering. Manual removes the param. */
export const orderSearch = (ordering: Ordering): IssuesSearch => ({ order: ordering === "manual" ? undefined : ordering })

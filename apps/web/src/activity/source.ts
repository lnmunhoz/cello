// The Activity tab's one filter (CEL-45): whose changes to show, kept in the address as `?source=`. A
// source is "you" (the human) or an agent's name, which is the tool it came from ("Claude Code · T3 Code",
// "Codex"); no param shows everyone's. The server filters by actor id, so a name picks every actor with it
// (@cello/client/activity's `actorIdsOf`).
import { YOU } from "@cello/client/activity"
import type { BoardState } from "@cello/client/sync/applyEvents"
import type { Option } from "@cello/ui"
import type { SearchParams } from "../lib/searchParams.ts"

export interface ActivitySearch {
  readonly source?: string
}

/** The filter's value for everyone; the address leaves `source` out for it. */
export const ALL = "all"

/**
 * The Activity routes' `validateSearch`: a non-empty `source`, and nothing else. All and You read in any
 * case: All is no `source`, You is `YOU`.
 */
export const parseActivitySearch = (search: SearchParams): ActivitySearch => {
  const source = search["source"]
  if (typeof source !== "string" || source === "" || source.toLowerCase() === ALL) return {}
  return { source: source.toLowerCase() === YOU ? YOU : source }
}

/** How the filter names a source. */
export const sourceLabel = (source: string | undefined): string => (source === undefined ? "All" : source === YOU ? "You" : source)

/**
 * The filter's choices: All, You, then each agent with activity in the project (`actorIds`, from the
 * feed), by name, once each. The chosen source stays listed even with nothing of its loaded.
 */
export const sourceOptions = (board: Pick<BoardState, "actors">, actorIds: ReadonlyArray<string>, chosen: string | undefined): ReadonlyArray<Option> => {
  const agents = new Set<string>()
  for (const id of actorIds) {
    const actor = board.actors[id]
    if (actor?.kind === "agent") agents.add(actor.name)
  }
  if (chosen !== undefined && chosen !== YOU) agents.add(chosen)
  return [
    { value: ALL, label: "All" },
    { value: YOU, label: "You" },
    ...[...agents].sort((a, b) => a.localeCompare(b)).map((name) => ({ value: name, label: name })),
  ]
}

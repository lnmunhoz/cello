// The Activity tab's one filter (CEL-45): whose changes to show, kept in the address as `?source=`. A
// source is "you" (the human) or an agent's name, which is the tool it came from ("Claude Code · T3 Code",
// "Codex"); no param shows everyone's. The server filters by actor id, so a name picks every actor with it.
import type { BoardState } from "@cello/client/sync/applyEvents"
import type { Option } from "../components/ui/Select.tsx"

export interface ActivitySearch {
  readonly source?: string
}

/** The value for the human's own changes. Agents are named by their tool, so no agent's name is this. */
export const YOU = "you"
/** The filter's value for everyone; the address leaves `source` out for it. */
export const ALL = "all"

/** The Activity routes' `validateSearch`: a non-empty `source`, and nothing else. */
export const parseActivitySearch = (search: Record<string, unknown>): ActivitySearch => {
  const source = search["source"]
  return typeof source === "string" && source !== "" ? { source } : {}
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

/** The actors a source stands for: undefined for everyone (no filter), every human for You, else every agent with that name. */
export const actorIdsOf = (board: Pick<BoardState, "actors">, source: string | undefined): ReadonlyArray<string> | undefined => {
  if (source === undefined) return undefined
  return Object.values(board.actors)
    .filter((a) => (source === YOU ? a.kind === "human" : a.kind === "agent" && a.name === source))
    .map((a) => a.id)
}

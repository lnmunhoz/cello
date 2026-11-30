// Who made a change or wrote a comment, as the board says it (CEL-232): "You" for the human, else the name
// the actor was stored with, which for an agent is its source ("Claude Code · T3 Code", "CLI").
import type { BoardState } from "@cello/client/sync/applyEvents"

export const authorName = (board: Pick<BoardState, "actors">, actorId: string): string => {
  const actor = board.actors[actorId]
  return actor === undefined ? "Someone" : actor.kind === "human" ? "You" : actor.name
}

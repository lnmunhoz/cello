// Settings → Chat's MCP server switches (CEL-241). The app answers each choice sent with the choice as it stands
// (`mcpServersChanged`): the new one, or after a cancelled dialog the old one. Until every choice sent is answered,
// the switches show the last one sent, and the next switch builds on it, so two quick switches don't undo each other.

/** The servers switched on, and those whose reads run without asking. */
export interface ServerChoice {
  readonly names: ReadonlyArray<string>
  readonly reads: ReadonlyArray<string>
}

const same = (a: ServerChoice, b: ServerChoice) =>
  a.names.length === b.names.length && a.names.every((n) => b.names.includes(n)) && a.reads.length === b.reads.length && a.reads.every((n) => b.reads.includes(n))

/** `choice` with one switch flipped: a server switched off loses its reads too. */
export const withSwitch = (choice: ServerChoice, name: string, which: "server" | "reads", on: boolean): ServerChoice => {
  const without = (list: ReadonlyArray<string>) => list.filter((n) => n !== name)
  if (which === "reads") return { names: choice.names, reads: on ? [...without(choice.reads), name] : without(choice.reads) }
  return on ? { names: [...without(choice.names), name], reads: choice.reads } : { names: without(choice.names), reads: without(choice.reads) }
}

/** What the switches show: the last choice sent and not yet answered, else what the app says. */
export const shownChoice = (pending: ReadonlyArray<ServerChoice>, confirmed: ServerChoice): ServerChoice => pending.at(-1) ?? confirmed

/** The choices still unanswered once the app says `confirmed`: up to the one it matches, or the oldest when none does. */
export const settleChoices = (pending: ReadonlyArray<ServerChoice>, confirmed: ServerChoice): ReadonlyArray<ServerChoice> => {
  const at = pending.findIndex((choice) => same(choice, confirmed))
  return pending.slice(at === -1 ? 1 : at + 1)
}

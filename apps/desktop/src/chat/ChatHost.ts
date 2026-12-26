// Cello chat in the desktop app's main process (CEL-153). ChatHost runs `cello chat serve` (apps/cli/src/chat/serve.ts)
// as a child and passes the board's ChatCommands to its stdin and its ChatEvents back to the window, one JSON per line.
// It folds every event into the panel's state (applyChatEvent), which a reloaded page asks for. A running turn stops
// when the window closes, and an open approval card resolves as "closed" then, or when the board changes, the app
// quits or the child exits. The child starts with the first command (Settings → Chat or the panel asks for status)
// and stops when chat is turned off (<userData>/chat.json), on a board switch and on quit: stdin closed, then killed by
// its pid if it hangs. The approval mode, model and effort are saved there too, with the MCP servers switched on and
// the custom instructions (CEL-241), and ChatHost tells each new child the saved ones. Switching a server on, or letting
// its reads run without asking, always allowing one of its tools (CEL-253), or turning on Full access (CEL-257), waits
// for the desktop's own dialog (`confirm`): a board page can't do it alone.
import { spawn } from "node:child_process"
import * as readline from "node:readline"
import {
  type AllowedTool,
  applyChatEvent,
  type ApprovalMode,
  type AttachedFile,
  type ChatAttach,
  type ChatFileInfo,
  type ChatCommand,
  type ChatEffort,
  type ChatEvent,
  type ChatModel,
  type ChatState,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  initialChatState,
  isApprovalMode,
  isChatEffort,
  isChatModel,
  isAllowed,
  MAX_ALLOWED_TOOLS,
  MAX_MCP_SERVERS,
  parseChatAttach,
  parseChatCommand,
  parseChatEvent,
  type ServerChoice,
  type ServerSwitch,
  toolsOf,
  type ToolSwitch,
  widened,
  withSwitch,
  withTool,
} from "@cello/domain/chat"
import { isRecord } from "@cello/domain/record"

/** The running `cello chat serve`, as ChatHost drives it. */
export interface ChatChild {
  write(line: string): void
  /** Closes stdin: the child ends its query and exits with 0. */
  end(): void
  /** Kills it by its pid, unless it already exited. */
  kill(): void
}

export interface ChildHandlers {
  /** One line of its stdout. */
  line(text: string): void
  /** It exited (code null when it never ran); `problem`: why, from its stderr or the spawn error. */
  exit(code: number | null, problem: string | null): void
}

/** What a reloaded page starts from: the state and the sequence number it was taken at. */
export interface ChatSnapshot {
  readonly seq: number
  readonly state: ChatState
}

export interface ChatHostOptions {
  /** Starts `cello chat serve`, or says why it can't (no cello binary, no board open yet). */
  readonly start: (handlers: ChildHandlers) => ChatChild | string
  /**
   * <userData>/chat.json: `{ "enabled": boolean, "approvalMode": "ask" | "auto" | "full", "model": ChatModel, "effort": ChatEffort,
   * "instructions": string, "mcpServers": string[], "mcpReads": string[], "mcpTools": { server, tool }[] }`. Server
   * names only: their configs stay in Claude Code's. `mcpReads`: the servers on whose reads run without asking; a file
   * without it has every read asking. `mcpTools`: the tools that run without a card (CEL-253); a file without it has none.
   */
  readonly settings: { read(): string | null; write(text: string): void }
  /** The desktop's own dialog, Cancel the default: true when the human chose to go ahead. */
  readonly confirm: (question: ServerQuestion) => Promise<boolean>
  /** Each event, stamped with a strictly increasing `seq`, to the window. */
  readonly emit: (event: ChatEvent, seq: number) => void
  /** Saves a file the page attached (CEL-245, chatFiles.ts); left out, chat takes no files. */
  readonly files?: { save(file: ChatAttach): AttachedFile }
}

/** A child exits within about a second of stdin closing; one still running after this is killed. */
const STOP_GRACE_MS = 3_000

const OFF: ChatEvent = { kind: "status", status: "off", detail: null, claude: null }

const ndjson = (command: ChatCommand) => `${JSON.stringify(command)}\n`

export interface ServerQuestion {
  readonly message: string
  readonly detail: string
  /** The button that goes ahead; Cancel is the other. */
  readonly button: string
}

const READS_RISK = "A read can still send data out, for example by fetching a web address. Turn this on only for servers you trust."

/**
 * What the desktop asks before a change to the servers goes ahead, or null when it needs no asking: only switching a
 * server on, or letting its reads run without asking, widens what chat may do. It names every server it widens.
 * `fullAccess`: on already, so a server switched on runs without cards from its first call (CEL-257).
 */
export const serverQuestion = (before: ServerChoice, after: ServerChoice, fullAccess = false): ServerQuestion | null => {
  const { on, reads } = widened(before, after)
  if (on.length === 0 && reads.length === 0) return null
  const turnOn = `Turn on ${on.join(", ")} in Cello chat`
  const letReads = (verb: string) => `${verb} reads from ${reads.join(", ")} run without asking`
  const details: string[] = []
  const eachCall = fullAccess ? "Full access is on, so each call runs without asking." : "Each call shows you a card first, unless you let its reads run without asking."
  if (on.length > 0) details.push(`Claude in Cello chat can then call the tools of ${on.join(", ")}. ${eachCall}`)
  if (reads.length > 0) details.push(`Calls that ${reads.join(", ")} ${reads.length === 1 ? "marks" : "mark"} read-only will run without a card. ${READS_RISK}`)
  return {
    message: on.length === 0 ? `${letReads("Let")}?` : reads.length === 0 ? `${turnOn}?` : `${turnOn}, and ${letReads("let")}?`,
    detail: details.join("\n\n"),
    button: "Turn On",
  }
}

/** What the desktop asks before a tool of one of the user's servers runs without a card from now on (CEL-253). */
export const toolQuestion = (server: string, tool: string): ServerQuestion => ({
  message: `Let ${server} · ${tool} run without asking in Cello chat?`,
  detail:
    `Each call to ${tool} will run at once, with the input Claude writes and without a card, whatever ${server} says the tool does. ` +
    "Turn this on only for tools you trust. You can take it off in Settings → Chat.",
  button: "Always Allow",
})

/** What the desktop asks before Full access goes on (CEL-257), with `servers` switched on. */
export const fullAccessQuestion = (servers: ReadonlyArray<string>): ServerQuestion => ({
  message: "Turn on Full access in Cello chat?",
  detail:
    `Every change to the board, archive and delete too, and every call to ${servers.length === 0 ? "an MCP server you switch on" : `the MCP servers switched on (${servers.join(", ")})`} will run without asking.\n\n` +
    "Text Claude reads on a page or in a tool's answer could lead it to run something you didn't ask for. " +
    "You can switch back at any time, under the chat's message box.",
  button: "Turn On",
})

interface Settings {
  enabled: boolean
  approvalMode: ApprovalMode
  model: ChatModel
  effort: ChatEffort
  instructions: string
  mcpServers: ReadonlyArray<string>
  mcpReads: ReadonlyArray<string>
  mcpTools: ReadonlyArray<AllowedTool>
}

const DEFAULTS: Settings = { enabled: true, approvalMode: "ask", model: DEFAULT_MODEL, effort: DEFAULT_EFFORT, instructions: "", mcpServers: [], mcpReads: [], mcpTools: [] }

/** A saved value its command's schema accepts, or none: the same limits as the panel's. */
const savedInstructions = (text: unknown) => {
  const command = parseChatCommand({ kind: "setInstructions", text })
  return command?.kind === "setInstructions" ? command.text : DEFAULTS.instructions
}
const savedServers = (names: unknown, reads: unknown): ServerChoice => {
  const command = parseChatCommand({ kind: "setMcpServers", names, reads: [] })
  if (command?.kind !== "setMcpServers") return { names: DEFAULTS.mcpServers, reads: DEFAULTS.mcpReads }
  const withReads = parseChatCommand({ kind: "setMcpServers", names, reads })
  return { names: command.names, reads: withReads?.kind === "setMcpServers" ? withReads.reads.filter((n) => command.names.includes(n)) : [] }
}

/** The saved tools `allowMcpTool` would accept, of servers in `names`, each once, up to the most. */
const savedTools = (tools: unknown, names: ReadonlyArray<string>): ReadonlyArray<AllowedTool> => {
  if (!Array.isArray(tools)) return DEFAULTS.mcpTools
  const kept = tools.reduce<ReadonlyArray<AllowedTool>>((list, item: unknown) => {
    const command = parseChatCommand({ kind: "allowMcpTool", server: isRecord(item) ? item.server : null, tool: isRecord(item) ? item.tool : null, on: true })
    return command?.kind === "allowMcpTool" ? withTool(list, names, command) : list
  }, [])
  return kept.slice(0, MAX_ALLOWED_TOOLS)
}

/**
 * On unless chat.json says `"enabled": false`, and the default approval mode, model and effort unless it names ones
 * chat knows; so for a file that's missing or unreadable.
 */
const settingsIn = (text: string | null): Settings => {
  try {
    const parsed: unknown = JSON.parse(text ?? "{}")
    const saved = isRecord(parsed) ? parsed : undefined
    const servers = savedServers(saved?.mcpServers, saved?.mcpReads)
    return {
      enabled: saved?.enabled !== false,
      approvalMode: isApprovalMode(saved?.approvalMode) ? saved.approvalMode : DEFAULTS.approvalMode,
      model: isChatModel(saved?.model) ? saved.model : DEFAULT_MODEL,
      effort: isChatEffort(saved?.effort) ? saved.effort : DEFAULT_EFFORT,
      instructions: savedInstructions(saved?.instructions),
      mcpServers: servers.names,
      mcpReads: servers.reads,
      mcpTools: savedTools(saved?.mcpTools, servers.names),
    }
  } catch {
    return DEFAULTS
  }
}

export class ChatHost {
  readonly #options: ChatHostOptions
  #enabled: boolean
  #approvalMode: ApprovalMode
  /** The mode picked last: ahead of `#approvalMode` only while `full` waits for its dialog. */
  #pickedMode: ApprovalMode
  #model: ChatModel
  #effort: ChatEffort
  #instructions: string
  #mcpServers: ReadonlyArray<string>
  #mcpReads: ReadonlyArray<string>
  #mcpTools: ReadonlyArray<AllowedTool>
  /** Changes that may ask go one at a time (server switches, tools, Full access): each applies to what the one before left. */
  #serversChanging: Promise<void> = Promise.resolve()
  #state: ChatState
  /** Strictly increasing stamp on every emitted event; snapshots carry the seq they were taken at. */
  #seq = 0
  #child: ChatChild | null = null
  /** The child has printed an event: an exit before that is a start that failed. */
  #heard = false
  /** A send the child hasn't answered yet: an exit now cut it off. */
  #sendPending = false
  /** The thread a new child was told to open (the one on screen), until it opens or fails. */
  #resuming: string | null = null
  /** The files pages attached, by id: a send names them, and Try again names them again. */
  readonly #attached = new Map<string, AttachedFile>()

  constructor(options: ChatHostOptions) {
    this.#options = options
    const saved = settingsIn(options.settings.read())
    this.#enabled = saved.enabled
    this.#approvalMode = saved.approvalMode
    this.#pickedMode = saved.approvalMode
    this.#model = saved.model
    this.#effort = saved.effort
    this.#instructions = saved.instructions
    this.#mcpServers = saved.mcpServers
    this.#mcpReads = saved.mcpReads
    this.#mcpTools = saved.mcpTools
    this.#state = this.#initial()
  }

  /** What a reloaded page starts from. */
  get state(): ChatState {
    return this.#state
  }

  /** What a reloaded page starts from, stamped with the event sequence number it includes. */
  get snapshot(): ChatSnapshot {
    return { seq: this.#seq, state: this.#state }
  }

  /** Settles when the changes sent so far that may ask (servers, tools, Full access) have, each after its dialog. */
  get serversSettled(): Promise<void> {
    return this.#serversChanging
  }

  /**
   * A file the page pasted, dropped or picked (`chat.attach`), saved now: what the page shows of it, and the id its
   * send names it by. Null when it isn't a file the chat takes, or it couldn't be saved.
   */
  attach(input: unknown): (ChatFileInfo & { readonly id: string }) | null {
    const file = parseChatAttach(input)
    if (file === null || this.#options.files === undefined) return null
    try {
      const saved = this.#options.files.save(file)
      this.#attached.set(saved.id, saved)
      return { id: saved.id, name: saved.name, type: saved.type, size: saved.size }
    } catch {
      return null
    }
  }

  /** A page's send with the files it names as they were saved; files it named itself (`attached`) are dropped. */
  #withFiles(command: Extract<ChatCommand, { kind: "send" }>): Extract<ChatCommand, { kind: "send" }> {
    const { files, attached: _dropped, ...rest } = command
    const saved = (files ?? []).flatMap((id) => this.#attached.get(id) ?? [])
    return saved.length === 0 ? rest : { ...rest, attached: saved }
  }

  /** A command from the board, already checked by `parseChatCommand`; a change that asks settles after its dialog. */
  command(command: ChatCommand): void {
    if (command.kind === "setEnabled") return this.#setEnabled(command.on)
    if (command.kind === "setApprovalMode") return this.#setApprovalMode(command.mode)
    if (command.kind === "setModel") return this.#setModel(command.model, command.effort)
    if (command.kind === "setInstructions") return this.#setInstructions(command.text)
    if (command.kind === "switchMcpServer") return this.#switchMcpServer(command)
    if (command.kind === "allowMcpTool") return this.#allowMcpTool(command)
    // ChatHost's own to the child: a page's would skip the dialog.
    if (command.kind === "setMcpServers") return
    if (!this.#enabled) return this.#emit(OFF)
    const fresh = this.#child === null
    const child = this.#ensure()
    if (!child || (fresh && command.kind === "status")) return
    child.write(ndjson(command.kind === "send" ? this.#withFiles(command) : command))
    if (command.kind === "send") this.#sendPending = true
  }

  /**
   * The window closed with a card open or a reply running: the turn stops, so an open card closes (the model reads it
   * as closed), no write queued behind it opens a card with no window, and in auto no write runs unseen.
   */
  windowClosed(): void {
    if (this.#state.openCard || this.#state.running) this.#child?.write(ndjson({ kind: "stop" }))
  }

  /** An open card: the child is told to stop, which closes it (the model reads it as closed), and the panel shows it closed. */
  #closeCard(): void {
    const card = this.#state.openCard
    if (!card) return
    this.#child?.write(ndjson({ kind: "stop" }))
    this.#emit({ kind: "approvalResolved", requestId: card.requestId, outcome: "closed", kept: 0 })
  }

  /** Quitting, or a board switch: the child stops. A switch also forgets the old board's chat; the next command starts a child for the new one. */
  stop(why: "quit" | "board"): void {
    this.#halt()
    if (why === "board") this.#emit({ kind: "snapshot", state: this.#initial() })
    else if (this.#enabled) this.#emit(this.#stopped())
  }

  #initial(): ChatState {
    const initial = {
      ...initialChatState,
      approvalMode: this.#approvalMode,
      model: this.#model,
      effort: this.#effort,
      instructions: this.#instructions,
      mcpServers: this.#mcpServers,
      mcpReads: this.#mcpReads,
      mcpTools: this.#mcpTools,
    }
    return this.#enabled ? initial : applyChatEvent(initial, OFF)
  }

  #stopped(detail: string | null = null): ChatEvent {
    return { kind: "status", status: "stopped", detail, claude: this.#state.status.claude }
  }

  /** The conversation gone from the screen; the threads and status stay. */
  #cleared(): ChatState {
    return { ...this.#state, sessionId: null, mode: "live", items: [], running: false, openCard: null, error: null }
  }

  #emit(event: ChatEvent): void {
    this.#state = applyChatEvent(this.#state, event)
    this.#options.emit(event, ++this.#seq)
  }

  /** Not saved, a setting still holds until the app quits. */
  #save(): void {
    try {
      this.#options.settings.write(
        JSON.stringify({
          enabled: this.#enabled,
          approvalMode: this.#approvalMode,
          model: this.#model,
          effort: this.#effort,
          instructions: this.#instructions,
          mcpServers: this.#mcpServers,
          mcpReads: this.#mcpReads,
          mcpTools: this.#mcpTools,
        }),
      )
    } catch {
      // Not saved, the setting still holds until the app quits.
    }
  }

  /**
   * Ask and Auto apply at once. Turning Full access on waits for the desktop's dialog (CEL-257), in turn with the
   * server switches, so each dialog says what is true when it opens. The mode picked last wins: a Turn On after another
   * mode was picked changes nothing, and Full access picked again while its dialog is open is answered by that dialog. A
   * cancel says the mode as it stands.
   */
  #setApprovalMode(mode: ApprovalMode): void {
    this.#pickedMode = mode
    if (mode !== "full" || this.#approvalMode === "full") return this.#applyApprovalMode(mode)
    const waits = () => this.#pickedMode === "full" && this.#approvalMode !== "full"
    this.#queueServers(async () => {
      if (!waits()) return
      const on = await this.#options.confirm(fullAccessQuestion(this.#mcpServers)).catch(() => false)
      if (!waits()) return
      if (on) return this.#applyApprovalMode("full")
      this.#pickedMode = this.#approvalMode
      this.#emit({ kind: "approvalModeChanged", mode: this.#approvalMode })
    })
  }

  /** Saved and shown here, whether or not a child runs; a running one hears it, a new one hears it at start. */
  #applyApprovalMode(mode: ApprovalMode): void {
    this.#approvalMode = mode
    this.#save()
    this.#emit({ kind: "approvalModeChanged", mode })
    this.#child?.write(ndjson({ kind: "setApprovalMode", mode }))
  }

  /** Like the approval mode: saved and shown here; a running child uses it from the next message, a new one from its first. */
  #setModel(model: ChatModel, effort: ChatEffort): void {
    this.#model = model
    this.#effort = effort
    this.#save()
    this.#emit({ kind: "modelChanged", model, effort })
    this.#child?.write(ndjson({ kind: "setModel", model, effort }))
  }

  /** Like the model: saved and shown here; claude gets them from the next message, which starts a new query. */
  #setInstructions(text: string): void {
    this.#instructions = text
    this.#save()
    this.#emit({ kind: "instructionsChanged", text })
    this.#child?.write(ndjson({ kind: "setInstructions", text }))
  }

  /**
   * One switch, applied to the servers as they stand when its turn comes. One that widens what chat may do waits for
   * the desktop's dialog; a cancel, or one past the most servers, says the servers as they stand, so the panel's switch
   * goes back. Every switch is answered with one `mcpServersChanged`.
   */
  #switchMcpServer(change: ServerSwitch): void {
    this.#queueServers(async () => {
      const before = { names: this.#mcpServers, reads: this.#mcpReads }
      const after = withSwitch(before, change)
      const question = serverQuestion(before, after, this.#approvalMode === "full")
      const refused = after.names.length > MAX_MCP_SERVERS || (question !== null && !(await this.#options.confirm(question).catch(() => false)))
      if (refused) return this.#emit({ kind: "mcpServersChanged", names: this.#mcpServers, reads: this.#mcpReads })
      // A server switched off takes its tools always allowed with it.
      const tools = toolsOf(this.#mcpTools, after.names)
      const toolsChanged = tools.length !== this.#mcpTools.length
      this.#mcpServers = after.names
      this.#mcpReads = after.reads
      this.#mcpTools = tools
      this.#save()
      this.#emit({ kind: "mcpServersChanged", ...after })
      if (toolsChanged) this.#emit({ kind: "mcpToolsChanged", tools })
      this.#child?.write(ndjson(this.#serversCommand(toolsChanged)))
    })
  }

  /**
   * One tool always allowed or taken off (CEL-253), in turn with the server switches. Allowing one waits for the
   * desktop's dialog; a tool of a server not switched on, a cancel, or one past the most says the tools as they stand.
   * Every change is answered with one `mcpToolsChanged`.
   */
  #allowMcpTool(change: ToolSwitch): void {
    this.#queueServers(async () => {
      const tools = withTool(this.#mcpTools, this.#mcpServers, change)
      const widens = change.on && !isAllowed(this.#mcpTools, change.server, change.tool) && isAllowed(tools, change.server, change.tool)
      const refused =
        tools.length > MAX_ALLOWED_TOOLS || (change.on && !widens) || (widens && !(await this.#options.confirm(toolQuestion(change.server, change.tool)).catch(() => false)))
      if (refused) return this.#emit({ kind: "mcpToolsChanged", tools: this.#mcpTools })
      this.#mcpTools = tools
      this.#save()
      this.#emit({ kind: "mcpToolsChanged", tools })
      this.#child?.write(ndjson(this.#serversCommand(true)))
    })
  }

  /** The servers as they stand, for the child: the tools only when there are some, or `toolsChanged` says they went. */
  #serversCommand(toolsChanged = false): ChatCommand {
    const tools = this.#mcpTools.length > 0 || toolsChanged ? { tools: this.#mcpTools } : {}
    return { kind: "setMcpServers", names: this.#mcpServers, reads: this.#mcpReads, ...tools }
  }

  /** Changes that may ask go one at a time; one that throws (the window gone mid-emit) doesn't stop the ones after it. */
  #queueServers(apply: () => Promise<void>): void {
    this.#serversChanging = this.#serversChanging.then(apply).catch(() => {})
  }

  #setEnabled(on: boolean): void {
    this.#enabled = on
    this.#save()
    if (on) return this.command({ kind: "status" })
    this.#halt()
    this.#emit(OFF)
  }

  /** The child, started (hearing `status` first) when there's none. */
  #ensure(): ChatChild | null {
    if (this.#child) return this.#child
    let child: ChatChild | null = null
    // A child that was stopped or replaced may still print or exit: only the current one counts.
    const started = this.#options.start({
      line: (text) => {
        if (child !== null && child === this.#child) this.#line(text)
      },
      exit: (code, problem) => {
        if (child !== null && child === this.#child) this.#exited(code, problem)
      },
    })
    if (typeof started === "string") {
      this.#emit({ kind: "status", status: "cannot-start", detail: started, claude: null })
      return null
    }
    child = started
    this.#child = started
    this.#heard = false
    this.#sendPending = false
    this.#resuming = null
    started.write(ndjson({ kind: "status" }))
    // A child starts in ask mode.
    if (this.#approvalMode !== "ask") started.write(ndjson({ kind: "setApprovalMode", mode: this.#approvalMode }))
    // And on the default model and effort.
    if (this.#model !== DEFAULT_MODEL || this.#effort !== DEFAULT_EFFORT) {
      started.write(ndjson({ kind: "setModel", model: this.#model, effort: this.#effort }))
    }
    // With no servers and no instructions of its own.
    if (this.#mcpServers.length > 0) started.write(ndjson(this.#serversCommand()))
    if (this.#instructions !== "") started.write(ndjson({ kind: "setInstructions", text: this.#instructions }))
    // A new child starts a new session: the thread on screen is resumed, so claude has what the screen shows.
    const { sessionId, items } = this.#state
    if (sessionId !== null && items.length > 0) {
      this.#resuming = sessionId
      started.write(ndjson({ kind: "openThread", sessionId }))
    } else if (sessionId !== null) {
      this.#emit({ kind: "snapshot", state: this.#cleared() })
    }
    return started
  }

  #line(text: string): void {
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      return
    }
    const event = parseChatEvent(value)
    // A snapshot is ChatHost's own, to a reloaded page; so are the settings, said when they changed.
    if (
      event === null ||
      event.kind === "snapshot" ||
      event.kind === "approvalModeChanged" ||
      event.kind === "modelChanged" ||
      event.kind === "instructionsChanged" ||
      event.kind === "mcpServersChanged" ||
      event.kind === "mcpToolsChanged"
    ) return
    this.#heard = true
    if (this.#resuming !== null && (event.kind === "threadOpened" || event.kind === "error")) {
      this.#resuming = null
      // The thread can't be opened again: rather than a conversation claude no longer has, none.
      if (event.kind === "error") return this.#emit({ kind: "snapshot", state: this.#cleared() })
    }
    // A send is answered by its message, or turned down (an error, claude not ready).
    if (event.kind === "userMessage" || event.kind === "error" || (event.kind === "status" && event.status !== "ready")) this.#sendPending = false
    this.#emit(event)
  }

  #exited(code: number | null, problem: string | null): void {
    this.#child = null
    this.#resuming = null
    if (this.#state.running || this.#sendPending) {
      this.#sendPending = false
      const why = problem === null ? "" : ` (${problem})`
      return this.#emit({ kind: "error", error: "child-exited", message: `Cello chat stopped before it finished replying${why}. Send your message again.`, resetsAt: null })
    }
    if (!this.#heard && code !== 0) {
      return this.#emit({ kind: "status", status: "cannot-start", detail: problem ?? `cello chat serve exited with code ${code}.`, claude: null })
    }
    this.#emit(this.#stopped(code === 0 ? null : problem))
  }

  /** Stops the child: stdin closed, then its pid killed if it's still running. */
  #halt(): void {
    const child = this.#child
    if (!child) return
    // A stop before stdin closes: the card it waits on closes and its call is refused, whatever the child does next.
    this.#closeCard()
    this.#child = null
    this.#sendPending = false
    this.#resuming = null
    child.end()
    setTimeout(() => child.kill(), STOP_GRACE_MS).unref()
  }
}

/** An env-style `KEY=value`, or a run of 32 token characters (an API key, a hex or base64 secret). */
const SECRET_LINE = /\b[A-Z][A-Z0-9_]{2,}=\S|[A-Za-z0-9_+-]{32,}/

/** The child's stderr without the lines that look like a secret: what an exit's detail may show on the panel. */
export const scrubStderr = (stderr: string): string =>
  stderr.split("\n").filter((line) => !SECRET_LINE.test(line)).join("\n")

/**
 * Runs `<command> chat serve` with `env`. Its stderr is free text: it goes to `log`, and the last of it, scrubbed of
 * anything that looks like a secret, explains an exit.
 */
export const spawnServe = (
  command: string,
  env: Readonly<Record<string, string | undefined>>,
  handlers: ChildHandlers,
  log: (text: string) => void,
): ChatChild => {
  const child = spawn(command, ["chat", "serve"], { env, stdio: ["pipe", "pipe", "pipe"] })
  let stderr = ""
  let exited = false
  const exit = (code: number | null, problem: string | null) => {
    if (exited) return
    exited = true
    handlers.exit(code, problem)
  }
  readline.createInterface({ input: child.stdout }).on("line", (text) => handlers.line(text))
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    log(chunk)
    stderr = (stderr + chunk).slice(-2_000)
  })
  // A write after it exited fails with EPIPE; its exit already says what happened.
  child.stdin.on("error", () => {})
  child.on("error", (error) => exit(null, `Couldn't run ${command}: ${error.message}`))
  child.on("close", (code) => exit(code, scrubStderr(stderr).trim() || null))
  return {
    write: (line) => {
      if (child.stdin.writable) child.stdin.write(line)
    },
    end: () => child.stdin.end(),
    // After it exited, its pid may belong to another process.
    kill: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    },
  }
}

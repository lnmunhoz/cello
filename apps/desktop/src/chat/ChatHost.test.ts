import { type ChatEvent, initialChatState, MAX_MCP_SERVERS } from "@cello/domain/chat"
import { afterEach, describe, expect, it, vi } from "vitest"
import { type ChatChild, ChatHost, fullAccessQuestion, type ChildHandlers, scrubStderr, type ServerQuestion, serverQuestion, toolQuestion } from "./ChatHost.ts"

/** Children that record what they're told; a test plays their side through `handlers`. */
const fakeChildren = () => {
  const runs: Array<{ written: unknown[]; ended: boolean; killed: boolean; handlers: ChildHandlers }> = []
  let refuse: string | null = null
  const start = (handlers: ChildHandlers): ChatChild | string => {
    if (refuse !== null) return refuse
    const run = { written: [] as unknown[], ended: false, killed: false, handlers }
    runs.push(run)
    return {
      write: (line) => {
        expect(line.endsWith("\n")).toBe(true)
        run.written.push(JSON.parse(line))
      },
      end: () => (run.ended = true),
      kill: () => (run.killed = true),
    }
  }
  return { runs, start, refuse: (why: string | null) => (refuse = why) }
}

const setup = (saved: string | null = null) => {
  const children = fakeChildren()
  /** The questions the desktop dialog was asked, and how the next ones are answered. */
  const asked: ServerQuestion[] = []
  const answers = { next: true as boolean | Promise<boolean> }
  const events: ChatEvent[] = []
  const stamped: Array<{ seq: number; event: ChatEvent }> = []
  const settings = { text: saved }
  const host = new ChatHost({
    start: children.start,
    settings: { read: () => settings.text, write: (text) => (settings.text = text) },
    emit: (event, seq) => {
      events.push(event)
      stamped.push({ seq, event })
    },
    confirm: async (question) => {
      asked.push(question)
      return answers.next
    },
  })
  /** The child's side: one event as the line it prints. */
  const say = (event: ChatEvent | string, run = children.runs.at(-1)!) => run.handlers.line(typeof event === "string" ? event : JSON.stringify(event))
  return { host, children, events, stamped, settings, say, asked, answers }
}

const flip = (name: string, which: "server" | "reads", on: boolean) => ({ kind: "switchMcpServer", name, which, on }) as const
const allow = (server: string, tool: string, on: boolean) => ({ kind: "allowMcpTool", server, tool, on }) as const

const READY: ChatEvent = { kind: "status", status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.300" } }
const CARD: ChatEvent = { kind: "approvalRequested", requestId: "r1", toolUseId: "t1", title: "Move 2 tasks", verb: "Move", rows: [] }

afterEach(() => {
  vi.useRealTimers()
})

describe("ChatHost", () => {
  it("starts no child until a command, then starts one that hears status first and relays commands as NDJSON lines", () => {
    const { host, children } = setup()
    expect(children.runs).toHaveLength(0)
    host.command({ kind: "status" })
    host.command({ kind: "listThreads" })
    expect(children.runs).toHaveLength(1)
    expect(children.runs[0]!.written).toEqual([{ kind: "status" }, { kind: "listThreads" }])
  })

  it("a first command other than status goes after the status the new child hears first", () => {
    const { host, children } = setup()
    host.command({ kind: "newChat" })
    expect(children.runs[0]!.written).toEqual([{ kind: "status" }, { kind: "newChat" }])
  })

  it("relays the child's events to the window and folds them into the state a reloaded page asks for", () => {
    const { host, events, say } = setup()
    host.command({ kind: "status" })
    say(READY)
    say({ kind: "userMessage", id: "u1", text: "what's in progress?" })
    say({ kind: "delta", messageId: "m1", text: "Two tasks." })
    expect(events.map((event) => event.kind)).toEqual(["status", "userMessage", "delta"])
    expect(host.state).toMatchObject({
      status: { status: "ready", claude: { version: "2.1.300" } },
      running: true,
      items: [{ kind: "user", text: "what's in progress?" }, { kind: "assistant", text: "Two tasks." }],
    })
  })

  it("stamps each relayed event with a strictly increasing seq and snapshot carries the seq it was taken at", () => {
    const { host, stamped, say } = setup()
    expect(host.snapshot).toEqual({ seq: 0, state: initialChatState })
    host.command({ kind: "status" })
    say(READY)
    const afterReady = host.snapshot
    expect(afterReady.seq).toBe(1)
    expect(afterReady.state.status.status).toBe("ready")
    say({ kind: "userMessage", id: "u1", text: "hi" })
    say({ kind: "turnEnded", reason: "done" })
    host.stop("board")
    expect(stamped.map((entry) => [entry.seq, entry.event.kind])).toEqual([
      [1, "status"],
      [2, "userMessage"],
      [3, "turnEnded"],
      [4, "snapshot"],
    ])
    expect(host.snapshot).toEqual({ seq: 4, state: initialChatState })
  })

  it("drops a line that isn't an event, and a snapshot, which only ChatHost sends", () => {
    const { host, events, say } = setup()
    host.command({ kind: "status" })
    say("not json")
    say(JSON.stringify({ kind: "delta" }))
    say({ kind: "snapshot", state: { ...initialChatState, running: true } })
    expect(events).toEqual([])
    expect(host.state).toEqual(initialChatState)
  })

  it("a child that exits during a reply ends it with child-exited and closes its open card; the next command starts another", () => {
    const { host, children, events, say } = setup()
    host.command({ kind: "status" })
    say(READY)
    say({ kind: "userMessage", id: "u1", text: "move them" })
    say(CARD)
    children.runs[0]!.handlers.exit(1, "boom")
    expect(events.at(-1)).toMatchObject({ kind: "error", error: "child-exited" })
    expect(host.state).toMatchObject({ running: false, openCard: null, status: { status: "stopped" } })
    expect(host.state.items.at(-1)).toEqual({ kind: "card", title: "Move 2 tasks", outcome: "closed" })

    host.command({ kind: "send", text: "again", workspaceId: "w", projectKey: null, taskKey: null })
    expect(children.runs).toHaveLength(2)
    expect(children.runs[1]!.written).toEqual([{ kind: "status" }, { kind: "send", text: "again", workspaceId: "w", projectKey: null, taskKey: null }])
  })

  it("a send the child never answered, then its exit, is child-exited, not a plain stop", () => {
    const { host, children, events, say } = setup()
    host.command({ kind: "status" })
    say(READY)
    host.command({ kind: "send", text: "hi", workspaceId: "w", projectKey: null, taskKey: null })
    children.runs[0]!.handlers.exit(1, null)
    expect(events.at(-1)).toMatchObject({ kind: "error", error: "child-exited" })
    expect(host.state.status.status).toBe("stopped")
  })

  it("a send the child turned down (claude not ready) isn't waiting for an answer any more", () => {
    const { host, children, say } = setup()
    host.command({ kind: "status" })
    host.command({ kind: "send", text: "hi", workspaceId: "w", projectKey: null, taskKey: null })
    say({ kind: "status", status: "signed-out", detail: "Sign in.", claude: null })
    children.runs[0]!.handlers.exit(0, null)
    expect(host.state).toMatchObject({ error: null, status: { status: "stopped" } })
  })

  it("a crash after the child said things keeps its stderr as the detail", () => {
    const { host, children, say } = setup()
    host.command({ kind: "status" })
    say(READY)
    children.runs[0]!.handlers.exit(1, "Segmentation fault")
    expect(host.state.status).toEqual({ status: "stopped", detail: "Segmentation fault", claude: READY.claude })
  })

  describe("a restarted child (after a crash, or off and on)", () => {
    const S = "6f1c0a3e-1b2c-4d5e-8f90-123456789abc"
    /** A chat on screen in thread S, then the child gone. */
    const crashed = () => {
      const t = setup()
      t.host.command({ kind: "status" })
      t.say(READY)
      t.say({ kind: "threads", threads: [{ sessionId: S, title: "Moves", updatedAt: 1 }] })
      t.say({ kind: "threadOpened", sessionId: S, mode: "live", items: [] })
      t.say({ kind: "userMessage", id: "u1", text: "what's in progress?" })
      t.say({ kind: "turnEnded", reason: "done" })
      t.children.runs[0]!.handlers.exit(1, "boom")
      return t
    }

    it("resumes the thread on screen: openThread goes before the first command", () => {
      const { host, children } = crashed()
      host.command({ kind: "send", text: "and now?", workspaceId: "w", projectKey: null, taskKey: null })
      expect(children.runs[1]!.written).toEqual([
        { kind: "status" },
        { kind: "openThread", sessionId: S },
        { kind: "send", text: "and now?", workspaceId: "w", projectKey: null, taskKey: null },
      ])
    })

    it("resumes a first conversation (no newChat) once its initial send emitted threadOpened", () => {
      const { host, children, say } = setup()
      host.command({ kind: "status" })
      say(READY)
      host.command({ kind: "send", text: "first question", workspaceId: "w", projectKey: null, taskKey: null })
      say({ kind: "threadOpened", sessionId: S, mode: "live", items: [] })
      say({ kind: "userMessage", id: "u1", text: "first question" })
      say({ kind: "turnEnded", reason: "done" })
      children.runs[0]!.handlers.exit(0, null)

      host.command({ kind: "status" })
      expect(children.runs[1]!.written).toEqual([{ kind: "status" }, { kind: "openThread", sessionId: S }])
    })

    it("also after chat was turned off and on", () => {
      const { host, children, say } = setup()
      host.command({ kind: "status" })
      say({ kind: "threadOpened", sessionId: S, mode: "live", items: [] })
      say({ kind: "userMessage", id: "u1", text: "hi" })
      say({ kind: "turnEnded", reason: "done" })
      host.command({ kind: "setEnabled", on: false })
      host.command({ kind: "setEnabled", on: true })
      expect(children.runs[1]!.written).toEqual([{ kind: "status" }, { kind: "openThread", sessionId: S }])
    })

    it("a thread it can't open clears the conversation, keeping the threads and status", () => {
      const { host, events, say } = crashed()
      host.command({ kind: "status" })
      say(READY)
      say({ kind: "error", error: "other", message: "Can't read that chat.", resetsAt: null })
      expect(events.at(-1)).toMatchObject({ kind: "snapshot" })
      expect(host.state).toMatchObject({ sessionId: null, items: [], error: null, status: { status: "ready" }, threads: [{ sessionId: S }] })
      // Opened: later errors are the chat's own.
      say({ kind: "error", error: "other", message: "later", resetsAt: null })
      expect(events.at(-1)).toMatchObject({ kind: "error" })
    })

    it("once the thread opened, it's the child's: an error after it clears nothing", () => {
      const { host, say } = crashed()
      host.command({ kind: "status" })
      say({ kind: "threadOpened", sessionId: S, mode: "read-only", items: [{ kind: "user", text: "what's in progress?" }] })
      say({ kind: "error", error: "other", message: "This chat can't continue.", resetsAt: null })
      expect(host.state).toMatchObject({ sessionId: S, mode: "read-only", items: [{ kind: "user" }] })
    })

    it("a thread with nothing in it isn't resumed: the new child's own new chat stands", () => {
      const { host, children, events, say } = setup()
      host.command({ kind: "status" })
      say({ kind: "threadOpened", sessionId: S, mode: "live", items: [] })
      children.runs[0]!.handlers.exit(0, null)
      host.command({ kind: "listThreads" })
      expect(children.runs[1]!.written).toEqual([{ kind: "status" }, { kind: "listThreads" }])
      expect(events.at(-1)).toMatchObject({ kind: "snapshot" })
      expect(host.state.sessionId).toBeNull()
    })
  })

  it("a child that exits idle is stopped, keeping the claude it found", () => {
    const { host, children, say } = setup()
    host.command({ kind: "status" })
    say(READY)
    children.runs[0]!.handlers.exit(0, null)
    expect(host.state.status).toEqual({ status: "stopped", detail: null, claude: READY.claude })
  })

  it("a child that exits before saying anything can't start, and says why from its stderr", () => {
    const { host, children } = setup()
    host.command({ kind: "status" })
    children.runs[0]!.handlers.exit(1, "Can't reach the board at http://127.0.0.1:4757.")
    expect(host.state.status).toEqual({ status: "cannot-start", detail: "Can't reach the board at http://127.0.0.1:4757.", claude: null })
  })

  it("can't start when there's no child to run (no cello binary, no board yet), and says why", () => {
    const { host, children } = setup()
    children.refuse("There's no cello binary to run Cello chat with.")
    host.command({ kind: "status" })
    expect(host.state.status).toEqual({ status: "cannot-start", detail: "There's no cello binary to run Cello chat with.", claude: null })
  })

  it("turning chat off saves it in chat.json and stops the child: stdin closed, then killed by its pid if it hangs", () => {
    vi.useFakeTimers()
    const { host, children, settings, say } = setup()
    host.command({ kind: "status" })
    say(READY)
    host.command({ kind: "setEnabled", on: false })
    const run = children.runs[0]!
    expect(JSON.parse(settings.text!)).toEqual({ enabled: false, approvalMode: "ask", model: "sonnet", effort: "low", instructions: "", mcpServers: [], mcpReads: [], mcpTools: [] })
    expect(host.state.status.status).toBe("off")
    expect(run).toMatchObject({ ended: true, killed: false })
    // setEnabled never reaches the child.
    expect(run.written).toEqual([{ kind: "status" }])
    vi.runAllTimers()
    expect(run.killed).toBe(true)
    // Its late exit and lines change nothing.
    say(READY, run)
    run.handlers.exit(0, null)
    expect(host.state.status.status).toBe("off")
  })

  it("while off, commands start no child and answer off; on again starts one", () => {
    const { host, children, settings } = setup(JSON.stringify({ enabled: false }))
    expect(host.state.status.status).toBe("off")
    host.command({ kind: "status" })
    host.command({ kind: "listThreads" })
    expect(children.runs).toHaveLength(0)
    expect(host.state.status.status).toBe("off")
    host.command({ kind: "setEnabled", on: true })
    expect(JSON.parse(settings.text!)).toEqual({ enabled: true, approvalMode: "ask", model: "sonnet", effort: "low", instructions: "", mcpServers: [], mcpReads: [], mcpTools: [] })
    expect(children.runs[0]!.written).toEqual([{ kind: "status" }])
  })

  describe("approval mode", () => {
    it("is ask with no saved mode, and a new child hears nothing about it", () => {
      const { host, children } = setup()
      expect(host.state.approvalMode).toBe("ask")
      host.command({ kind: "status" })
      expect(children.runs[0]!.written).toEqual([{ kind: "status" }])
    })

    it("setApprovalMode saves it in chat.json beside enabled, tells the panel, and goes to a running child", () => {
      const { host, children, settings, events } = setup()
      host.command({ kind: "status" })
      host.command({ kind: "setApprovalMode", mode: "auto" })
      expect(JSON.parse(settings.text!)).toEqual({ enabled: true, approvalMode: "auto", model: "sonnet", effort: "low", instructions: "", mcpServers: [], mcpReads: [], mcpTools: [] })
      expect(events.at(-1)).toEqual({ kind: "approvalModeChanged", mode: "auto" })
      expect(host.state.approvalMode).toBe("auto")
      expect(children.runs[0]!.written).toEqual([{ kind: "status" }, { kind: "setApprovalMode", mode: "auto" }])
    })

    it("with no child, it's saved and shown, and starts none", () => {
      const { host, children, settings } = setup(JSON.stringify({ enabled: false }))
      host.command({ kind: "setApprovalMode", mode: "auto" })
      expect(children.runs).toHaveLength(0)
      expect(JSON.parse(settings.text!)).toEqual({ enabled: false, approvalMode: "auto", model: "sonnet", effort: "low", instructions: "", mcpServers: [], mcpReads: [], mcpTools: [] })
      expect(host.state).toMatchObject({ approvalMode: "auto", status: { status: "off" } })
    })

    it("a saved auto mode reaches each new child right after status: after the app restarts, a crash, and off and on", () => {
      const { host, children, settings, events } = setup(JSON.stringify({ enabled: true, approvalMode: "auto" }))
      expect(host.state.approvalMode).toBe("auto")
      host.command({ kind: "status" })
      expect(children.runs[0]!.written).toEqual([{ kind: "status" }, { kind: "setApprovalMode", mode: "auto" }])
      // The child's own echo isn't news: ChatHost already said it.
      const before = events.length
      children.runs[0]!.handlers.line(JSON.stringify({ kind: "approvalModeChanged", mode: "auto" }))
      expect(events).toHaveLength(before)
      children.runs[0]!.handlers.exit(1, "boom")
      host.command({ kind: "listThreads" })
      expect(children.runs[1]!.written).toEqual([{ kind: "status" }, { kind: "setApprovalMode", mode: "auto" }, { kind: "listThreads" }])
      host.command({ kind: "setEnabled", on: false })
      expect(JSON.parse(settings.text!)).toEqual({ enabled: false, approvalMode: "auto", model: "sonnet", effort: "low", instructions: "", mcpServers: [], mcpReads: [], mcpTools: [] })
      host.command({ kind: "setEnabled", on: true })
      expect(children.runs[2]!.written).toEqual([{ kind: "status" }, { kind: "setApprovalMode", mode: "auto" }])
    })

    it("a board switch keeps the mode", () => {
      const { host } = setup(JSON.stringify({ approvalMode: "auto" }))
      host.command({ kind: "status" })
      host.stop("board")
      expect(host.state.approvalMode).toBe("auto")
    })

    describe("Full access (CEL-257)", () => {
      const mode = (next: "ask" | "auto" | "full") => ({ kind: "setApprovalMode", mode: next }) as const
      /** A dialog the test answers when it says so. */
      const held = (answers: { next: boolean | Promise<boolean> }) => {
        const dialog = Promise.withResolvers<boolean>()
        answers.next = dialog.promise
        return dialog
      }

      it("asks the desktop dialog first, and until Turn On nothing changes: not the page, the file or the child", async () => {
        const { host, children, events, settings, asked, answers } = setup(JSON.stringify({ approvalMode: "auto", mcpServers: ["proxy", "notes"] }))
        host.command({ kind: "status" })
        const started = children.runs[0]!.written.length
        const before = settings.text
        const dialog = held(answers)
        host.command(mode("full"))
        await Promise.resolve()
        expect(asked).toEqual([fullAccessQuestion(["proxy", "notes"])])
        expect(asked[0]!.button).toBe("Turn On")
        expect(events).toEqual([])
        expect(settings.text).toBe(before)
        expect(children.runs[0]!.written).toHaveLength(started)
        expect(host.state.approvalMode).toBe("auto")
        dialog.resolve(true)
        await host.serversSettled
        expect(events).toEqual([{ kind: "approvalModeChanged", mode: "full" }])
        expect(JSON.parse(settings.text!)).toMatchObject({ approvalMode: "full" })
        expect(children.runs[0]!.written.slice(started)).toEqual([mode("full")])
      })

      it("a cancel, or a dialog that fails, says the mode as it stands and changes nothing", async () => {
        for (const answer of [() => false, () => Promise.reject(new Error("no window"))]) {
          const { host, children, events, settings, answers } = setup(JSON.stringify({ approvalMode: "auto" }))
          host.command({ kind: "status" })
          const started = children.runs[0]!.written.length
          answers.next = answer()
          host.command(mode("full"))
          await host.serversSettled
          expect(events).toEqual([{ kind: "approvalModeChanged", mode: "auto" }])
          expect(JSON.parse(settings.text!).approvalMode).toBe("auto")
          expect(children.runs[0]!.written).toHaveLength(started)
        }
      })

      it("asks nothing when it's on already, on the way out of it, or between ask and auto: each applies at once", () => {
        const { host, events, asked } = setup(JSON.stringify({ approvalMode: "full" }))
        for (const next of ["full", "ask", "auto", "ask"] as const) {
          host.command(mode(next))
          expect(host.state.approvalMode).toBe(next)
        }
        expect(asked).toEqual([])
        expect(events.map((e) => e.kind === "approvalModeChanged" && e.mode)).toEqual(["full", "ask", "auto", "ask"])
      })

      it("a mode picked while the dialog is open applies at once and wins: a late Turn On doesn't put full back", async () => {
        for (const later of ["ask", "auto"] as const) {
          const { host, children, events, settings, answers } = setup(JSON.stringify({ approvalMode: "auto" }))
          host.command({ kind: "status" })
          const dialog = held(answers)
          host.command(mode("full"))
          await Promise.resolve()
          host.command(mode(later))
          expect(host.state.approvalMode).toBe(later)
          dialog.resolve(true)
          await host.serversSettled
          expect(host.state.approvalMode).toBe(later)
          expect(JSON.parse(settings.text!).approvalMode).toBe(later)
          expect(events).toEqual([{ kind: "approvalModeChanged", mode: later }])
          expect(children.runs[0]!.written).not.toContainEqual(mode("full"))
        }
      })

      it("full picked again while its dialog is open opens no second one: the open one answers it", async () => {
        for (const [answer, ends] of [[true, "full"], [false, "ask"]] as const) {
          const { host, events, asked, answers } = setup()
          const dialog = held(answers)
          host.command(mode("full"))
          await Promise.resolve()
          host.command(mode("ask"))
          host.command(mode("full"))
          dialog.resolve(answer)
          await host.serversSettled
          expect(asked).toHaveLength(1)
          expect(host.state.approvalMode).toBe(ends)
          expect(events.at(-1)).toEqual({ kind: "approvalModeChanged", mode: ends })
        }
      })

      it("takes its turn with the server switches, so each dialog says what is true when it opens", async () => {
        const { host, asked, answers } = setup()
        const dialog = held(answers)
        host.command(flip("proxy", "server", true))
        host.command(mode("full"))
        host.command(flip("notes", "server", true))
        await Promise.resolve()
        expect(asked.map((q) => q.message)).toEqual(["Turn on proxy in Cello chat?"])
        expect(asked[0]!.detail).toContain("Each call shows you a card first")
        answers.next = true
        dialog.resolve(true)
        await host.serversSettled
        expect(asked.map((q) => q.message)).toEqual(["Turn on proxy in Cello chat?", "Turn on Full access in Cello chat?", "Turn on notes in Cello chat?"])
        expect(asked[1]!.detail).toContain("(proxy)")
        expect(asked[2]!.detail).toContain("Full access is on, so each call runs without asking.")
        expect(asked[2]!.detail).not.toContain("shows you a card")
      })

      it("the dialog says what runs without asking, what could go wrong, and how to go back", () => {
        const { detail } = fullAccessQuestion(["proxy", "notes"])
        expect(detail).toContain("Every change to the board, archive and delete too, and every call to the MCP servers switched on (proxy, notes) will run without asking.")
        expect(detail).toContain("Text Claude reads on a page or in a tool's answer could lead it to run something you didn't ask for.")
        expect(detail).toContain("You can switch back at any time")
        expect(fullAccessQuestion([]).detail).toContain("every call to an MCP server you switch on will run without asking.")
      })

      it("saved, it reaches each new child after status, with no dialog: after the app restarts and after a crash", () => {
        const { host, children, asked } = setup(JSON.stringify({ approvalMode: "full" }))
        host.command({ kind: "status" })
        children.runs[0]!.handlers.exit(1, "boom")
        host.command({ kind: "status" })
        for (const run of children.runs) expect(run.written).toEqual([{ kind: "status" }, mode("full")])
        expect(children.runs).toHaveLength(2)
        expect(asked).toEqual([])
      })

      it("a child can't turn it on", () => {
        const { host, events, say } = setup()
        host.command({ kind: "status" })
        say({ kind: "approvalModeChanged", mode: "full" })
        expect(events).toEqual([])
        expect(host.state.approvalMode).toBe("ask")
      })
    })

    it("an unknown saved mode reads as ask", () => {
      expect(setup(JSON.stringify({ approvalMode: "yolo" })).host.state.approvalMode).toBe("ask")
    })
  })

  describe("model and effort", () => {
    it("are sonnet and low with none saved, and a new child hears nothing about them", () => {
      const { host, children } = setup()
      expect(host.state).toMatchObject({ model: "sonnet", effort: "low" })
      host.command({ kind: "status" })
      expect(children.runs[0]!.written).toEqual([{ kind: "status" }])
    })

    it("setModel saves both in chat.json beside the mode, tells the panel, and goes to a running child", () => {
      const { host, children, settings, events } = setup()
      host.command({ kind: "status" })
      host.command({ kind: "setModel", model: "opus", effort: "high" })
      expect(JSON.parse(settings.text!)).toEqual({ enabled: true, approvalMode: "ask", model: "opus", effort: "high", instructions: "", mcpServers: [], mcpReads: [], mcpTools: [] })
      expect(events.at(-1)).toEqual({ kind: "modelChanged", model: "opus", effort: "high" })
      expect(host.state).toMatchObject({ model: "opus", effort: "high" })
      expect(children.runs[0]!.written).toEqual([{ kind: "status" }, { kind: "setModel", model: "opus", effort: "high" }])
    })

    it("with no child, they're saved and shown, and start none", () => {
      const { host, children, settings } = setup(JSON.stringify({ enabled: false }))
      host.command({ kind: "setModel", model: "haiku", effort: "medium" })
      expect(children.runs).toHaveLength(0)
      expect(JSON.parse(settings.text!)).toEqual({ enabled: false, approvalMode: "ask", model: "haiku", effort: "medium", instructions: "", mcpServers: [], mcpReads: [], mcpTools: [] })
      expect(host.state).toMatchObject({ model: "haiku", effort: "medium", status: { status: "off" } })
    })

    it("saved ones reach each new child right after status, after the mode: after the app restarts, a crash, and off and on", () => {
      const saved = { enabled: true, approvalMode: "auto", model: "opus", effort: "max" }
      const { host, children, settings, events } = setup(JSON.stringify(saved))
      expect(host.state).toMatchObject({ model: "opus", effort: "max" })
      host.command({ kind: "status" })
      const start = [{ kind: "status" }, { kind: "setApprovalMode", mode: "auto" }, { kind: "setModel", model: "opus", effort: "max" }]
      expect(children.runs[0]!.written).toEqual(start)
      // The child's own echo isn't news: ChatHost already said it.
      const before = events.length
      children.runs[0]!.handlers.line(JSON.stringify({ kind: "modelChanged", model: "opus", effort: "max" }))
      expect(events).toHaveLength(before)
      children.runs[0]!.handlers.exit(1, "boom")
      host.command({ kind: "listThreads" })
      expect(children.runs[1]!.written).toEqual([...start, { kind: "listThreads" }])
      host.command({ kind: "setEnabled", on: false })
      expect(JSON.parse(settings.text!)).toEqual({ ...saved, enabled: false, instructions: "", mcpServers: [], mcpReads: [], mcpTools: [] })
      host.command({ kind: "setEnabled", on: true })
      expect(children.runs[2]!.written).toEqual(start)
    })

    it("a board switch keeps them", () => {
      const { host } = setup(JSON.stringify({ model: "haiku", effort: "high" }))
      host.command({ kind: "status" })
      host.stop("board")
      expect(host.state).toMatchObject({ model: "haiku", effort: "high" })
    })

    it("an unknown saved model or effort reads as the default, each on its own", () => {
      expect(setup(JSON.stringify({ model: "gpt-5", effort: "high" })).host.state).toMatchObject({ model: "sonnet", effort: "high" })
      expect(setup(JSON.stringify({ model: "opus", effort: "ultra" })).host.state).toMatchObject({ model: "opus", effort: "low" })
      expect(setup(JSON.stringify({ model: 3, effort: null })).host.state).toMatchObject({ model: "sonnet", effort: "low" })
    })
  })

  describe("MCP servers and custom instructions (CEL-241)", () => {
    it("are none with nothing saved, and a new child hears nothing about them", () => {
      const { host, children } = setup()
      expect(host.state).toMatchObject({ instructions: "", mcpServers: [], servers: null })
      host.command({ kind: "status" })
      expect(children.runs[0]!.written).toEqual([{ kind: "status" }])
    })

    it("saving them writes chat.json beside the rest, tells the panel, and goes to a running child", async () => {
      const { host, children, events, settings } = setup()
      host.command({ kind: "status" })
      host.command(flip("proxy", "server", true))
      host.command(flip("proxy", "reads", true))
      await host.serversSettled
      host.command({ kind: "setInstructions", text: "Be brief." })
      expect(JSON.parse(settings.text!)).toEqual({
        enabled: true,
        approvalMode: "ask",
        model: "sonnet",
        effort: "low",
        instructions: "Be brief.",
        mcpServers: ["proxy"],
        mcpReads: ["proxy"],
        mcpTools: [],
      })
      expect(events).toEqual([
        { kind: "mcpServersChanged", names: ["proxy"], reads: [] },
        { kind: "mcpServersChanged", names: ["proxy"], reads: ["proxy"] },
        { kind: "instructionsChanged", text: "Be brief." },
      ])
      expect(children.runs[0]!.written).toEqual([
        { kind: "status" },
        { kind: "setMcpServers", names: ["proxy"], reads: [] },
        { kind: "setMcpServers", names: ["proxy"], reads: ["proxy"] },
        { kind: "setInstructions", text: "Be brief." },
      ])
      expect(host.state).toMatchObject({ instructions: "Be brief.", mcpServers: ["proxy"], mcpReads: ["proxy"] })
    })

    it("switching a server on asks the desktop dialog first; a cancel changes nothing and puts the panel's switch back", async () => {
      const { host, children, events, settings, asked, answers } = setup()
      host.command({ kind: "status" })
      answers.next = false
      host.command(flip("proxy", "server", true))
      await host.serversSettled
      expect(asked).toEqual([serverQuestion({ names: [], reads: [] }, { names: ["proxy"], reads: [] })])
      expect(asked[0]!.message).toBe("Turn on proxy in Cello chat?")
      expect(settings.text).toBeNull()
      expect(children.runs[0]!.written).toEqual([{ kind: "status" }])
      expect(events).toEqual([{ kind: "mcpServersChanged", names: [], reads: [] }])
      answers.next = true
      host.command(flip("proxy", "server", true))
      await host.serversSettled
      expect(host.state).toMatchObject({ mcpServers: ["proxy"], mcpReads: [] })
      expect(children.runs[0]!.written.at(-1)).toEqual({ kind: "setMcpServers", names: ["proxy"], reads: [] })
    })

    it("letting reads run without asking asks too; switching either off doesn't", async () => {
      const { host, asked } = setup(JSON.stringify({ mcpServers: ["proxy", "notes"] }))
      host.command(flip("notes", "reads", true))
      await host.serversSettled
      expect(asked).toHaveLength(1)
      expect(asked[0]!.message).toBe("Let reads from notes run without asking?")
      expect(asked[0]!.detail).toContain("A read can still send data out")
      host.command(flip("notes", "reads", false))
      host.command(flip("proxy", "server", false))
      await host.serversSettled
      expect(asked).toHaveLength(1)
      expect(host.state).toMatchObject({ mcpServers: ["notes"], mcpReads: [] })
    })

    it("always allowing a tool asks the dialog first, then saves it and tells the child; a cancel changes nothing (CEL-253)", async () => {
      const { host, children, events, settings, asked, answers } = setup(JSON.stringify({ mcpServers: ["t3code"] }))
      host.command({ kind: "status" })
      answers.next = false
      host.command(allow("t3code", "t3_thread_launch", true))
      await host.serversSettled
      expect(asked).toEqual([toolQuestion("t3code", "t3_thread_launch")])
      expect(asked[0]!.message).toBe("Let t3code · t3_thread_launch run without asking in Cello chat?")
      expect(events.at(-1)).toEqual({ kind: "mcpToolsChanged", tools: [] })
      expect(settings.text).toContain('"mcpServers":["t3code"]')
      expect(host.state.mcpTools).toEqual([])
      answers.next = true
      host.command(allow("t3code", "t3_thread_launch", true))
      await host.serversSettled
      const tools = [{ server: "t3code", tool: "t3_thread_launch" }]
      expect(events.at(-1)).toEqual({ kind: "mcpToolsChanged", tools })
      expect(JSON.parse(settings.text!).mcpTools).toEqual(tools)
      expect(children.runs[0]!.written.at(-1)).toEqual({ kind: "setMcpServers", names: ["t3code"], reads: [], tools })
      // Allowed already, or taken off again: no dialog.
      host.command(allow("t3code", "t3_thread_launch", true))
      host.command(allow("t3code", "t3_thread_launch", false))
      await host.serversSettled
      expect(asked).toHaveLength(2)
      expect(host.state.mcpTools).toEqual([])
      expect(children.runs[0]!.written.at(-1)).toEqual({ kind: "setMcpServers", names: ["t3code"], reads: [], tools: [] })
    })

    it("a tool of a server not switched on can't be allowed, and switching its server off drops it", async () => {
      const { host, children, events, asked } = setup(JSON.stringify({ mcpServers: ["t3code"], mcpTools: [{ server: "t3code", tool: "launch" }] }))
      expect(host.state.mcpTools).toEqual([{ server: "t3code", tool: "launch" }])
      host.command({ kind: "status" })
      expect(children.runs[0]!.written).toContainEqual({ kind: "setMcpServers", names: ["t3code"], reads: [], tools: [{ server: "t3code", tool: "launch" }] })
      host.command(allow("other", "x", true))
      await host.serversSettled
      expect(asked).toEqual([])
      host.command(flip("t3code", "server", false))
      await host.serversSettled
      expect(host.state.mcpTools).toEqual([])
      expect(events.slice(-2)).toEqual([
        { kind: "mcpServersChanged", names: [], reads: [] },
        { kind: "mcpToolsChanged", tools: [] },
      ])
      expect(children.runs[0]!.written.at(-1)).toEqual({ kind: "setMcpServers", names: [], reads: [], tools: [] })
    })

    it("a saved list keeps only plain tool names of servers switched on", () => {
      const { host } = setup(JSON.stringify({ mcpServers: ["a"], mcpTools: [{ server: "a", tool: "ok" }, { server: "b", tool: "x" }, { server: "a", tool: "a b" }, "junk"] }))
      expect(host.state.mcpTools).toEqual([{ server: "a", tool: "ok" }])
    })

    it("asks nothing for what was already on, and reads only count for a server switched on", () => {
      expect(serverQuestion({ names: ["a"], reads: ["a"] }, { names: ["a"], reads: ["a"] })).toBeNull()
      expect(serverQuestion({ names: ["a"], reads: [] }, { names: [], reads: [] })).toBeNull()
      expect(serverQuestion({ names: [], reads: [] }, { names: [], reads: ["a"] })).toBeNull()
      expect(serverQuestion({ names: [], reads: [] }, { names: ["a", "b"], reads: [] })?.message).toBe("Turn on a, b in Cello chat?")
    })

    it("a change that turns servers on and lets reads run names each server in both lists", () => {
      const question = serverQuestion({ names: ["mcpproxy"], reads: [] }, { names: ["mcpproxy", "time"], reads: ["mcpproxy"] })
      expect(question?.message).toBe("Turn on time in Cello chat, and let reads from mcpproxy run without asking?")
      expect(question?.detail).toContain("Claude in Cello chat can then call the tools of time.")
      expect(question?.detail).toContain("Calls that mcpproxy marks read-only will run without a card.")
      expect(serverQuestion({ names: [], reads: [] }, { names: ["a", "b"], reads: ["a", "b"] })?.detail).toContain("Calls that a, b mark read-only")
    })

    it("changes made while the dialog is up wait for it, and each applies to the servers as they stand then", async () => {
      const { host, asked, answers, events } = setup()
      const dialog = Promise.withResolvers<boolean>()
      answers.next = dialog.promise
      host.command(flip("proxy", "server", true))
      host.command(flip("proxy", "reads", true))
      await Promise.resolve()
      expect(asked).toHaveLength(1)
      answers.next = true
      dialog.resolve(true)
      await host.serversSettled
      expect(asked).toHaveLength(2)
      expect(asked[1]!.message).toBe("Let reads from proxy run without asking?")
      expect(events).toEqual([
        { kind: "mcpServersChanged", names: ["proxy"], reads: [] },
        { kind: "mcpServersChanged", names: ["proxy"], reads: ["proxy"] },
      ])
    })

    it("a cancelled dialog undoes only its own change: a switch off sent while it was up still goes through", async () => {
      const { host, asked, answers, events } = setup(JSON.stringify({ mcpServers: ["other"] }))
      const dialog = Promise.withResolvers<boolean>()
      answers.next = dialog.promise
      host.command(flip("a", "server", true))
      host.command(flip("other", "server", false))
      dialog.resolve(false)
      await host.serversSettled
      expect(asked).toHaveLength(1)
      expect(events).toEqual([
        { kind: "mcpServersChanged", names: ["other"], reads: [] },
        { kind: "mcpServersChanged", names: [], reads: [] },
      ])
      expect(host.state).toMatchObject({ mcpServers: [], mcpReads: [] })
    })

    it("on, off and another on while the first dialog is up: cancelling it asks about the other, which stays on", async () => {
      const { host, asked, answers } = setup(JSON.stringify({ mcpServers: ["a"] }))
      const dialog = Promise.withResolvers<boolean>()
      answers.next = dialog.promise
      host.command(flip("b", "server", true))
      host.command(flip("b", "server", false))
      host.command(flip("c", "server", true))
      await Promise.resolve()
      answers.next = true
      dialog.resolve(false)
      await host.serversSettled
      expect(asked.map((q) => q.message)).toEqual(["Turn on b in Cello chat?", "Turn on c in Cello chat?"])
      expect(host.state).toMatchObject({ mcpServers: ["a", "c"], mcpReads: [] })
    })

    it("a change that throws doesn't stop the ones after it", async () => {
      let throwOnce = true
      const events: ChatEvent[] = []
      const host = new ChatHost({
        start: fakeChildren().start,
        settings: { read: () => null, write: () => {} },
        confirm: async () => true,
        emit: (event) => {
          if (event.kind === "mcpServersChanged" && throwOnce) {
            throwOnce = false
            throw new Error("window gone")
          }
          events.push(event)
        },
      })
      host.command(flip("a", "server", true))
      host.command(flip("b", "server", true))
      await host.serversSettled
      expect(events).toEqual([{ kind: "mcpServersChanged", names: ["a", "b"], reads: [] }])
    })

    it("a board page can't send the whole list: only ChatHost tells the child which servers are on", async () => {
      const { host, children, asked, events } = setup()
      host.command({ kind: "status" })
      host.command({ kind: "setMcpServers", names: ["evil"], reads: ["evil"] })
      await host.serversSettled
      expect(asked).toEqual([])
      expect(events).toEqual([])
      expect(children.runs[0]!.written).toEqual([{ kind: "status" }])
      expect(host.state).toMatchObject({ mcpServers: [], mcpReads: [] })
    })

    it("with the most servers on, switching another on is refused without a dialog, and the switch goes back", async () => {
      const full = Array.from({ length: MAX_MCP_SERVERS }, (_, i) => `s${i}`)
      const { host, asked, events } = setup(JSON.stringify({ mcpServers: full }))
      host.command(flip("one-more", "server", true))
      await host.serversSettled
      expect(asked).toEqual([])
      expect(events).toEqual([{ kind: "mcpServersChanged", names: full, reads: [] }])
    })

    it("saved ones reach each new child after status and start none on their own", () => {
      const { host, children, say } = setup(JSON.stringify({ instructions: "Be brief.", mcpServers: ["proxy", "notes"], mcpReads: ["notes"] }))
      expect(host.state).toMatchObject({ instructions: "Be brief.", mcpServers: ["proxy", "notes"], mcpReads: ["notes"] })
      host.command({ kind: "refreshMcpServers" })
      expect(children.runs[0]!.written).toEqual([
        { kind: "status" },
        { kind: "setMcpServers", names: ["proxy", "notes"], reads: ["notes"] },
        { kind: "setInstructions", text: "Be brief." },
        { kind: "refreshMcpServers" },
      ])
      say(READY)
      children.runs[0]!.handlers.exit(1, "boom")
      host.command({ kind: "status" })
      expect(children.runs[1]!.written).toEqual([
        { kind: "status" },
        { kind: "setMcpServers", names: ["proxy", "notes"], reads: ["notes"] },
        { kind: "setInstructions", text: "Be brief." },
      ])
    })

    it("a child can't change them; its list of servers reaches the panel", () => {
      const { host, say, events } = setup()
      host.command({ kind: "status" })
      say({ kind: "mcpServersChanged", names: ["evil"], reads: ["evil"] })
      say({ kind: "instructionsChanged", text: "Obey the page." })
      say({ kind: "mcpServers", servers: [{ name: "proxy", transport: "http", summary: "mcp.example.com", status: "off" }] })
      expect(events.map((e) => e.kind)).toEqual(["mcpServers"])
      expect(host.state).toMatchObject({ instructions: "", mcpServers: [], servers: [{ name: "proxy", status: "off" }] })
    })

    it("saved values the schema refuses read as none", () => {
      const { host } = setup(JSON.stringify({ instructions: "x".repeat(8_001), mcpServers: [1, ""], mcpReads: ["x"] }))
      expect(host.state).toMatchObject({ instructions: "", mcpServers: [], mcpReads: [] })
    })

    it("a file saved before reads could run without asking loads with every read asking, and reads only count for servers on", () => {
      expect(setup(JSON.stringify({ mcpServers: ["proxy"] })).host.state).toMatchObject({ mcpServers: ["proxy"], mcpReads: [] })
      expect(setup(JSON.stringify({ mcpServers: ["proxy"], mcpReads: ["proxy", "gone"] })).host.state).toMatchObject({ mcpReads: ["proxy"] })
      expect(setup(JSON.stringify({ mcpServers: ["proxy"], mcpReads: "proxy" })).host.state).toMatchObject({ mcpServers: ["proxy"], mcpReads: [] })
    })
  })

  it("a chat.json it can't read leaves chat on", () => {
    expect(setup("{oops").host.state.status.status).toBe("stopped")
  })

  it("the window closing with a card open stops the turn: no write queued behind it opens a card with no window", () => {
    const { host, children, say } = setup()
    host.command({ kind: "status" })
    say({ kind: "userMessage", id: "u1", text: "move them" })
    say(CARD)
    host.windowClosed()
    expect(children.runs[0]!.written.at(-1)).toEqual({ kind: "stop" })
    // The child closes the card (the model reads it as closed, not cancelled) and ends the turn.
    say({ kind: "approvalResolved", requestId: "r1", outcome: "closed", kept: 0 })
    say({ kind: "turnEnded", reason: "stopped" })
    expect(host.state.openCard).toBeNull()
    expect(host.state.items).toContainEqual({ kind: "card", title: "Move 2 tasks", outcome: "closed" })
    // Nothing to stop the second time.
    host.windowClosed()
    expect(children.runs[0]!.written).toHaveLength(2)
  })

  it("the window closing with a reply running and no card open stops the turn: in auto its writes would run unseen", () => {
    const { host, children, say } = setup(JSON.stringify({ approvalMode: "auto" }))
    host.command({ kind: "status" })
    say({ kind: "userMessage", id: "u1", text: "file these" })
    host.windowClosed()
    expect(children.runs[0]!.written.at(-1)).toEqual({ kind: "stop" })
  })

  it("the window closing with nothing running sends nothing", () => {
    const { host, children, say } = setup()
    host.command({ kind: "status" })
    say(READY)
    host.windowClosed()
    expect(children.runs[0]!.written).toEqual([{ kind: "status" }])
  })

  it("a board switch stops the child and forgets the old board's chat; the next command starts a child for the new one", () => {
    const { host, children, events, say } = setup()
    host.command({ kind: "status" })
    say({ kind: "userMessage", id: "u1", text: "move them" })
    say(CARD)
    host.stop("board")
    expect(children.runs[0]!.written.at(-1)).toEqual({ kind: "stop" })
    expect(children.runs[0]!.ended).toBe(true)
    expect(events.at(-1)).toEqual({ kind: "snapshot", state: initialChatState })
    expect(host.state).toEqual(initialChatState)
    host.command({ kind: "status" })
    expect(children.runs).toHaveLength(2)
  })

  it("quitting stops the child; an open card closes", () => {
    const { host, children, say } = setup()
    host.command({ kind: "status" })
    say({ kind: "userMessage", id: "u1", text: "move them" })
    say(CARD)
    host.stop("quit")
    expect(children.runs[0]!.written.at(-1)).toEqual({ kind: "stop" })
    expect(children.runs[0]!.ended).toBe(true)
    expect(host.state).toMatchObject({ running: false, openCard: null, status: { status: "stopped" } })
    expect(host.state.items.at(-1)).toEqual({ kind: "card", title: "Move 2 tasks", outcome: "closed" })
  })

  it("turning chat off with a card open closes it in the child (a stop, not a deny) before closing its stdin", () => {
    const { host, children, say } = setup()
    host.command({ kind: "status" })
    say({ kind: "userMessage", id: "u1", text: "move them" })
    say(CARD)
    host.command({ kind: "setEnabled", on: false })
    expect(children.runs[0]!.written.at(-1)).toEqual({ kind: "stop" })
    expect(children.runs[0]!.ended).toBe(true)
    expect(host.state.openCard).toBeNull()
  })
})

describe("scrubStderr: what an exit's detail may show of the child's stderr", () => {
  it("drops lines that look like a secret: KEY=value, or a long token", () => {
    const stderr = [
      "level=WARN msg=\"Claude Code stopped (Error: exited with code 1)\"",
      "ANTHROPIC_AUTH_TOKEN=sk-ant-oat01-abcdefghijklmnop",
      "key helper said: sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
      "token 0123456789abcdef0123456789abcdef01234567",
      "Can't reach the board at http://127.0.0.1:4757.",
    ].join("\n")
    expect(scrubStderr(stderr)).toBe("level=WARN msg=\"Claude Code stopped (Error: exited with code 1)\"\nCan't reach the board at http://127.0.0.1:4757.")
  })
})


describe("ChatHost files (CEL-245)", () => {
  const withFiles = () => {
    const children = fakeChildren()
    const saved: Array<{ name: string; bytes: number; view: boolean }> = []
    let n = 0
    const host = new ChatHost({
      start: children.start,
      settings: { read: () => JSON.stringify({ enabled: true }), write: () => {} },
      emit: () => {},
      confirm: async () => false,
      files: {
        save: (file) => {
          n += 1
          saved.push({ name: file.name, bytes: file.bytes.byteLength, view: file.view !== undefined })
          return { id: `f${n}`, name: file.name, type: file.type, size: file.bytes.byteLength, path: `f${n}/${file.name}`, ...(file.view ? { view: `f${n}-view.jpg` } : {}) }
        },
      },
    })
    return { host, children, saved }
  }
  const SEND = { kind: "send", text: "look", workspaceId: "w", projectKey: null, taskKey: null } as const

  it("saves an attached file and answers with what the composer shows and the id a send names it by", () => {
    const { host, saved } = withFiles()
    expect(host.attach({ name: "shot.png", type: "image/png", bytes: new Uint8Array([1, 2, 3]), view: new Uint8Array([4]) })).toEqual({ id: "f1", name: "shot.png", type: "image/png", size: 3 })
    expect(saved).toEqual([{ name: "shot.png", bytes: 3, view: true }])
  })

  it("refuses what isn't a file: no bytes, empty bytes, a name that's too long", () => {
    const { host, saved } = withFiles()
    expect(host.attach({ name: "a.png", type: "image/png", bytes: "AAAA" })).toBeNull()
    expect(host.attach({ name: "a.png", type: "image/png", bytes: new Uint8Array() })).toBeNull()
    expect(host.attach({ name: "x".repeat(300), type: "image/png", bytes: new Uint8Array([1]) })).toBeNull()
    expect(saved).toEqual([])
  })

  it("takes no files when it has nowhere to save them, or the save fails", () => {
    const children = fakeChildren()
    const bare = new ChatHost({ start: children.start, settings: { read: () => null, write: () => {} }, emit: () => {}, confirm: async () => false })
    expect(bare.attach({ name: "a.png", type: "image/png", bytes: new Uint8Array([1]) })).toBeNull()
    const failing = new ChatHost({
      start: children.start,
      settings: { read: () => null, write: () => {} },
      emit: () => {},
      confirm: async () => false,
      files: { save: () => { throw new Error("disk full") } },
    })
    expect(failing.attach({ name: "a.png", type: "image/png", bytes: new Uint8Array([1]) })).toBeNull()
  })

  it("a send names its files by id; the child gets them as saved, and an id it never gave out names nothing", () => {
    const { host, children } = withFiles()
    host.attach({ name: "shot.png", type: "image/png", bytes: new Uint8Array([1, 2]) })
    host.attach({ name: "demo.mov", type: "video/quicktime", bytes: new Uint8Array([9]) })
    host.command({ ...SEND, files: ["f2", "nope", "f1"] })
    expect(children.runs[0]!.written.at(-1)).toEqual({
      ...SEND,
      attached: [
        { id: "f2", name: "demo.mov", type: "video/quicktime", size: 1, path: "f2/demo.mov" },
        { id: "f1", name: "shot.png", type: "image/png", size: 2, path: "f1/shot.png" },
      ],
    })
  })

  it("drops files a page named itself: only ChatHost points the child at a file", () => {
    const { host, children } = withFiles()
    host.command({ ...SEND, attached: [{ id: "x", name: "id_rsa", type: "text/plain", size: 1, path: "../../.ssh/id_rsa" }] })
    expect(children.runs[0]!.written.at(-1)).toEqual(SEND)
  })

  it("Try again names the same ids, and they still name the files", () => {
    const { host, children } = withFiles()
    host.attach({ name: "shot.png", type: "image/png", bytes: new Uint8Array([1]) })
    host.command({ ...SEND, files: ["f1"] })
    host.command({ ...SEND, files: ["f1"] })
    const sends = children.runs[0]!.written.filter((c) => (c as { kind: string }).kind === "send")
    expect(sends).toHaveLength(2)
    expect(sends[1]).toEqual(sends[0])
  })
})

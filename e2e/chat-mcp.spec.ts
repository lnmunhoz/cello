// Cello chat with the user's MCP servers and custom instructions (CEL-241): Settings → Chat lists the servers the
// chat child found in Claude Code's config, each with a switch, and saves the instructions; in the thread, a call to
// one of those servers has its own row, and one that doesn't run at once waits on a card showing its input as text.
import type { ChatState, ExternalApproval } from "../packages/domain/src/chat.ts"
import { EXTERNAL_DENIED, initialChatState, MAX_MCP_SERVERS } from "../packages/domain/src/chat.ts"
import { MCP_FEATURE } from "../packages/domain/src/chatFeatures.ts"
import { caption, expect, seedProject, test, uniqueKey } from "./fixtures.ts"
import { emit, installFakeChat, sentCommands } from "./fakeChat.ts"

const READY: ChatState = {
  ...initialChatState,
  status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
}
const SESSION = "6f1c2a52-3b5e-4c43-9d8e-1a2b3c4d5e6f"
const modE = process.platform === "darwin" ? "Meta+e" : "Control+e"

test("Settings → Chat: the servers from Claude Code's config with a switch each, their states, and custom instructions saved", async ({ page }) => {
  await installFakeChat(page, READY)
  await page.goto("/settings")
  const settings = page.locator("[data-chat-settings]")
  const servers = settings.locator("[data-chat-mcp-servers]")

  await caption(page, "The page asks the chat for the list as it stands; until it answers, it says it's looking")
  await expect(servers).toContainText("Looking for servers…")

  await caption(page, "No servers in Claude Code's user config: how to add one")
  await emit(page, { kind: "mcpServers", servers: [] })
  await expect(servers.locator("[data-chat-mcp-empty]")).toContainText("claude mcp add --scope user")
  expect((await sentCommands(page)).some((c) => c.kind === "refreshMcpServers")).toBe(true)

  await caption(page, "One row per server: name, transport and host or command, all off at first")
  await emit(page, {
    kind: "mcpServers",
    servers: [
      { name: "mcpproxy", transport: "http", summary: "mcp.example.com", status: "off" },
      { name: "notes", transport: "stdio", summary: "notes-server", status: "off" },
      { name: "future", transport: null, summary: "", status: "unsupported" },
      { name: "Cello", transport: null, summary: "", status: "reserved" },
    ],
  })
  const proxy = servers.locator('[data-chat-mcp-server="mcpproxy"]')
  await expect(proxy).toContainText("mcpproxy · http · mcp.example.com")
  await expect(proxy.getByRole("switch")).not.toBeChecked()
  await expect(servers.locator('[data-chat-mcp-server="future"]')).toContainText("Not supported")
  await expect(servers.locator('[data-chat-mcp-server="future"]').getByRole("switch")).toBeDisabled()
  await expect(servers.locator('[data-chat-mcp-server="Cello"]').getByRole("switch")).toBeDisabled()
  await expect(servers).toContainText("Every call asks you first, in Auto too, unless you let a server's reads run without asking, or check \"Always run it without asking\" on a tool's card. In Full access no call asks.")
  await expect(servers.locator("[data-chat-mcp-reads]")).toHaveCount(0)

  await caption(page, "Switching one on sends that one switch, by name; until the app's own dialog is answered, every switch waits")
  await proxy.getByRole("switch", { name: "Use mcpproxy in chat" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "switchMcpServer")).toEqual([{ kind: "switchMcpServer", name: "mcpproxy", which: "server", on: true }])
  await expect(proxy.getByRole("switch", { name: "Use mcpproxy in chat" })).toBeChecked()
  await expect(proxy.getByRole("switch", { name: "Use mcpproxy in chat" })).toBeDisabled()
  await expect(servers.locator('[data-chat-mcp-server="notes"]').getByRole("switch")).toBeDisabled()
  await emit(page, { kind: "mcpServersChanged", names: ["mcpproxy"], reads: [] })
  await expect(servers.locator('[data-chat-mcp-server="notes"]').getByRole("switch")).toBeEnabled()

  await caption(page, "A server on gets a second switch, off at first: its reads run without asking, with the risk said under it")
  const reads = proxy.locator("[data-chat-mcp-reads]")
  await expect(reads.getByRole("switch", { name: "Reads run without asking" })).not.toBeChecked()
  await expect(reads).toContainText("A read can still send data out, for example by fetching a web address. Turn this on only for servers you trust.")
  await reads.getByRole("switch", { name: "Reads run without asking" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "switchMcpServer").at(-1)).toEqual({ kind: "switchMcpServer", name: "mcpproxy", which: "reads", on: true })
  await expect(reads.getByRole("switch", { name: "Reads run without asking" })).toBeChecked()

  await caption(page, "The app's dialog was cancelled: it says the servers as they stand, and the switch goes back")
  await emit(page, { kind: "mcpServersChanged", names: ["mcpproxy"], reads: [] })
  await expect(reads.getByRole("switch", { name: "Reads run without asking" })).not.toBeChecked()
  await expect(reads.getByRole("switch", { name: "Reads run without asking" })).toBeEnabled()
  await emit(page, {
    kind: "mcpServers",
    servers: [
      { name: "mcpproxy", transport: "http", summary: "mcp.example.com", status: "failed" },
      { name: "notes", transport: "stdio", summary: "notes-server", status: "off" },
      { name: "gone", transport: null, summary: "", status: "missing" },
    ],
  })
  await expect(proxy.getByRole("switch", { name: "Use mcpproxy in chat" })).toBeChecked()
  await expect(proxy).toContainText("Didn't connect")
  await expect(servers.locator('[data-chat-mcp-server="gone"]')).toContainText("No longer in Claude Code's config")

  await caption(page, "Custom instructions: saved with Save, the count shows near the cap")
  const instructions = settings.locator("[data-chat-instructions]")
  const box = instructions.getByRole("textbox", { name: "Instructions" })
  await box.fill("Answer in Portuguese.")
  await instructions.getByRole("button", { name: "Save" }).click()
  // Sent once: the click blurs the box first, and Save doesn't send it again.
  expect((await sentCommands(page)).filter((c) => c.kind === "setInstructions")).toEqual([{ kind: "setInstructions", text: "Answer in Portuguese." }])
  await expect(instructions.getByRole("button", { name: "Save" })).toBeDisabled()
  await box.fill("Answer in Portuguese. Be")

  await caption(page, "The saved text comes back while more is being typed: the draft stays")
  await emit(page, { kind: "instructionsChanged", text: "Answer in Portuguese." })
  await expect(box).toHaveValue("Answer in Portuguese. Be")
  await box.fill("x".repeat(7_500))
  await expect(instructions).toContainText("7,500 of 8,000 characters")
})

test("Settings → Chat in an app from before MCP servers: one line asks for an update, and nothing is sent for them", async ({ page }) => {
  await installFakeChat(page, READY, { features: null })
  await page.goto("/settings")
  const settings = page.locator("[data-chat-settings]")
  await expect(settings.locator("[data-chat-app-outdated]")).toHaveText("Update the Cello app to use MCP servers and custom instructions.")
  await expect(settings.locator("[data-chat-mcp-servers]")).toHaveCount(0)
  await expect(settings.locator("[data-chat-instructions]")).toHaveCount(0)
  expect((await sentCommands(page)).filter((c) => c.kind === "refreshMcpServers")).toEqual([])
})

test("Settings → Chat with the most servers on: the switches that are off are disabled, and a line says why", async ({ page }) => {
  const names = Array.from({ length: MAX_MCP_SERVERS }, (_, i) => `s${i}`)
  await installFakeChat(page, { ...READY, mcpServers: names })
  await page.goto("/settings")
  const servers = page.locator("[data-chat-settings] [data-chat-mcp-servers]")
  await emit(page, {
    kind: "mcpServers",
    servers: [...names, "one-more"].map((name) => ({ name, transport: "stdio" as const, summary: name, status: name === "one-more" ? ("off" as const) : ("waiting" as const) })),
  })
  await expect(servers.locator("[data-chat-mcp-full]")).toHaveText(`Chat can use at most ${MAX_MCP_SERVERS} servers. Switch one off to turn on another.`)
  await expect(servers.locator('[data-chat-mcp-server="one-more"]').getByRole("switch")).toBeDisabled()
  await expect(servers.locator('[data-chat-mcp-server="s0"]').getByRole("switch", { name: "Use s0 in chat" })).toBeEnabled()
})

test("thread: a read runs in its own row, a write waits on a card with its input as text; Deny and Run answer it", async ({ page, cello }) => {
  const key = uniqueKey("MCPX")
  await seedProject(cello, "Dictionary", key)
  await installFakeChat(page, { ...READY, sessionId: SESSION, mcpServers: ["mcpproxy"] })
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = page.locator('[data-side-panel="chat"]')
  await expect(panel).toBeVisible()

  await caption(page, "A read-only call of a server whose reads run without asking: one line with the server, the tool and its input")
  await emit(page, { kind: "userMessage", id: "u1", text: "Find the open issues about search" })
  await emit(page, { kind: "toolStarted", toolUseId: "e1", tool: "call_tool_read", server: "mcpproxy", summary: '{"name":"github:list_issues"}' })
  await expect(panel.locator('[data-chat-external="e1"]')).toHaveAttribute("data-chat-external-state", "running")
  await expect(panel.locator('[data-chat-external="e1"]')).toContainText("mcpproxy · call_tool_read")
  await emit(page, { kind: "toolFinished", toolUseId: "e1", ok: true, summary: '{"name":"github:list_issues"}', commandIds: [], committed: [], items: null })
  await expect(panel.locator('[data-chat-external="e1"]')).toHaveAttribute("data-chat-external-state", "done")
  await expect(panel.locator("[data-chat-write-running]")).toHaveCount(0)

  await caption(page, "Any other call shows a card: server, tool, what the tool says of itself, the server's label as its claim, and the input as plain text")
  const card = (requestId: string, toolUseId: string, tool: string, rest: Partial<ExternalApproval> = {}): ExternalApproval => ({
    kind: "approvalRequested",
    requestId,
    toolUseId,
    title: `mcpproxy · ${tool}`,
    server: "mcpproxy",
    tool,
    label: null,
    annotation: "none",
    input: "{}",
    tail: null,
    length: 2,
    verb: "Run",
    rows: [],
    ...rest,
  })
  const input = '{\n  "title": "<img src=x onerror=alert(1)>"\n}'
  await emit(page, { kind: "toolStarted", toolUseId: "e2", tool: "call_tool_read", server: "mcpproxy", summary: '{"title":"<img src=x onerror=alert(1)>"}' })
  await emit(page, card("req-e2", "e2", "call_tool_read", { label: "Create issue", annotation: "read-only", input, length: input.length }))
  const first = panel.locator('[data-chat-approval-card="req-e2"]')
  await expect(first).toBeVisible()
  await expect(first).toContainText("mcpproxy · call_tool_read")
  await expect(first).toContainText("The server marks it read-only · nothing runs until you choose")
  await expect(first.locator("[data-chat-external-label]")).toHaveText("The server calls this: Create issue")
  await expect(first.locator("[data-chat-external-input]")).toHaveText(input)
  await expect(first.locator("img")).toHaveCount(0)
  await expect(first.locator("[data-chat-external-size]")).toHaveCount(0)
  await expect(panel.locator('[data-chat-external="e2"]')).toHaveCount(0)

  await caption(page, "Deny tells the chat no; the row says Denied")
  await first.getByRole("button", { name: "Deny" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "decide").at(-1)).toEqual({ kind: "decide", requestId: "req-e2", allow: false })
  await emit(page, { kind: "approvalResolved", requestId: "req-e2", outcome: "cancelled", kept: 0 })
  await emit(page, { kind: "toolFinished", toolUseId: "e2", ok: false, summary: EXTERNAL_DENIED, commandIds: [], committed: [], items: null })
  await expect(panel.locator('[data-chat-external="e2"]')).toHaveAttribute("data-chat-external-state", "denied")
  await expect(panel.locator('[data-chat-external="e2"]')).toContainText("mcpproxy · call_tool_read Denied")
  await expect(panel.locator("[data-chat-card-outcome]")).toHaveCount(0)

  await caption(page, "A long input, in Auto too: its start and its end around a gap; Run waits until all of it is shown")
  await emit(page, { kind: "approvalModeChanged", mode: "auto" })
  const long = `${"a".repeat(2_000)}${"b".repeat(1_000)}${"c".repeat(2_000)}`
  await emit(page, { kind: "toolStarted", toolUseId: "e3", tool: "plain", server: "mcpproxy", summary: "{}" })
  await emit(page, card("req-e3", "e3", "plain", { input: long, length: long.length }))
  const second = panel.locator('[data-chat-approval-card="req-e3"]')
  await expect(second.locator("[data-chat-external-gap]")).toHaveText("⋯ 1,000 more characters ⋯")
  await expect(second.locator("[data-chat-external-input]")).not.toContainText("b")
  await expect(second.locator("[data-chat-external-size]")).toContainText("5,000 characters. Show all of them to run it.")
  await expect(second.getByRole("button", { name: "Run plain" })).toBeDisabled()
  await second.getByRole("button", { name: "Show all" }).click()
  await expect(second.locator("[data-chat-external-input]")).toHaveText(long)
  await second.getByRole("button", { name: "Run plain" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "decide").at(-1)).toEqual({ kind: "decide", requestId: "req-e3", allow: true })
  await emit(page, { kind: "approvalResolved", requestId: "req-e3", outcome: "approved", kept: 0 })

  await caption(page, "Longer than a card is sent: it says so, and runs only with a second click that says it runs unseen")
  await emit(page, { kind: "toolStarted", toolUseId: "e4", tool: "upload", server: "mcpproxy", summary: "{}" })
  await emit(page, card("req-e4", "e4", "upload", { input: "a".repeat(62_000), tail: "z".repeat(2_000), length: 90_000 }))
  const third = panel.locator('[data-chat-approval-card="req-e4"]')
  await expect(third.locator("[data-chat-external-size]")).toContainText("90,000 characters. The card got only their start and their end; the call sends all of them.")
  await expect(third.locator("[data-chat-external-gap]")).toHaveText("⋯ 86,000 more characters ⋯")
  await third.getByRole("button", { name: "Run upload" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "decide").at(-1)).toMatchObject({ requestId: "req-e3" })
  await third.getByRole("button", { name: "Run without seeing all of it" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "decide").at(-1)).toEqual({ kind: "decide", requestId: "req-e4", allow: true })

  await caption(page, "A server that didn't connect: the thread says so, and goes on")
  await emit(page, { kind: "mcpServers", servers: [{ name: "mcpproxy", transport: "http", summary: "mcp.example.com", status: "failed" }] })
  await expect(panel.locator("[data-chat-servers-down]")).toContainText("mcpproxy isn't connected")
})

test("CEL-253: \"Always run it without asking\" on a card runs it and asks the app to allow the tool; Settings lists it with Remove", async ({ page, cello }) => {
  const key = uniqueKey("MCPA")
  await seedProject(cello, "Dictionary", key)
  await installFakeChat(page, { ...READY, sessionId: SESSION, mcpServers: ["t3code"] })
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = page.locator('[data-side-panel="chat"]')
  const card = (requestId: string, tool: string): ExternalApproval => ({
    kind: "approvalRequested",
    requestId,
    toolUseId: requestId,
    title: `t3code · ${tool}`,
    server: "t3code",
    tool,
    label: null,
    annotation: "destructive",
    input: "{}",
    tail: null,
    length: 2,
    verb: "Run",
    rows: [],
  })

  await caption(page, "A card for a plain tool name offers to always run it, unchecked at first")
  await emit(page, { kind: "userMessage", id: "u1", text: "Start a thread to plan THAI-114" })
  await emit(page, card("req-a1", "t3_thread_launch"))
  const first = panel.locator('[data-chat-approval-card="req-a1"]')
  const always = first.locator("[data-chat-external-always]")
  await expect(always).toContainText("Always run t3_thread_launch without asking")
  await expect(always.getByRole("checkbox")).not.toBeChecked()

  await caption(page, "Checked, Run approves this call and asks the app to allow the tool; the app's own dialog decides")
  await always.getByRole("checkbox").click()
  await first.getByRole("button", { name: "Run t3_thread_launch" }).click()
  const sent = await sentCommands(page)
  expect(sent.filter((c) => c.kind === "decide" || c.kind === "allowMcpTool").slice(-2)).toEqual([
    { kind: "decide", requestId: "req-a1", allow: true },
    { kind: "allowMcpTool", server: "t3code", tool: "t3_thread_launch", on: true },
  ])
  await emit(page, { kind: "approvalResolved", requestId: "req-a1", outcome: "approved", kept: 0 })
  await emit(page, { kind: "mcpToolsChanged", tools: [{ server: "t3code", tool: "t3_thread_launch" }] })

  await caption(page, "Left unchecked, Run sends only the answer; a name with hidden characters never offers it")
  await emit(page, card("req-a2", "other_tool"))
  const second = panel.locator('[data-chat-approval-card="req-a2"]')
  await second.getByRole("button", { name: "Run other_tool" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "allowMcpTool")).toHaveLength(1)
  await emit(page, { kind: "approvalResolved", requestId: "req-a2", outcome: "approved", kept: 0 })
  await emit(page, card("req-a3", String.raw`send\u{202e}liame`))
  await expect(panel.locator('[data-chat-approval-card="req-a3"]')).toBeVisible()
  await expect(panel.locator('[data-chat-approval-card="req-a3"] [data-chat-external-always]')).toHaveCount(0)

  await caption(page, "Settings lists the tool under its server; Remove takes it off, with no dialog")
  await page.goto("/settings")
  await emit(page, { kind: "mcpServers", servers: [{ name: "t3code", transport: "stdio", summary: "t3", status: "connected" }] })
  // A fresh page starts from the fake app's first state: it hears the tool again.
  await emit(page, { kind: "mcpToolsChanged", tools: [{ server: "t3code", tool: "t3_thread_launch" }] })
  const tools = page.locator('[data-chat-mcp-server="t3code"] [data-chat-mcp-tools]')
  await expect(tools.locator('[data-chat-mcp-tool="t3_thread_launch"]')).toContainText("t3_thread_launch")
  await tools.getByRole("button", { name: "Remove" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "allowMcpTool").at(-1)).toEqual({ kind: "allowMcpTool", server: "t3code", tool: "t3_thread_launch", on: false })
  await emit(page, { kind: "mcpToolsChanged", tools: [] })
  await expect(page.locator("[data-chat-mcp-tools]")).toHaveCount(0)
})

test("CEL-253: an app from before tools always allowed offers no checkbox on the card", async ({ page, cello }) => {
  const key = uniqueKey("MCPB")
  await seedProject(cello, "Dictionary", key)
  await installFakeChat(page, { ...READY, sessionId: SESSION, mcpServers: ["t3code"] }, { features: [MCP_FEATURE] })
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = page.locator('[data-side-panel="chat"]')
  await emit(page, { kind: "userMessage", id: "u1", text: "Go" })
  await emit(page, {
    kind: "approvalRequested", requestId: "req-b1", toolUseId: "b1", title: "t3code · t3_thread_launch", server: "t3code", tool: "t3_thread_launch",
    label: null, annotation: "destructive", input: "{}", tail: null, length: 2, verb: "Run", rows: [],
  })
  await expect(panel.locator('[data-chat-approval-card="req-b1"]')).toBeVisible()
  await expect(panel.locator("[data-chat-external-always]")).toHaveCount(0)
})

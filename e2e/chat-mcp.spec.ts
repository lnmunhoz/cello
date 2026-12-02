// Cello chat with the user's MCP servers and custom instructions (CEL-241): Settings → Chat lists the servers the
// chat child found in Claude Code's config, each with a switch, and saves the instructions; in the thread, a call to
// one of those servers has its own row, and one that doesn't only read waits on a card showing its input as text.
import type { ChatState } from "../packages/domain/src/chat.ts"
import { initialChatState } from "../packages/domain/src/chat.ts"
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
  await expect(servers).toContainText("Every call asks you first, in Auto too, unless you let a server's reads run without asking.")
  await expect(servers.locator("[data-chat-mcp-reads]")).toHaveCount(0)

  await caption(page, "Switching one on sends its name only; the app answers once its own dialog says yes")
  await proxy.getByRole("switch", { name: "Use mcpproxy in chat" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "setMcpServers")).toEqual([{ kind: "setMcpServers", names: ["mcpproxy"], reads: [] }])
  await emit(page, { kind: "mcpServersChanged", names: ["mcpproxy"], reads: [] })

  await caption(page, "A server on gets a second switch, off at first: its reads run without asking, with the risk said under it")
  const reads = proxy.locator("[data-chat-mcp-reads]")
  await expect(reads.getByRole("switch", { name: "Reads run without asking" })).not.toBeChecked()
  await expect(reads).toContainText("A read can still send data out, for example by fetching a web address. Turn this on only for servers you trust.")
  await reads.getByRole("switch", { name: "Reads run without asking" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "setMcpServers").at(-1)).toEqual({ kind: "setMcpServers", names: ["mcpproxy"], reads: ["mcpproxy"] })
  await expect(reads.getByRole("switch", { name: "Reads run without asking" })).toBeChecked()

  await caption(page, "The app's dialog was cancelled: it says the choice as it stands, and the switch goes back")
  await emit(page, { kind: "mcpServersChanged", names: ["mcpproxy"], reads: [] })
  await expect(reads.getByRole("switch", { name: "Reads run without asking" })).not.toBeChecked()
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

test("thread: a read runs in its own row, a write waits on a card with its input as text; Deny and Run answer it", async ({ page, cello }) => {
  const key = uniqueKey("MCPX")
  await seedProject(cello, "Dictionary", key)
  await installFakeChat(page, { ...READY, sessionId: SESSION, mcpServers: ["mcpproxy"] })
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = page.locator('[data-side-panel="chat"]')
  await expect(panel).toBeVisible()

  await caption(page, "A read-only call runs at once: one line with the server, the tool and its input")
  await emit(page, { kind: "userMessage", id: "u1", text: "Find the open issues about search" })
  await emit(page, { kind: "toolStarted", toolUseId: "e1", tool: "call_tool_read", server: "mcpproxy", summary: '{"name":"github:list_issues"}' })
  await expect(panel.locator('[data-chat-external="e1"]')).toHaveAttribute("data-chat-external-state", "running")
  await expect(panel.locator('[data-chat-external="e1"]')).toContainText("mcpproxy · call_tool_read")
  await emit(page, { kind: "toolFinished", toolUseId: "e1", ok: true, summary: '{"name":"github:list_issues"}', commandIds: [], committed: [], items: null })
  await expect(panel.locator('[data-chat-external="e1"]')).toHaveAttribute("data-chat-external-state", "done")
  await expect(panel.locator("[data-chat-write-running]")).toHaveCount(0)

  await caption(page, "Any other call shows a card: server, tool, and the input as plain text")
  await emit(page, { kind: "toolStarted", toolUseId: "e2", tool: "call_tool_write", server: "mcpproxy", summary: '{"title":"<img src=x onerror=alert(1)>"}' })
  await emit(page, {
    kind: "approvalRequested",
    requestId: "req-e2",
    toolUseId: "e2",
    title: "mcpproxy · call_tool_write",
    server: "mcpproxy",
    tool: "call_tool_write",
    label: "Create issue",
    input: '{\n  "title": "<img src=x onerror=alert(1)>"\n}',
    truncated: true,
  })
  const card = panel.locator('[data-chat-approval-card="req-e2"]')
  await expect(card).toBeVisible()
  await expect(card).toContainText("mcpproxy · call_tool_write")
  await expect(card.locator("[data-chat-external-input]")).toHaveText('{\n  "title": "<img src=x onerror=alert(1)>"\n}')
  await expect(card.locator("img")).toHaveCount(0)
  await expect(card.locator("[data-chat-external-truncated]")).toBeVisible()
  await expect(panel.locator('[data-chat-external="e2"]')).toHaveCount(0)

  await caption(page, "Deny tells the chat no; the row says why")
  await card.getByRole("button", { name: "Deny" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "decide").at(-1)).toEqual({ kind: "decide", requestId: "req-e2", allow: false })
  await emit(page, { kind: "approvalResolved", requestId: "req-e2", outcome: "cancelled", kept: 0 })
  await emit(page, { kind: "toolFinished", toolUseId: "e2", ok: false, summary: "Denied by Lucas. Don't call it again; ask what he wants instead.", commandIds: [], committed: [], items: null })
  await expect(panel.locator('[data-chat-external="e2"]')).toHaveAttribute("data-chat-external-state", "failed")
  await expect(panel.locator("[data-chat-card-outcome]")).toHaveCount(0)

  await caption(page, "Run approves the next one, in Auto too")
  await emit(page, { kind: "approvalModeChanged", mode: "auto" })
  await emit(page, { kind: "toolStarted", toolUseId: "e3", tool: "plain", server: "mcpproxy", summary: "{}" })
  await emit(page, { kind: "approvalRequested", requestId: "req-e3", toolUseId: "e3", title: "mcpproxy · plain", server: "mcpproxy", tool: "plain", label: null, input: "{}", truncated: false })
  await panel.locator('[data-chat-approval-card="req-e3"]').getByRole("button", { name: "Run plain" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "decide").at(-1)).toEqual({ kind: "decide", requestId: "req-e3", allow: true })

  await caption(page, "A server that didn't connect: the thread says so, and goes on")
  await emit(page, { kind: "mcpServers", servers: [{ name: "mcpproxy", transport: "http", summary: "mcp.example.com", status: "failed" }] })
  await expect(panel.locator("[data-chat-servers-down]")).toContainText("mcpproxy isn't connected")
})

// Settings → Chat (CEL-153) end to end: the built Electron app, its `cello` a wrapper (CELLO_BIN) whose `chat serve` is
// a script, so no claude runs. It covers what the web e2e can't: the preload's bridge, the IPC with its sender check,
// ChatHost spawning the child with the board's env, the state a reloaded page gets, and chat.json.
import * as fs from "node:fs"
import * as path from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { CHAT_FEATURES } from "../../../packages/domain/src/chatFeatures.ts"
import { recordWindow, screenshotWindow, type Recording } from "./recorder.ts"
import {
  answerQuitQuestion,
  appPages,
  CELLO_BIN,
  cleanup,
  launchApp,
  pressKey,
  SCREENSHOTS_DIR,
  sidebarSettings,
  slug,
  startCello,
  tempDir,
  VIDEOS_DIR,
  VIEW,
} from "./support.ts"

let recording: Recording | null = null

test.afterEach(async () => {
  await recording?.stop()
  recording = null
  await cleanup()
})

/**
 * A `cello` whose `chat serve` records its env in `envFile` and answers status: signed out the first time, ready
 * after. Anything else runs the real one.
 */
const fakeChatCello = () => {
  const dir = tempDir("cello-desktop-bin-")
  const bin = path.join(dir, "cello")
  const envFile = path.join(dir, "chat-env")
  const signedOut = path.join(dir, "signed-out.json")
  const ready = path.join(dir, "ready.json")
  const servers = path.join(dir, "servers.json")
  fs.writeFileSync(servers, `${JSON.stringify({ kind: "mcpServers", servers: [{ name: "proxy", transport: "http", summary: "mcp.example.com", status: "off" }] })}\n`)
  fs.writeFileSync(signedOut, `${JSON.stringify({ kind: "status", status: "signed-out", detail: "Claude Code isn't signed in. Run claude in a terminal and sign in, then Retry.", claude: { path: "/opt/claude/bin/claude", version: "2.1.300" } })}\n`)
  fs.writeFileSync(ready, `${JSON.stringify({ kind: "status", status: "ready", detail: null, claude: { path: "/opt/claude/bin/claude", version: "2.1.300" } })}\n`)
  fs.writeFileSync(
    bin,
    `#!/bin/sh
[ "$1 $2" = "chat serve" ] || exec "${CELLO_BIN}" "$@"
printf '%s %s %s\\n' "$CELLO_CHAT_DIR" "$CELLO_DATA_DIR" "$CELLO_PORT" >> "${envFile}"
n=0
while IFS= read -r line; do
  case "$line" in
    *'"kind":"status"'*) n=$((n+1)); if [ $n -eq 1 ]; then cat "${signedOut}"; else cat "${ready}"; fi ;;
    *'"kind":"refreshMcpServers"'*) cat "${servers}" ;;
  esac
done
`,
    { mode: 0o755 },
  )
  return { bin, envFile }
}

const chatSection = (board: Page) => board.getByRole("region", { name: "Chat" })

test("CEL-153: Settings → Chat starts cello chat serve for the board, shows Claude Code's status, Retry, and the switch kept in chat.json", async ({}, testInfo) => {
  const dataDir = tempDir("cello-desktop-e2e-")
  const server = await startCello(dataDir)
  const userData = tempDir("cello-desktop-user-")
  const { bin, envFile } = fakeChatCello()
  const app = await launchApp({ CELLO_PORT: String(server.port), CELLO_DATA_DIR: dataDir, CELLO_DESKTOP_USER_DATA: userData, CELLO_BIN: bin })
  recording = recordWindow(app, path.join(VIDEOS_DIR, `${slug(testInfo.title)}.mp4`))
  const { board } = await appPages(app, server.url)

  await recording.caption("Settings → Chat asks for chat's status: the app starts cello chat serve, which finds Claude Code signed out")
  await sidebarSettings(board).click()
  const section = chatSection(board)
  await expect(section.locator("[data-chat-status]")).toHaveText("Claude Code is signed out")
  await expect(section).toContainText("Run claude in a terminal and sign in, then Retry.")
  await expect(section).toContainText("Claude Code 2.1.300 at /opt/claude/bin/claude")
  expect(fs.readFileSync(envFile, "utf8")).toBe(`${path.join(userData, "chat")} ${dataDir} ${server.port}\n`)
  await screenshotWindow(app, path.join(SCREENSHOTS_DIR, "chat-settings-signed-out.png"))

  await recording.caption("Retry asks the same child again: now it's ready")
  await section.getByRole("button", { name: "Retry" }).click()
  await expect(section.locator("[data-chat-status]")).toHaveText("Ready")
  await screenshotWindow(app, path.join(SCREENSHOTS_DIR, "chat-settings-ready.png"))

  await recording.caption("Turned off: the app saves it in chat.json, beside the approval mode, model, effort, instructions and servers, and stops the child")
  await section.getByRole("switch", { name: "Use Cello chat" }).click()
  await expect(section.getByRole("switch", { name: "Use Cello chat" })).not.toBeChecked()
  await expect(section.locator("[data-chat-status]")).toHaveCount(0)
  expect(JSON.parse(fs.readFileSync(path.join(userData, "chat.json"), "utf8"))).toEqual({ enabled: false, approvalMode: "ask", model: "sonnet", effort: "low", instructions: "", mcpServers: [], mcpReads: [], mcpTools: [] })

  await recording.caption("A reloaded page gets the state from the app: still off")
  await board.reload()
  await expect(chatSection(board).getByRole("switch", { name: "Use Cello chat" })).not.toBeChecked()

  await recording.caption("On again: a new child for the same board")
  await chatSection(board).getByRole("switch", { name: "Use Cello chat" }).click()
  await expect(chatSection(board).locator("[data-chat-status]")).toHaveText("Claude Code is signed out")
  expect(fs.readFileSync(envFile, "utf8").trim().split("\n")).toHaveLength(2)
  expect(JSON.parse(fs.readFileSync(path.join(userData, "chat.json"), "utf8"))).toEqual({ enabled: true, approvalMode: "ask", model: "sonnet", effort: "low", instructions: "", mcpServers: [], mcpReads: [], mcpTools: [] })

  await recording.caption("Switching an MCP server on asks in the app's own dialog, Cancel the default; Cancel puts the switch back")
  const record = path.join(userData, "dialogs.jsonl")
  // Answers the next message box without showing it, as for the quit question.
  await answerQuitQuestion(app, 0, record)
  const proxy = chatSection(board).locator('[data-chat-mcp-server="proxy"]').getByRole("switch", { name: "Use proxy in chat" })
  await proxy.click()
  // The command reaches the app before the reload asks for its state: by then the dialog was answered.
  await board.reload()
  await expect(proxy).not.toBeChecked()
  // One question so far, the record's only line.
  expect(JSON.parse(fs.readFileSync(record, "utf8"))).toMatchObject({ message: "Turn on proxy in Cello chat?", buttons: ["Cancel", "Turn On"], defaultId: 0, cancelId: 0 })
  expect(JSON.parse(fs.readFileSync(path.join(userData, "chat.json"), "utf8"))).toMatchObject({ mcpServers: [] })

  await recording.caption("Turn On: saved in chat.json; switching it off asks nothing")
  await answerQuitQuestion(app, 1, record)
  await proxy.click()
  await expect(proxy).toBeChecked()
  // A reloaded page gets the app's own state: on there, so chat.json, written first, has it.
  await board.reload()
  await expect(proxy).toBeChecked()
  expect(JSON.parse(fs.readFileSync(path.join(userData, "chat.json"), "utf8"))).toMatchObject({ mcpServers: ["proxy"], mcpReads: [] })
  await proxy.click()
  await board.reload()
  await expect(proxy).not.toBeChecked()
  expect(fs.readFileSync(record, "utf8").trim().split("\n")).toHaveLength(2)

  await recording.caption("Full access asks in the app's own dialog (CEL-257); a page that doesn't say it knows it is told Auto, in the state it asks for and in the event")
  // As the board's page would: `features` is what it says it knows.
  const modes = (features?: string[]) => board.evaluate(async (features) => (await window.celloDesktop!.chat!.snapshot(features))?.state.approvalMode, features)
  const pick = (mode: "ask" | "full") =>
    board.evaluate((mode) => {
      const chat = window.celloDesktop!.chat!
      // Each listener stays: only its first answer counts.
      const heard = (features?: ReadonlyArray<string>) =>
        new Promise<string>((resolve) => {
          chat.onEvent(({ event }) => {
            if (event.kind === "approvalModeChanged") resolve(event.mode)
          }, features)
        })
      const answers = Promise.all([heard(chat.features), heard()])
      chat.command({ kind: "setApprovalMode", mode })
      return answers
    }, mode)
  await answerQuitQuestion(app, 0, record)
  expect(await pick("full")).toEqual(["ask", "ask"])
  await answerQuitQuestion(app, 1, record)
  expect(await pick("full")).toEqual(["full", "auto"])
  expect(await modes([...CHAT_FEATURES])).toBe("full")
  expect(await modes()).toBe("auto")
  expect(JSON.parse(fs.readFileSync(record, "utf8").trim().split("\n").at(-1)!)).toMatchObject({ message: "Turn on Full access in Cello chat?", buttons: ["Cancel", "Turn On"], defaultId: 0, cancelId: 0 })
  expect(JSON.parse(fs.readFileSync(path.join(userData, "chat.json"), "utf8"))).toMatchObject({ approvalMode: "full" })
  // Leaving it asks nothing.
  expect(await pick("ask")).toEqual(["ask", "ask"])
  expect(fs.readFileSync(record, "utf8").trim().split("\n")).toHaveLength(4)

  await recording.caption("⌘E / Ctrl+E reaches the board in Electron and toggles the chat panel while ⌘L stays Open Location…")
  // Not CHAT: that key is reserved for the Chat page's address (/chat).
  await board.getByRole("button", { name: "New project" }).first().click()
  const dialog = board.getByRole("dialog")
  await dialog.getByLabel("Name").fill("Talk")
  await dialog.getByLabel("Key").fill("TALK")
  await dialog.getByRole("button", { name: "Create project" }).click()
  await board.waitForURL(`${server.url}/TALK/issues`)

  const menuItems = await app.evaluate(({ Menu }) => {
    const all: Array<{ label: string; accelerator: string }> = []
    const walk = (items: Electron.MenuItem[]) => {
      for (const item of items) {
        if (item.accelerator) all.push({ label: item.label, accelerator: item.accelerator })
        if (item.submenu) walk(item.submenu.items)
      }
    }
    walk(Menu.getApplicationMenu()?.items ?? [])
    return all
  })
  expect(menuItems.filter((i) => /^(cmdorctrl|commandorcontrol|cmd|command|ctrl|control|super|meta)\+e$/i.test(i.accelerator.replaceAll(/\s/g, "")))).toEqual([])
  expect(menuItems.some((i) => i.label === "Open Location…" && /^cmdorctrl\+l$/i.test(i.accelerator.replaceAll(/\s/g, "")))).toBe(true)

  const mod = process.platform === "darwin" ? "meta" : "control"
  await expect(board.locator("[data-chat-toggle]")).toContainText(process.platform === "darwin" ? "⌘E" : "Ctrl+E")
  await expect(board.locator('[data-side-panel="chat"]')).toHaveCount(0)
  await pressKey(app, VIEW.board, "e", [mod])
  await expect(board.locator('[data-side-panel="chat"]')).toBeVisible()
  await pressKey(app, VIEW.board, "e", [mod])
  await expect(board.locator('[data-side-panel="chat"]')).toHaveCount(0)
})

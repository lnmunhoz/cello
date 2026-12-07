// Settings → Labs → Floating chat (CEL-252): the chat floats over the board as a bar that opens into a thread, takes
// no column, folds with Esc or ⌄; and the chat knows the milestone or doc page it's sent from, as a chip you can remove.
import * as fs from "node:fs"
import * as path from "node:path"
import type { Page } from "@playwright/test"
import { initialChatState } from "../packages/domain/src/chat.ts"
import { animationsSettled, caption, expect, newCommandId, seedProject, test, uniqueKey } from "./fixtures.ts"
import { emit, installFakeChat, sentCommands } from "./fakeChat.ts"

const SHOTS_DIR = path.resolve(import.meta.dirname, "videos/evidence")
const modE = process.platform === "darwin" ? "Meta+e" : "Control+e"
const chatPanel = (page: Page) => page.locator('[data-side-panel="chat"]')
const dockBar = (page: Page) => page.getByRole("button", { name: "Open Cello chat" })

const snapPair = async (page: Page, name: string) => {
  fs.mkdirSync(SHOTS_DIR, { recursive: true })
  await animationsSettled(page)
  const opts = { animations: "disabled" as const, style: "#e2e-caption, #e2e-cursor, .e2e-ripple { display: none !important; }" }
  for (const dark of [false, true]) {
    await page.evaluate((isDark) => document.documentElement.classList.toggle("dark", isDark), dark)
    await page.screenshot({ ...opts, path: path.join(SHOTS_DIR, `chat-floating-${name}-${dark ? "dark" : "light"}.png`) })
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"))
}

const ready = (page: Page) =>
  emit(page, { kind: "status", status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } })

const lastSend = async (page: Page) => (await sentCommands(page)).filter((c) => c.kind === "send").at(-1)

test("floating chat: Labs switch, a bar over the board that opens into a thread, Esc and ⌄ fold it, and off brings the side panel back", async ({ page, cello }) => {
  const key = uniqueKey("FLOAT")
  await seedProject(cello, "Floating", key)
  await installFakeChat(page, initialChatState)

  await caption(page, "Settings → Labs: turn on Floating chat")
  await page.goto("/settings")
  const labs = page.getByRole("region", { name: "Labs" })
  const floatingSwitch = labs.getByRole("switch", { name: "Floating chat" })
  await expect(floatingSwitch).not.toBeChecked()
  await floatingSwitch.click()
  await expect(floatingSwitch).toBeChecked()

  await caption(page, "On the board: a bar at the bottom centre, and the board keeps its full width")
  await page.goto(`/${key}/issues`)
  const boardPage = page.locator("[data-project-page]")
  await expect(dockBar(page)).toBeVisible()
  await expect(chatPanel(page)).toHaveCount(0)
  const fullWidth = (await boardPage.boundingBox())!.width
  await snapPair(page, "bar")

  await caption(page, "⌘E opens the thread above the bar, the composer takes the keys, and nothing makes room for it")
  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  await expect(panel).toHaveAttribute("data-chat-side", "floating")
  await expect(dockBar(page)).toHaveCount(0)
  await expect(panel.getByRole("separator", { name: "Resize chat" })).toHaveCount(0)
  await expect(panel.getByRole("button", { name: /Move chat to the/ })).toHaveCount(0)
  await ready(page)
  await expect(panel.getByLabel("Message Cello chat")).toBeFocused()
  expect((await boardPage.boundingBox())!.width).toBe(fullWidth)
  await snapPair(page, "open")

  await caption(page, "Esc from the composer folds it back to the bar")
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await expect(dockBar(page)).toBeVisible()

  await caption(page, "Click the bar to open it, ⌄ to fold it")
  await dockBar(page).click()
  await expect(panel).toBeVisible()
  await panel.getByRole("button", { name: "Fold chat" }).click()
  await expect(panel).toHaveCount(0)

  await caption(page, "Off again: no bar, and ⌘E opens the side panel as before")
  await page.goto("/settings")
  await page.getByRole("region", { name: "Labs" }).getByRole("switch", { name: "Floating chat" }).click()
  await page.goto(`/${key}/issues`)
  await expect(page.locator("[data-project-page]")).toBeVisible()
  await expect(dockBar(page)).toHaveCount(0)
  await page.keyboard.press(modE)
  await expect(chatPanel(page)).toHaveAttribute("data-chat-side", "left")
  await expect(chatPanel(page).getByRole("separator", { name: "Resize chat" })).toBeVisible()
})

test("the chat knows the milestone page it's sent from: a chip with its name, sent as the page, and × makes it general again", async ({ page, cello }) => {
  const key = uniqueKey("CTX")
  const project = await seedProject(cello, "Context", key)
  const milestone = (await cello.run((c) => c["milestone.create"]({ commandId: newCommandId(), projectId: project.id, name: "Beta launch", goal: "" }))).result
  await installFakeChat(page, initialChatState)
  await page.addInitScript(() => localStorage.setItem("cello:labs:floating-chat", "1"))

  await caption(page, "On the board page the chat has no page chip")
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  await ready(page)
  await expect(panel.locator("[data-chat-page-chip]")).toHaveCount(0)

  await caption(page, "Open a milestone: the chat shows it as a chip, and sends it with the message")
  // The thread stays open across pages (saved on this device), so no ⌘E here.
  await page.goto(`/${key}/milestones/${milestone.id}`)
  await ready(page)
  const chip = panel.locator('[data-chat-page-chip="milestone"]')
  await expect(chip).toContainText("Beta launch")
  await snapPair(page, "milestone-chip")
  const composer = panel.getByLabel("Message Cello chat")
  await composer.fill("What's left in this milestone?")
  await composer.press("Enter")
  await expect.poll(async () => (await lastSend(page))?.text).toBe("What's left in this milestone?")
  expect(await lastSend(page)).toMatchObject({ page: { kind: "milestone", id: milestone.id } })

  await caption(page, "× on the chip: the next message goes without the page")
  await chip.getByRole("button", { name: "Remove Beta launch from context" }).click()
  await expect(chip).toHaveCount(0)
})

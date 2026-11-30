// CEL-77: Lucas reacts to an agent's comment with one click instead of typing a reply. 👍 from the
// comment's picker shows as a chip under it; so does a 🚀 found by searching the picker; the agent's own
// ✅ (`cello task react … last ✅`) shows up live, named by its source; clicking a chip toggles Lucas's
// reaction. Stills (light and dark) go to e2e/videos/.
import * as fs from "node:fs"
import * as path from "node:path"
import type { Browser, Locator } from "@playwright/test"
import { animationsSettled, caption, card, createProject, expect, taskPanel, test, uniqueKey } from "./fixtures.ts"
import { showTerminalAndPoint as showTerminal } from "./agentScreen.ts"
import { celloAs, SHOTS, WEB_URL } from "./cli.ts"
import { isReview } from "./recording.ts"

const SESSION = "e2e0reactions-agent-thread"

test.beforeEach(() => {
  if (isReview(process.env)) test.setTimeout(240_000)
})

/** A chip under a comment, by its emoji ("👍 1: Lucas…"). */
const chip = (comment: Locator, emoji: string) => comment.getByRole("button", { name: new RegExp(`^${emoji} \\d`) })

/** The task panel at the agent's comment, light and dark, with the chips and then the open picker: e2e/videos/cel-77-*.png. */
async function screenshots(browser: Browser, task: string) {
  fs.mkdirSync(SHOTS, { recursive: true })
  const [projectKey, number] = task.split("-") as [string, string]
  for (const colorScheme of ["light", "dark"] as const) {
    const context = await browser.newContext({ baseURL: WEB_URL, viewport: { width: 1440, height: 900 }, colorScheme })
    const page = await context.newPage()
    await page.goto(`/${projectKey}/${number}`)
    const panel = taskPanel(page, task)
    const comment = panel.locator("[data-comment-id]").first()
    await expect(chip(comment, "👍")).toBeVisible()
    await expect(chip(panel.locator("[data-comment-id]").nth(1), "✅")).toBeVisible()
    const comments = panel.getByRole("region", { name: "Comments" })
    await comments.scrollIntoViewIfNeeded()
    const box = (await comments.boundingBox())!
    // The comments, with room above for the picker, which opens upwards.
    const around = { x: box.x - 16, y: Math.max(0, box.y - 260), width: box.width + 32, height: Math.min(900, box.height + 276) }
    await page.screenshot({ path: path.join(SHOTS, `cel-77-chips-${colorScheme}.png`), clip: around })
    await comment.getByRole("button", { name: "Add a reaction" }).click()
    const picker = page.getByRole("group", { name: "Pick a reaction" })
    await expect(picker).toBeVisible()
    // The picker fades in; shoot it once that's done.
    await animationsSettled(page)
    await page.screenshot({ path: path.join(SHOTS, `cel-77-picker-${colorScheme}.png`), clip: around })
    await context.close()
  }
}

test("CEL-77: Lucas reacts 👍 to an agent's comment; the agent's own ✅ shows up live, named by its source; a chip click toggles his", async ({ page, browser }) => {
  const key = uniqueKey("RCT")
  const task = `${key}-1`
  const agent = celloAs(SESSION)
  await createProject(page, "Reactions", key)

  await caption(page, `An agent asks Lucas something in a comment on ${task}`)
  agent("task", "create", "Emoji reactions on comments", "--project", key, "--status", "Todo")
  agent("task", "comment", task, "Built the picker and the chips. Shall I merge it?")

  await caption(page, "Lucas opens the task: a small react button sits under the comment")
  await card(page, task).click()
  const panel = taskPanel(page, task)
  const question = panel.locator("[data-comment-id]").first()
  await expect(question).toContainText("Shall I merge it?")
  await question.getByRole("button", { name: "Add a reaction" }).click()

  await caption(page, "He answers with one click: 👍 from the quick picks")
  const picker = page.getByRole("group", { name: "Pick a reaction" })
  await expect(picker.getByRole("group", { name: "Quick reactions" }).getByRole("button")).toHaveCount(5)
  await picker.getByRole("button", { name: "React 👍" }).click()
  await expect(picker).toBeHidden()
  await expect(chip(question, "👍")).toHaveAttribute("aria-pressed", "true")
  await expect(chip(question, "👍")).toHaveAccessibleName("👍 1: You. Click to take yours back")
  await expect(chip(question, "👍")).toContainText("1")

  await caption(page, "Lucas searches the picker for “rocket” and reacts 🚀")
  await question.getByRole("button", { name: "Add a reaction" }).click()
  const search = page.getByRole("group", { name: "Pick a reaction" })
  await search.getByLabel("Search emoji").fill("rocket")
  await search.getByRole("group", { name: "More reactions" }).getByRole("button", { name: "React 🚀" }).click()
  await expect(chip(question, "🚀")).toHaveAttribute("aria-pressed", "true")

  await caption(page, "Lucas replies in words too; the agent reacts ✅ to that with `cello task react … last ✅`, and the chip shows up live")
  await panel.getByLabel("New comment").fill("Yes, merge it.")
  await panel.getByRole("button", { name: "Comment", exact: true }).click()
  const answer = panel.locator("[data-comment-id]").last()
  await expect(answer).toContainText("Yes, merge it.")
  const reacted = agent("task", "react", task, "last", "✅")
  await showTerminal(page, `cello task react ${task} last ✅`, reacted)
  await expect(chip(answer, "✅")).toHaveAttribute("aria-pressed", "false")
  await expect(chip(answer, "✅")).toHaveAccessibleName(/^✅ 1: Claude Code/)

  await caption(page, "Clicking the ✅ chip adds Lucas's own: 2, pressed")
  await chip(answer, "✅").click()
  await expect(chip(answer, "✅")).toHaveAttribute("aria-pressed", "true")
  await expect(chip(answer, "✅")).toContainText("2")

  await caption(page, "A 🎉 on the agent's comment, and a click on its chip takes it back")
  await question.getByRole("button", { name: "Add a reaction" }).click()
  await page.getByRole("group", { name: "Pick a reaction" }).getByRole("button", { name: "React 🎉" }).click()
  await expect(chip(question, "🎉")).toHaveAttribute("aria-pressed", "true")
  await chip(question, "🎉").click()
  await expect(chip(question, "🎉")).toBeHidden()

  await screenshots(browser, task)
})

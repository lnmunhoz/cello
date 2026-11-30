// CEL-73: screenshots in comments. Lucas pastes (⌘V) a screenshot into a task's comment box in the task
// panel: a thumbnail shows under the box, the draft survives a reload, an × takes one out, and the sent
// comment shows it under its text, opening in the image modal. The agent's `cello task get` prints where
// the screenshot was saved. An agent attaches its own with `--attach`. Stills (light and dark) go to
// e2e/videos/.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type { Page } from "@playwright/test"
import { copyImage, hideTerminal, pngSize, showTerminal } from "./agentScreen.ts"
import { animationsSettled, caption, card, createProject, expect, taskPanel, test, uniqueKey } from "./fixtures.ts"
import { celloAs, SHOTS } from "./cli.ts"
import { isReview } from "./recording.ts"

test.beforeEach(() => {
  if (isReview(process.env)) test.setTimeout(240_000)
})

/** Pastes `file` from the clipboard into `box`, the way ⌘V does after a screenshot tool. */
const paste = async (page: Page, box: ReturnType<Page["getByLabel"]>, file: string) => {
  await copyImage(page, file)
  await box.focus()
  await page.keyboard.press("ControlOrMeta+V")
}

test("CEL-73: paste screenshots into comments in the task panel; thumbnails open in the image modal; the draft survives a reload; `cello task get` prints where each was saved; an agent attaches its own", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const key = uniqueKey("SHOT")
  const task = `${key}-1`
  const agent = celloAs(`e2e0comment-shots-${key}`)
  await createProject(page, "Comment screenshots", key)

  await caption(page, `An agent makes ${task}`)
  agent("task", "create", "Empty state for search", "--project", key, "--status", "Todo")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-e2e-shots-"))
  await expect(card(page, task)).toBeVisible()

  await caption(page, `Lucas opens ${task}: the comment box says it takes screenshots`)
  await card(page, task).click()
  const panel = taskPanel(page, task)
  const box = panel.getByLabel("New comment")
  await expect(panel.getByText("Paste or drop screenshots here")).toBeVisible()

  await caption(page, "He writes a comment and pastes a screenshot from the clipboard (⌘V)")
  await box.fill("The empty state overlaps the footer, see:")
  const overlap = path.join(dir, "overlap.png")
  await page.screenshot({ path: overlap, clip: { x: 0, y: 0, width: 640, height: 400 } })
  await paste(page, box, overlap)
  const drafts = panel.locator("img[data-pasted-screenshot]")
  await expect(drafts).toHaveCount(1)
  await expect(box).toHaveValue("The empty state overlaps the footer, see:")

  await caption(page, "A second one by mistake: the × takes it out before sending")
  const extra = path.join(dir, "extra.png")
  await page.screenshot({ path: extra, clip: { x: 0, y: 0, width: 320, height: 200 } })
  await paste(page, box, extra)
  await expect(drafts).toHaveCount(2)
  await panel.getByRole("button", { name: /^Remove / }).last().click()
  await expect(drafts).toHaveCount(1)

  await caption(page, "The draft survives a reload: the words and the screenshot are still there")
  await page.reload()
  await expect(taskPanel(page, task).getByLabel("New comment")).toHaveValue("The empty state overlaps the footer, see:")
  await expect(taskPanel(page, task).locator("img[data-pasted-screenshot]")).toHaveCount(1)

  await caption(page, "The thumbnail opens full size in the image modal")
  await taskPanel(page, task).getByRole("button", { name: /^Open / }).first().click()
  const modal = page.locator("[data-image-modal]")
  await expect(modal).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(modal).toBeHidden()

  await caption(page, "⌘Enter sends it: the comment shows the screenshot under its words")
  await taskPanel(page, task).getByLabel("New comment").focus()
  await page.keyboard.press("ControlOrMeta+Enter")
  const sent = taskPanel(page, task).locator("[data-comment-id]").last()
  await expect(sent).toContainText("The empty state overlaps the footer, see:")
  await expect(sent.locator("img[data-screenshot]")).toHaveCount(1)
  await expect(taskPanel(page, task).getByLabel("New comment")).toHaveValue("")
  await expect(taskPanel(page, task).locator("img[data-pasted-screenshot]")).toHaveCount(0)
  await sent.getByRole("button", { name: /^Open / }).click()
  await expect(modal).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(modal).toBeHidden()

  await caption(page, "The agent reads the task: `cello task get` has the comment, with the screenshot saved as a file")
  const got = agent("task", "get", task)
  await showTerminal(page, `cello task get ${task}`, got)
  expect(got).toContain("The empty state overlaps the footer, see:")
  const saved = /Screenshot: (\S+)/.exec(got)![1]!
  expect(saved).toContain("cello-comments")
  // The clipboard re-encodes an image, so compare what it shows: a PNG of the same size as the one copied.
  expect(pngSize(saved)).toEqual(pngSize(overlap))
  await expect(page.getByLabel("Agent terminal")).toContainText("Screenshot: ")
  await page.screenshot({ path: path.join(SHOTS, "cel-73-agent-task-get.png") })
  await hideTerminal(page)
  // Stills of the task panel's thread, light and dark, with nothing focused.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await taskPanel(page, task).getByRole("region", { name: "Comments" }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(SHOTS, "cel-73-task-panel-light.png") })
  await page.getByRole("button", { name: "Use dark theme" }).click()
  await expect(page.locator("html")).toHaveClass(/dark/)
  await animationsSettled(page)
  await page.screenshot({ path: path.join(SHOTS, "cel-73-task-panel-dark.png") })
  await page.getByRole("button", { name: "Use light theme" }).click()

  await caption(page, "The agent answers with its own screenshot: `cello task comment --attach`")
  const fixed = path.join(dir, "fixed.png")
  await page.screenshot({ path: fixed, clip: { x: 0, y: 0, width: 800, height: 500 } })
  const out = agent("task", "comment", task, "Fixed: the footer moves down now.", "--attach", fixed)
  await showTerminal(page, `cello task comment ${task} "Fixed: the footer moves down now." --attach fixed.png`, out)
  expect(out).toBe(`Commented on ${task} with 1 image`)
  const reply = taskPanel(page, task).locator("[data-comment-id]").last()
  await expect(reply).toContainText("Fixed: the footer moves down now.")
  await expect(reply.locator("img[data-screenshot]")).toHaveCount(1)
  await hideTerminal(page)
  await caption(page, "Screenshots in comments: pasted or attached, shown in the thread, and saved as files for the agent")
  fs.rmSync(dir, { recursive: true, force: true })
})

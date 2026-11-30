// CEL-160: the release that took a task live is a one-line event in its comment thread, after the comment
// it followed, linking to the Builds page. The test serves two real builds in turn: build B's changes name
// the task. Stills in light and dark go to e2e/videos/evidence/ (cel-160-release-*.png).
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { animationsSettled, caption, expect, hold, newCommandId, taskPanel, test } from "./fixtures.ts"
import { buildWeb, freePort, seed, startCello, still, stop, stopAll } from "./servedBuilds.ts"
import { openClient } from "../packages/client/test/support/promiseClient.ts"

/** The thread of `root` in order: each item is a comment, a line or a fold. */
const threadOf = (root: Locator) =>
  root.locator("[data-comment-id], [data-timeline-line], [data-timeline-fold]").evaluateAll((els) =>
    els.map((el) =>
      el.hasAttribute("data-comment-id") ? "comment" : el.hasAttribute("data-timeline-fold") ? "fold" : `line:${el.getAttribute("data-timeline-line")}`
    ))

/** Stills of `page` in light and dark: e2e/videos/evidence/cel-160-<name>-light.png and -dark. */
async function shoot(page: Page, name: string) {
  await page.mouse.move(1430, 890)
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark")
    await animationsSettled(page)
    await still(page, `cel-160-${name}-${theme}`)
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"))
}

// After the test, not after each: the review video holds the last screen while its context closes, and the served build must still be up.
test.afterAll(stopAll)

test("CEL-160: the release that took a task live is a line in its thread, linking to the Builds page", async ({ page }) => {
  test.setTimeout(240_000)
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cel160-builds-")))
  // Build A has nothing; build B's changes name CEL-1 (git isn't in the container, so the test writes them).
  const A = { commit: "aaaaaaa", dir: path.join(dir, "web-a") }
  const B = { commit: "bbbbbbb", dir: path.join(dir, "web-b") }
  buildWeb(A, [])
  buildWeb(B, ["merge: one timeline of comments and events (CEL-1)", "docs: what a build is"])
  const port = await freePort()
  const dataDir = fs.mkdtempSync(path.join(dir, "data-"))
  const a = await startCello(A, port, dataDir)
  await seed(port, "One timeline of comments and events")
  const client = await openClient(`ws://127.0.0.1:${port}/rpc`)
  const snapshot = await client.run((c) => c["snapshot.get"]({}))
  const taskId = snapshot.tasks.find((t) => t.key === "CEL-1")!.id
  await client.run((c) => c["comment.add"]({ commandId: newCommandId(), taskId, body: "Merged and deployed." }))
  await client.close()

  // The connection line ("Connecting…", "Reconnecting to the Cello server…") is gone before anything is shown.
  const connecting = page.getByRole("status").filter({ hasText: /connecting|reconnecting/i })
  await page.goto(`http://127.0.0.1:${port}/CEL/1`)
  const panel = taskPanel(page, "CEL-1")
  await expect(panel.locator("[data-comment-id]")).toHaveCount(1)
  await expect(connecting).toHaveCount(0)
  await caption(page, "Before the deploy, the thread has the comment and no release")
  await expect(panel.locator('[data-timeline-line="release"]')).toHaveCount(0)

  await caption(page, "Deploy build B, whose changes name CEL-1: the release is a line after the comment")
  await stop(a)
  await startCello(B, port, dataDir)
  // The tab reconnects to the new server and offers to reload; the release line shows without reloading.
  await expect(page.locator("[data-reload-bar]")).toBeVisible()
  await expect(connecting).toHaveCount(0)
  const release = panel.locator('[data-timeline-line="release"]')
  await expect(release).toHaveCount(1)
  await expect(release).toContainText(/Released in v\S+ · build #2/)
  expect(await threadOf(panel)).toEqual(["comment", "line:release"])
  await shoot(page, "release")

  await caption(page, "The release links to the Builds page")
  await release.getByRole("link").click()
  await expect(page).toHaveURL(/\/builds$/)
  // The Builds page has loaded, with build #2 (the release the line named) on it.
  const build = page.locator('[data-build-row="2"]')
  await expect(build).toBeVisible()
  await expect(build).toContainText("one timeline of comments and events")
  await expect(page.getByText("Loading builds…")).toHaveCount(0)
  await expect(connecting).toHaveCount(0)
  // The video ends on the loaded page: the caption holds it on screen before and after (review mode).
  await caption(page, "The Builds page has build #2, with what changed in it")
  await hold(page)
})

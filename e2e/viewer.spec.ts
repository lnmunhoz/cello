// CEL-12: screenshots, Cello pages and links open in the viewer side panel beside the board: a comment's
// attached screenshot and links in comments. CEL-44: a screenshot opens in the image modal first; its
// "Open in viewer" moves it to the viewer.
import * as fs from "node:fs"
import * as http from "node:http"
import type { AddressInfo } from "node:net"
import * as path from "node:path"
import type { Browser, Locator, Page } from "@playwright/test"
import { caption, card, column, createProject, expect, taskPanel, test, uniqueKey } from "./fixtures.ts"
import { SHOTS, taskWithScreenshot, WEB_URL } from "./cli.ts"

const viewerOf = (page: Page) => page.getByRole("complementary", { name: "Viewer" })

/** Opens `name`'s screenshot in the image modal, then in the viewer with the modal's "Open in viewer". */
async function openScreenshotInViewer(page: Page, within: Locator, name: string) {
  await within.getByRole("button", { name: `Open ${name}`, exact: true }).click()
  await page.getByRole("dialog", { name }).getByRole("button", { name: `Open ${name} in the viewer` }).click()
  await expect(page.getByRole("dialog")).toHaveCount(0)
}

/** Drags the viewer's left edge by `dx` px (negative: to the left, wider) with the mouse. */
async function dragEdge(page: Page, dx: number) {
  const handle = viewerOf(page).getByRole("separator", { name: "Resize viewer" })
  const box = (await handle.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 12 })
  await page.mouse.up()
}

/** `key`-1 open on the board with the viewer showing its screenshot, in an unrecorded window: e2e/videos/viewer-screenshot-<scheme>.png. */
async function screenshotViewer(browser: Browser, key: string, colorScheme: "light" | "dark") {
  const context = await browser.newContext({ baseURL: WEB_URL, viewport: { width: 1440, height: 900 }, colorScheme })
  const page = await context.newPage()
  await page.goto(`/${key}/1`)
  const panel = taskPanel(page, `${key}-1`)
  await openScreenshotInViewer(page, panel, "board.png")
  await expect(viewerOf(page).locator("img[data-viewer-image]")).toHaveJSProperty("complete", true)
  await page.screenshot({ path: path.join(SHOTS, `viewer-screenshot-${colorScheme}.png`) })
  await context.close()
}

test("CEL-12: a comment's screenshot opens in the viewer beside the task; it zooms, a site that can't be framed shows the fallback card; it resizes, keeps its width and closes", async ({ page, browser }) => {
  const key = uniqueKey("VWR")
  await createProject(page, "Viewer test", key)
  const dir = await taskWithScreenshot(page, key)
  await card(page, `${key}-1`).click()
  const panel = taskPanel(page, `${key}-1`)
  const viewer = viewerOf(page)
  await expect(viewer).toHaveCount(0)

  await caption(page, "Click the screenshot, then Open in viewer in the image modal: it opens in the viewer, fitted to the panel")
  await openScreenshotInViewer(page, panel, "board.png")
  await expect(viewer.getByRole("heading", { name: "board.png" })).toBeVisible()
  const image = viewer.locator("img[data-viewer-image]")
  await expect(image).toHaveJSProperty("naturalWidth", 1440)
  expect((await image.boundingBox())!.width).toBeLessThan(560)
  await expect(viewer.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("href", /\/attachments\/[^/]+$/)

  await caption(page, "Click the image to see it at full size, and again to fit it")
  await viewer.getByRole("button", { name: "Zoom to full size" }).click()
  await expect(viewer.getByRole("button", { name: "Fit to panel" })).toHaveAttribute("aria-pressed", "true")
  expect((await image.boundingBox())!.width).toBe(1440)
  await viewer.getByRole("button", { name: "Fit to panel" }).click()
  await expect(viewer.getByRole("button", { name: "Zoom to full size" })).toHaveAttribute("aria-pressed", "false")

  await caption(page, "Drag the viewer's left edge 200px to the left: it gets wider")
  const before = (await viewer.boundingBox())!.width
  expect(before).toBe(560)
  await dragEdge(page, -200)
  expect((await viewer.boundingBox())!.width).toBe(before + 200)

  await caption(page, "Esc closes it")
  await page.keyboard.press("Escape")
  await expect(viewer).toHaveCount(0)

  await caption(page, "Reload and open the screenshot in the viewer again: it keeps its width")
  await page.reload()
  await openScreenshotInViewer(page, panel, "board.png")
  await expect(viewer.getByRole("heading", { name: "board.png" })).toBeVisible()
  expect((await viewer.boundingBox())!.width).toBe(before + 200)

  await caption(page, "The close button closes it too")
  await viewer.getByRole("button", { name: "Close viewer" }).click()
  await expect(viewer).toHaveCount(0)

  await caption(page, "A GitHub link in a comment: GitHub can't be framed, so the viewer offers the browser instead")
  const pr = "https://github.com/lnmunhoz/cello/pull/10"
  await panel.getByLabel("New comment").fill(`The PR: ${pr}`)
  await panel.getByRole("button", { name: "Comment", exact: true }).click()
  await panel.locator("[data-comment-id]").getByRole("link", { name: pr }).click()
  const fallback = viewer.getByRole("region", { name: "Can't show this site" })
  await expect(fallback.getByRole("heading", { name: "This site can't be shown inside Cello" })).toBeVisible()
  await expect(fallback.getByRole("link", { name: "Open in browser" })).toHaveAttribute("href", pr)
  await expect(fallback).toContainText("The Cello desktop app shows any site in its built-in browser")
  await expect(viewer.locator("iframe")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(viewer).toHaveCount(0)

  // Stills for the report: the viewer with the screenshot, light and dark.
  await page.evaluate(() => localStorage.removeItem("cello:viewer-width"))
  for (const colorScheme of ["light", "dark"] as const) await screenshotViewer(browser, key, colorScheme)
  await caption(page, "Screenshots and links open beside the task")
  fs.rmSync(dir, { recursive: true, force: true })
})

test("CEL-12: on the board, a comment's screenshot opens the viewer in the task panel's place, Esc brings the task back, and links in comments (a Cello page, a dev server) open there too", async ({ page }) => {
  const key = uniqueKey("VWB")
  await createProject(page, "Viewer board test", key)
  const dir = await taskWithScreenshot(page, key)
  const viewer = viewerOf(page)

  await caption(page, "Open the card, then its screenshot in the viewer: the task moves to the main area, the viewer beside it")
  await card(page, `${key}-1`).click()
  const panel = taskPanel(page, `${key}-1`)
  await openScreenshotInViewer(page, panel, "board.png")
  await expect(viewer.getByRole("img", { name: "board.png" })).toBeVisible()
  await expect(panel).toHaveAttribute("data-placement", "page")
  await expect(page).toHaveURL(new RegExp(`/${key}/1\\?viewer=`))

  await caption(page, "Esc closes the viewer and brings the task back to the side panel, where it was")
  await page.keyboard.press("Escape")
  await expect(viewer).toHaveCount(0)
  await expect(panel).toHaveAttribute("data-placement", "side")
  await expect(panel.getByRole("button", { name: "Open board.png" })).toBeFocused()

  await caption(page, "A comment with a bare address: it's a link, and it opens in the viewer")
  const boardUrl = `${WEB_URL}/${key}/issues`
  await panel.getByLabel("New comment").fill(`The board is at ${boardUrl}.`)
  await panel.getByRole("button", { name: "Comment", exact: true }).click()
  const link = panel.locator("[data-comment-id]").getByRole("link", { name: boardUrl })
  await expect(link).toHaveAttribute("href", boardUrl)
  await link.click()
  await expect(viewer.getByRole("heading", { name: boardUrl.replace(/^http:\/\//, "") })).toBeVisible()

  await caption(page, "A Cello page shows inside the viewer without the sidebar")
  const frame = viewer.frameLocator("iframe")
  await expect(frame.locator(`[data-task-key="${key}-1"]`).first()).toBeVisible()
  await expect(frame.getByRole("navigation", { name: "Projects" })).toHaveCount(0)

  await caption(page, "Close the viewer: the task is back")
  await viewer.getByRole("button", { name: "Close viewer" }).click()
  await expect(viewer).toHaveCount(0)
  await expect(panel).toBeVisible()
  await expect(column(page, "Todo").locator(`[data-task-key="${key}-1"]`)).toBeVisible()

  await caption(page, "A link to another site that allows framing (a dev server): it shows in the viewer, with Open in browser at hand")
  const site = await framableSite()
  await panel.getByLabel("New comment").fill(`Preview: ${site.url}`)
  await panel.getByRole("button", { name: "Comment", exact: true }).click()
  await panel.locator("[data-comment-id]").getByRole("link", { name: site.url }).click()
  await expect(viewer.frameLocator("iframe").getByRole("heading", { name: "A dev server page" })).toBeVisible()
  await expect(viewer.getByText("Blank? Some sites can't be shown inside Cello.")).toBeVisible()
  await expect(viewer.getByRole("link", { name: "Open in browser" })).toHaveAttribute("href", site.url)
  await page.keyboard.press("Escape")
  await expect(viewer).toHaveCount(0)
  await caption(page, "Screenshots and comment links all open in the viewer")
  await site.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** A page on another origin that allows framing, like a local dev server. */
async function framableSite() {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    response.end(`<!doctype html><title>Dev server</title><body style="font:16px system-ui;padding:24px"><h1>A dev server page</h1></body>`)
  })
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve) })
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()) }),
  }
}

// The real `cello` CLI for the e2e tests, run from source against the e2e server as an agent would, and
// a few helpers the specs share.
import { spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect } from "./fixtures.ts"

const root = path.resolve(import.meta.dirname, "..")
const SERVER_PORT = Number(process.env.CELLO_E2E_SERVER_PORT ?? 4791)
export const WEB_URL = `http://localhost:${process.env.CELLO_WEB_PORT ?? 5199}`
/** Where the specs save stills for the report, next to the videos. */
export const SHOTS = path.join(import.meta.dirname, "videos")

/** The same as celloAs, but a failing command is returned, not thrown: its exit code, stdout and stderr. */
export const celloRun = (session: string | null, options: { readonly stdin?: string } = {}) => (...args: string[]) => {
  const result = spawnSync("bun", [path.join(root, "apps/cli/src/bin.ts"), ...args], {
    cwd: root,
    encoding: "utf8",
    input: options.stdin ?? "",
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      CELLO_PORT: String(SERVER_PORT),
      ...(session === null ? {} : { CLAUDE_CODE_SESSION_ID: session, CLAUDE_PID: String(process.pid) }),
    },
  })
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() }
}

/**
 * Runs the `cello` CLI from source against the e2e server, from a Claude Code thread `session` (its
 * source is "Claude Code"; null: no Claude Code in the environment, so "CLI"), with `stdin` piped in.
 */
export const celloAs = (session: string | null, options: { readonly stdin?: string } = {}) => (...args: string[]) => {
  const result = celloRun(session, options)(...args)
  if (result.status !== 0) throw new Error(`cello ${args.join(" ")} failed: ${result.stderr}`)
  return result.stdout
}

/** Runs the `cello` CLI from source as a Claude Code thread, against the e2e server: its changes read "Claude Code". */
export const cello = celloAs("e2e0agent-thread")

/** `key`-1, made by an agent, with a comment that attaches a screenshot of the page: board.png, 1440 px wide. Returns its folder, to delete. */
export async function taskWithScreenshot(page: Page, key: string, title = "Open the screenshot in the viewer") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-e2e-shot-"))
  await page.screenshot({ path: path.join(dir, "board.png") })
  cello("task", "create", title, "--project", key)
  cello("task", "comment", `${key}-1`, "The board as it was:", "--attach", path.join(dir, "board.png"))
  return dir
}

/** A real MP4 (a test pattern) at `file`. VP9 inside: Playwright's Chromium has no H.264. */
export const testVideo = (file: string) => {
  const ffmpeg = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=4:size=640x360:rate=25",
    "-c:v", "libvpx-vp9", "-deadline", "realtime", "-b:v", "0", "-crf", "40", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file,
  ])
  if (ffmpeg.status !== 0) throw new Error(`ffmpeg failed: ${ffmpeg.stderr}`)
}

/**
 * CEL-163: a page's content column starts at its scroll area's left edge plus the page padding (`px-8`, 32 px), at every
 * width: it never centres when the area is narrower than the column's cap.
 */
export async function expectLeftAligned(scroller: Locator, content: Locator) {
  const [area, list] = [(await scroller.boundingBox())!, (await content.boundingBox())!]
  expect(list.x - area.x).toBe(32)
}

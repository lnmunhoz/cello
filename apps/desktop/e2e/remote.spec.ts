// A board on another machine (CEL-237) end to end: the built Electron app with a temp HOME whose
// ~/.config/cello/config.json names the board, as `cello remote set` writes it. The app must start no server of its
// own (the data would split), send the token as the board's cookie, and trust only the pinned root for its host.
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as https from "node:https"
import type * as net from "node:net"
import * as path from "node:path"
import { expect, test, type ElectronApplication, type Page } from "@playwright/test"
import { TEST_INTERMEDIATE, TEST_LEAF, TEST_LEAF_KEY, TEST_OTHER_ROOT, TEST_ROOT } from "@cello/host/testing/tls"
import { recordWindow, screenshotWindow, type Recording } from "./recorder.ts"
import { appPages, CELLO_BIN, cleanup, launchApp, SCREENSHOTS_DIR, serverStatus, sidebarSettings, slug, startCello, tempDir, VIDEOS_DIR } from "./support.ts"

let recording: Recording | null = null

test.afterEach(async () => {
  await recording?.stop()
  recording = null
  await cleanup()
})

const token = () => crypto.randomBytes(32).toString("hex")

/** A temp HOME with ~/.config/cello/config.json naming `board`, mode 600. */
const homeWith = (board: { url: string; token: string; ca?: string }) => {
  const home = tempDir("cello-desktop-home-")
  const file = path.join(home, ".config/cello/config.json")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(board), { mode: 0o600 })
  return home
}

/** A `cello` that records each run in `marker` before running the real one: the app must never run it here. */
const watchedCello = () => {
  const dir = tempDir("cello-desktop-bin-")
  const marker = path.join(dir, "ran")
  const bin = path.join(dir, "cello")
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${marker}"\nexec "${CELLO_BIN}" "$@"\n`, { mode: 0o755 })
  return { bin, marker }
}

/** The board view while it shows a message (starting up, or why it couldn't open the board). */
const messageView = async (app: ElectronApplication): Promise<Page> => {
  while (app.windows().length < 4) await app.waitForEvent("window")
  return Promise.any(app.windows().map((page) => page.waitForURL((url) => url.protocol === "data:", { waitUntil: "commit" }).then(() => page)))
}

/**
 * An https board stand-in on localhost, its certificate signed by the test intermediate under TEST_ROOT (which no
 * system store trusts): it answers every request with a small page and records each request's path and cookie.
 */
const httpsBoard = async () => {
  const requests: Array<{ path: string; cookie: string }> = []
  const server = https.createServer({ key: TEST_LEAF_KEY, cert: TEST_LEAF + TEST_INTERMEDIATE }, (request, response) => {
    requests.push({ path: request.url ?? "", cookie: request.headers.cookie ?? "" })
    if (request.url === "/auth/check") return response.writeHead(204).end()
    response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Pinned board</title><p>The pinned board</p>")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const sockets = new Set<net.Socket>()
  server.on("secureConnection", (socket) => {
    sockets.add(socket)
    socket.once("close", () => sockets.delete(socket))
  })
  const port = (server.address() as net.AddressInfo).port
  return {
    url: `https://localhost:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy()
        server.close(() => resolve())
      }),
  }
}

test("CEL-237: a board on another machine: the app starts no server, opens it with its token, and Settings says how to switch back", async ({}, testInfo) => {
  const secret = token()
  const remote = await startCello(tempDir("cello-board-remote-"), { token: secret })
  const home = homeWith({ url: remote.url, token: secret })
  const { bin, marker } = watchedCello()
  const app = await launchApp({ HOME: home, CELLO_DESKTOP_USER_DATA: tempDir("cello-desktop-user-"), CELLO_BIN: bin })
  recording = recordWindow(app, path.join(VIDEOS_DIR, `${slug(testInfo.title)}.mp4`))
  const { board } = await appPages(app, remote.url)

  await recording.caption(`The board at ${remote.url}, opened with the token from ~/.config/cello/config.json`)
  // The sidebar shows only once the board's data came over the WebSocket, which needs the token.
  await sidebarSettings(board).click()
  expect(new URL(board.url()).origin).toBe(remote.url)
  const section = board.getByRole("region", { name: "Board" })
  await expect(section).toContainText(`This app opens the board at ${remote.url}`)
  await expect(section).toContainText("cello remote clear")
  await expect(section.getByLabel("Board folder")).toHaveCount(0)
  expect(await serverStatus(app)).toBe(`Board: ${remote.url}`)
  await screenshotWindow(app, path.join(SCREENSHOTS_DIR, "remote-board-settings.png"))

  await recording.caption("No server of the app's own: its cello never ran, and there's no ~/.cello or lock")
  expect(fs.existsSync(marker)).toBe(false)
  expect(fs.existsSync(path.join(home, ".cello"))).toBe(false)

  await recording.stop()
  recording = null
  // A board the app didn't start is never stopped, and quitting asks nothing.
  await app.close()
  expect(fs.existsSync(marker)).toBe(false)
})

test("CEL-237: an https board's certificate must chain to the pinned root: the right one opens, another root's is refused before any request", async () => {
  const pinned = await httpsBoard()
  const secret = token()
  const userData = tempDir("cello-desktop-user-")

  // TEST_ROOT pinned: the board opens though Chromium trusts no such root, and its first request carries the cookie.
  const trusted = await launchApp({ HOME: homeWith({ url: pinned.url, token: secret, ca: TEST_ROOT }), CELLO_DESKTOP_USER_DATA: userData })
  const { board } = await appPages(trusted, pinned.url)
  await expect(board.locator("p")).toHaveText("The pinned board")
  expect(pinned.requests.map((request) => request.path)).toEqual(expect.arrayContaining(["/auth/check", "/"]))
  for (const request of pinned.requests) expect(request.cookie).toBe(`cello_token=${secret}`)
  await screenshotWindow(trusted, path.join(SCREENSHOTS_DIR, "remote-board-pinned.png"))
  await trusted.close()

  // Another root with the same name pinned: the app refuses the certificate, so the board never sees a request.
  const before = pinned.requests.length
  const refused = await launchApp({ HOME: homeWith({ url: pinned.url, token: secret, ca: TEST_OTHER_ROOT }), CELLO_DESKTOP_USER_DATA: userData })
  const message = await messageView(refused)
  await expect(message.locator("body > p")).toContainText(`Can't reach the board at ${pinned.url}`)
  await screenshotWindow(refused, path.join(SCREENSHOTS_DIR, "remote-board-wrong-root.png"))
  expect(pinned.requests.length).toBe(before)
  await refused.close()
  await pinned.close()
})

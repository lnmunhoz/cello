// A board on another machine (CEL-237) end to end: the built Electron app with a temp HOME whose
// ~/.config/cello/config.json names the board, as `cello remote set` writes it. The app must start no server of its
// own (the data would split), send the token as an Authorization header to the board's origins only (never as a
// cookie, which every port on the host would get), and trust only the pinned root for its host.
import * as crypto from "node:crypto"
import { EventEmitter } from "node:events"
import * as fs from "node:fs"
import type * as http from "node:http"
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

/**
 * A `cello` that records each run's arguments in `marker` before running the real one. Here the app may run it only as
 * `chat serve` (Cello chat, CEL-153, which Settings → Chat starts and which reads the same config.json): never to start
 * a server.
 */
const watchedCello = () => {
  const dir = tempDir("cello-desktop-bin-")
  const marker = path.join(dir, "ran")
  const bin = path.join(dir, "cello")
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${marker}"\nexec "${CELLO_BIN}" "$@"\n`, { mode: 0o755 })
  return { bin, marker }
}

/** Every run in `marker` that wasn't Cello chat's `chat serve`. */
const runsBesidesChat = (marker: string) =>
  fs.existsSync(marker) ? fs.readFileSync(marker, "utf8").split("\n").filter((run) => run !== "" && run !== "chat serve") : []

/** The board view while it shows a message (starting up, or why it couldn't open the board). */
const messageView = async (app: ElectronApplication): Promise<Page> => {
  while (app.windows().length < 4) await app.waitForEvent("window")
  return Promise.any(app.windows().map((page) => page.waitForURL((url) => url.protocol === "data:", { waitUntil: "commit" }).then(() => page)))
}

/**
 * An https server on localhost, its certificate signed by the test intermediate under TEST_ROOT (which no system store
 * trusts). It answers /auth/check with 204 and anything else with `page(url)`, and records each request's path and
 * auth headers, WebSocket upgrades included (it takes none). `arrived(path)` settles once a request for `path` came.
 */
const httpsServer = async (page: (url: string) => string = () => "") => {
  const requests: Array<{ path: string; authorization: string; cookie: string }> = []
  const events = new EventEmitter()
  const seen = (request: http.IncomingMessage) => {
    requests.push({ path: request.url ?? "", authorization: request.headers.authorization ?? "", cookie: request.headers.cookie ?? "" })
    events.emit("request")
  }
  const server = https.createServer({ key: TEST_LEAF_KEY, cert: TEST_LEAF + TEST_INTERMEDIATE }, (request, response) => {
    seen(request)
    if (request.url === "/auth/check") return response.writeHead(204).end()
    response.writeHead(200, { "content-type": "text/html" }).end(page(url))
  })
  server.on("upgrade", (request: http.IncomingMessage, socket: net.Socket) => {
    seen(request)
    socket.destroy()
  })
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve) })
  const sockets = new Set<net.Socket>()
  server.on("secureConnection", (socket) => {
    sockets.add(socket)
    socket.once("close", () => sockets.delete(socket))
  })
  const url = `https://localhost:${(server.address() as net.AddressInfo).port}`
  return {
    url,
    requests,
    arrived: (path: string) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (!requests.some((request) => request.path === path)) return
          events.off("request", check)
          resolve()
        }
        events.on("request", check)
        check()
      }),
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

  await recording.caption("No server of the app's own: its cello ran only as chat serve, and there's no ~/.cello or lock")
  expect(runsBesidesChat(marker)).toEqual([])
  expect(fs.existsSync(path.join(home, ".cello"))).toBe(false)

  await recording.stop()
  recording = null
  // A board the app didn't start is never stopped, and quitting asks nothing.
  await app.close()
  expect(runsBesidesChat(marker)).toEqual([])
})

test("CEL-237: an https board's certificate must chain to the pinned root: the right one opens, another root's is refused before any request", async () => {
  // Another port on the board's host, which the board's page loads an image from: it must never see the token. Its
  // pages frame the board, as a site in the panel could.
  let boardUrl = ""
  const other = await httpsServer(() => `<!doctype html><title>Another site</title><iframe src="${boardUrl}/framed"></iframe>`)
  const pinned = await httpsServer((url) =>
    `<!doctype html><title>Pinned board</title><p>The pinned board</p><img src="${other.url}/pixel.png">` +
    `<script>new WebSocket("${url.replace("https:", "wss:")}/rpc")</script>`)
  boardUrl = pinned.url
  const secret = token()
  const userData = tempDir("cello-desktop-user-")

  // TEST_ROOT pinned: the board opens though Chromium trusts no such root, and every request to it, the WebSocket
  // upgrade too, carries the token as a header; the other port gets neither the header nor a cookie.
  const trusted = await launchApp({ HOME: homeWith({ url: pinned.url, token: secret, ca: TEST_ROOT }), CELLO_DESKTOP_USER_DATA: userData })
  const { board } = await appPages(trusted, pinned.url)
  await expect(board.locator("p")).toHaveText("The pinned board")
  await Promise.all([pinned.arrived("/rpc"), other.arrived("/pixel.png")])
  expect(pinned.requests.map((request) => request.path)).toEqual(expect.arrayContaining(["/auth/check", "/", "/rpc"]))
  for (const request of pinned.requests) expect(request).toMatchObject({ authorization: `Bearer ${secret}`, cookie: "" })
  for (const request of other.requests) expect(request).toMatchObject({ authorization: "", cookie: "" })
  await screenshotWindow(trusted, path.join(SCREENSHOTS_DIR, "remote-board-pinned.png"))

  // Another site in the panel frames the board: that request carries no token.
  await board.evaluate((url) => window.celloDesktop!.openPanel(url, "Another site"), `${other.url}/framer`)
  await pinned.arrived("/framed")
  expect(other.requests.map((request) => request.path)).toContain("/framer")
  expect(pinned.requests.find((request) => request.path === "/framed")).toEqual({ path: "/framed", authorization: "", cookie: "" })
  await trusted.close()

  // Another root with the same name pinned: the app refuses the certificate, so the board never sees a request.
  const before = pinned.requests.length
  const refused = await launchApp({ HOME: homeWith({ url: pinned.url, token: secret, ca: TEST_OTHER_ROOT }), CELLO_DESKTOP_USER_DATA: userData })
  const message = await messageView(refused)
  await expect(message.locator("body > p")).toContainText(`Can't reach the board at ${pinned.url}`)
  await screenshotWindow(refused, path.join(SCREENSHOTS_DIR, "remote-board-wrong-root.png"))
  expect(pinned.requests.length).toBe(before)
  await refused.close()
  await Promise.all([pinned.close(), other.close()])
})

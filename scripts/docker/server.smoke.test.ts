// The self-hosting image (docker/server.Dockerfile, CEL-237) as the box runs it: a token, a data folder of its
// own, the board's banner, and the token checked on /rpc and /mcp (CEL-239). It needs Docker and a built image, so it runs only
// from `bun run test:docker:server`, which builds the image for this machine and names it in
// CELLO_SERVER_IMAGE; `bun run test` skips it.
import { spawn, spawnSync } from "node:child_process"
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { UNDER_LOAD } from "../../apps/cli/test/integration/underLoad.ts"

const image = process.env.CELLO_SERVER_IMAGE
const token = crypto.randomBytes(32).toString("hex")

const docker = (...args: string[]) => {
  const result = spawnSync("docker", args, { encoding: "utf8" })
  if (result.status !== 0) throw new Error(`docker ${args[0]} failed: ${result.stderr}`)
  return result.stdout.trim()
}

/** Resolves with the container's output up to the banner, read from `docker logs -f` as it comes. */
const banner = (id: string) =>
  new Promise<string>((resolve, reject) => {
    const logs = spawn("docker", ["logs", "-f", id], { stdio: ["ignore", "pipe", "pipe"] })
    let text = ""
    const read = (chunk: Buffer) => {
      text += chunk.toString()
      if (/Cello is running at .*\n/.test(text)) {
        logs.kill()
        resolve(text)
      }
    }
    logs.stdout.on("data", read)
    logs.stderr.on("data", read)
    logs.on("exit", () => reject(new Error(`The container stopped before its banner:\n${text}`)))
  })

describe.skipIf(!image)("the server image", () => {
  let id = ""
  let dataDir = ""
  let url = ""

  // A container start is a real process, so UNDER_LOAD. Measured on an M-series Mac with OrbStack (Dec 1): 0.4 s at
  // load average ~12, up to 3.3 s at ~15 with a desktop e2e run alongside.
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-image-"))
    fs.chmodSync(dataDir, 0o777) // the image runs as uid 1000, which may not own the folder on Linux
    id = docker(
      "run", "-d", "-e", `CELLO_SERVER_TOKEN=${token}`, "-e", "CELLO_ALLOWED_HOSTS=cello.box",
      "-v", `${dataDir}:/data`, "-p", "127.0.0.1::4747", image!,
    )
    url = `http://${docker("port", id, "4747/tcp").split("\n")[0]}`
    expect(await banner(id)).toContain("Cello is running at http://0.0.0.0:4747 (data in /data)")
  }, UNDER_LOAD.timeout)

  afterAll(() => {
    if (id) docker("rm", "-f", id)
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
  })

  it("refuses /rpc without the token", async () => {
    const response = await fetch(`${url}/rpc`, { headers: { host: "cello.box" } })
    expect(response.status).toBe(401)
  })

  it("lets the token through on an allowed host", async () => {
    const response = await fetch(`${url}/rpc`, { headers: { host: "cello.box", authorization: `Bearer ${token}` } })
    expect([401, 403]).not.toContain(response.status)
  })

  /** A JSON-RPC POST to /mcp on the allowed host, as mcpproxy sends one. */
  const mcp = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/mcp`, {
      method: "POST",
      headers: { host: "cello.box", "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(body),
    })

  it("refuses /mcp without the token", async () => {
    const response = await mcp({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} })
    expect(response.status).toBe(401)
  })

  it("lists the MCP tools with the token", async () => {
    const protocolVersion = "2025-11-25"
    const auth = { authorization: `Bearer ${token}` }
    const started = await mcp({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion, capabilities: {}, clientInfo: { name: "smoke", version: "1.0.0" } },
    }, auth)
    expect(started.status).toBe(200)
    const headers = { ...auth, "mcp-session-id": started.headers.get("mcp-session-id") ?? "", "mcp-protocol-version": protocolVersion }
    expect((await mcp({ jsonrpc: "2.0", method: "notifications/initialized" }, headers)).status).toBe(202)
    const listed = await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, headers)
    const text = await listed.text()
    // A JSON body, or an event stream whose data line is the answer.
    const json = listed.headers.get("content-type")?.includes("event-stream") ? text.split("\n").find((l) => l.startsWith("data:"))!.slice(5) : text
    expect((JSON.parse(json) as { result: { tools: unknown[] } }).result.tools).toHaveLength(20)
  })

  it("keeps the board in the data folder", () => {
    expect(fs.existsSync(path.join(dataDir, "cello.db"))).toBe(true)
  })
})

// The self-hosting image (docker/server.Dockerfile, CEL-237) as the box runs it: a token, a data folder of its
// own, the board's banner, and the token checked on /rpc. It needs Docker and a built image, so it runs only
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

  it("keeps the board in the data folder", () => {
    expect(fs.existsSync(path.join(dataDir, "cello.db"))).toBe(true)
  })
})

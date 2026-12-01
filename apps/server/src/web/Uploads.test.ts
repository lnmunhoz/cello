// POST /uploads as a fetch handler: a body that breaks off or can't be read is the client's fault (400), not a
// server defect. A real socket can't show it: the client that breaks the body off is gone before the answer.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as HttpRouter from "effect/http/HttpRouter"
import { afterEach, describe, expect, it } from "vitest"
import * as AssetStore from "../attachment/AssetStore.ts"
import { makeUploads } from "../upload/Uploads.ts"
import { staging } from "./Uploads.ts"

let dir: string
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe("POST /uploads", () => {
  it("answers 400 for a body that breaks off", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-test-"))
    const { handler, dispose } = HttpRouter.toWebHandler(staging(makeUploads(AssetStore.make({ dir }))))
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new Uint8Array([1])),
      pull: (controller) => controller.error(new Error("connection reset")),
    })
    const response = await handler(new Request("http://127.0.0.1/uploads?name=a.txt", { method: "POST", body, duplex: "half" } as RequestInit))
    await dispose()
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: "Invalid" })
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

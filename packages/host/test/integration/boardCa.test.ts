// findBoardRoot against real servers on 127.0.0.1 with the test certificates: what `cello remote set` pins.
import { X509Certificate } from "node:crypto"
import * as net from "node:net"
import { describe, expect, it } from "vitest"
import { findBoardRoot } from "../../src/boardCa.ts"
import { TEST_INTERMEDIATE, TEST_LEAF, TEST_LEAF_KEY, TEST_OTHER_ROOT, TEST_ROOT } from "../../src/testing/tls.ts"

const withBoard = async (run: (url: string) => Promise<void>) => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    tls: { cert: `${TEST_LEAF}${TEST_INTERMEDIATE}`, key: TEST_LEAF_KEY },
    fetch: () => new Response("ok"),
  })
  try {
    await run(`https://127.0.0.1:${server.port}`)
  } finally {
    await server.stop(true)
  }
}

describe("findBoardRoot", () => {
  it("is the root added on this machine that signed the board's chain, as PEM", () =>
    withBoard(async (url) => {
      expect(await findBoardRoot(url, { system: [TEST_OTHER_ROOT, TEST_ROOT], bundled: [TEST_OTHER_ROOT] })).toBe(new X509Certificate(TEST_ROOT).toString())
    }))

  // Off the tailnet, cello.box is whoever owns the public name; a public CA's certificate proves nothing.
  it("refuses a board only a public root (one Bun bundles) signs", () =>
    withBoard(async (url) => {
      for (const system of [[TEST_ROOT], [], [TEST_OTHER_ROOT, TEST_ROOT]]) {
        await expect(findBoardRoot(url, { system, bundled: [TEST_ROOT] })).rejects.toThrow(
          "The board's certificate is signed by a public CA (CN=Cello Test Root). Cello pins only a private root; pass --ca <file> if you really mean it.",
        )
      }
    }))

  it("refuses a board no trusted root signs, with the TLS error", () =>
    withBoard(async (url) => {
      await expect(findBoardRoot(url, { system: [TEST_OTHER_ROOT], bundled: [] })).rejects.toThrow(`No certificate this Mac trusts signed ${url}'s`)
    }))

  it("gives up on a server that accepts but never answers the handshake", async () => {
    const accepted: Array<net.Socket> = []
    const server = net.createServer((socket) => void accepted.push(socket))
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve)
    })
    const url = `https://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    try {
      await expect(findBoardRoot(url, { system: [TEST_ROOT], bundled: [] }, 50)).rejects.toThrow(`Can't reach ${url} (timed out), so nothing was saved.`)
      expect(accepted).toHaveLength(1)
    } finally {
      for (const socket of accepted) socket.destroy()
      await new Promise((resolve) => {
        server.close(resolve)
      })
    }
  })
})

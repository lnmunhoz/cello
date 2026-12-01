// findBoardRoot against a real TLS server on 127.0.0.1 with the test certificates: what `cello remote set` pins.
import { X509Certificate } from "node:crypto"
import { describe, expect, it } from "vitest"
import { findBoardRoot } from "../../src/boardCa.ts"
import { TEST_INTERMEDIATE, TEST_LEAF, TEST_LEAF_KEY, TEST_OTHER_ROOT, TEST_ROOT } from "../../src/testing/tls.ts"


const withBoard = async (use: (url: string) => Promise<void>) => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    tls: { cert: `${TEST_LEAF}${TEST_INTERMEDIATE}`, key: TEST_LEAF_KEY },
    fetch: () => new Response("ok"),
  })
  try {
    await use(`https://127.0.0.1:${server.port}`)
  } finally {
    await server.stop(true)
  }
}

describe("findBoardRoot", () => {
  it("is the trusted root that signed the board's chain, as PEM", () =>
    withBoard(async (url) => {
      expect(await findBoardRoot(url, [TEST_OTHER_ROOT, TEST_ROOT])).toBe(new X509Certificate(TEST_ROOT).toString())
    }))

  it("refuses a board no trusted root signs, with the TLS error", () =>
    withBoard(async (url) => {
      await expect(findBoardRoot(url, [TEST_OTHER_ROOT])).rejects.toThrow(`No certificate this Mac trusts signed ${url}'s`)
    }))
})

import { describe, expect, it } from "vitest"
import { TEST_CLIENT_LEAF, TEST_CLIENT_ROOT, TEST_INTERMEDIATE, TEST_LEAF, TEST_OTHER_ROOT, TEST_ROOT } from "@cello/host/testing/tls"
import { ACCEPT, boardCertificateCheck, REJECT, USE_CHROMIUM } from "./boardCertificate.ts"

/** The chain as Electron hands it to a verify proc: leaf first, each certificate's issuer in `issuerCert`. */
const chain = (...pems: string[]) =>
  pems.reduceRight<{ data: string; issuerCert?: unknown } | undefined>((issuerCert, data) => ({ data, issuerCert }), undefined)!

const served = chain(TEST_LEAF, TEST_INTERMEDIATE)

// The chain checks themselves are @cello/host/boardCa's chainsTo; this is the Electron side.
describe("boardCertificateCheck: a remote board's certificate must chain to the root `cello remote set` pinned (CEL-237)", () => {
  const pinned = boardCertificateCheck({ httpUrl: "https://localhost:8443", ca: TEST_ROOT })

  it("accepts the board's certificate when it chains to the pinned root, whether Chromium trusts that root or not", () => {
    expect(pinned({ hostname: "localhost", certificate: served })).toBe(ACCEPT)
    expect(boardCertificateCheck({ httpUrl: "https://127.0.0.1", ca: TEST_ROOT })({ hostname: "127.0.0.1", certificate: served })).toBe(ACCEPT)
    expect(pinned({ hostname: "localhost", certificate: chain(TEST_LEAF, TEST_ROOT, TEST_INTERMEDIATE) })).toBe(ACCEPT)
  })

  it("rejects one signed by another root, one with a link missing, and one it can't read", () => {
    expect(boardCertificateCheck({ httpUrl: "https://localhost:8443", ca: TEST_OTHER_ROOT })({ hostname: "localhost", certificate: served })).toBe(REJECT)
    expect(pinned({ hostname: "localhost", certificate: chain(TEST_LEAF) })).toBe(REJECT)
    expect(pinned({ hostname: "localhost", certificate: chain("not a certificate") })).toBe(REJECT)
    // Named right and signed by the pinned root, but only for client authentication.
    expect(boardCertificateCheck({ httpUrl: "https://localhost", ca: TEST_CLIENT_ROOT })({ hostname: "localhost", certificate: chain(TEST_CLIENT_LEAF) })).toBe(REJECT)
  })

  it("decides the board's host with or without a trailing dot, on either side, so localhost. can't skip the pin", () => {
    expect(pinned({ hostname: "localhost.", certificate: served })).toBe(ACCEPT)
    expect(pinned({ hostname: "localhost.", certificate: chain(TEST_LEAF) })).toBe(REJECT)
    expect(boardCertificateCheck({ httpUrl: "https://localhost.:8443", ca: TEST_ROOT })({ hostname: "localhost", certificate: served })).toBe(ACCEPT)
  })

  it("leaves every other host, and a board with no pinned root, to Chromium's own verification", () => {
    expect(pinned({ hostname: "example.com", certificate: served })).toBe(USE_CHROMIUM)
    expect(boardCertificateCheck({ httpUrl: "http://box:4747", ca: undefined })({ hostname: "box", certificate: served })).toBe(USE_CHROMIUM)
  })
})

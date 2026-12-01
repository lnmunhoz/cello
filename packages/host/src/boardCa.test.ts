import { X509Certificate } from "node:crypto"
import { describe, expect, it } from "vitest"
import { bareHost, chainsTo, describeCa, linkedChain, parseCa, parseRootCa, rootOf } from "./boardCa.ts"
import { TEST_CLIENT_LEAF, TEST_CN_ONLY_LEAF, TEST_CN_ONLY_ROOT, TEST_CLIENT_ROOT, TEST_INTERMEDIATE, TEST_LEAF, TEST_OTHER_ROOT, TEST_ROOT, TEST_SELF_SIGNED_LEAF } from "./testing/tls.ts"

const x509 = (pem: string) => new X509Certificate(pem)
const [root, other, intermediate, leaf] = [TEST_ROOT, TEST_OTHER_ROOT, TEST_INTERMEDIATE, TEST_LEAF].map(x509) as [X509Certificate, X509Certificate, X509Certificate, X509Certificate]

describe("rootOf", () => {
  it("is the trusted root that issued the top of the chain, by subject and signature", () => {
    // The other root has the same subject: only the signature tells them apart.
    expect(rootOf([leaf, intermediate], [other, root])?.fingerprint256).toBe(root.fingerprint256)
    expect(rootOf([leaf, intermediate], [other])).toBeUndefined()
    expect(rootOf([leaf, intermediate], [])).toBeUndefined()
  })

  it("is the top itself when the server sent the root too and it's trusted", () => {
    expect(rootOf([leaf, intermediate, root], [other, root])?.fingerprint256).toBe(root.fingerprint256)
    expect(rootOf([leaf, intermediate, root], [other])).toBeUndefined()
  })

  it("never takes the leaf or the intermediate as the root", () => {
    expect(rootOf([leaf, intermediate], [intermediate, leaf])).toBeUndefined()
    expect(rootOf([], [root])).toBeUndefined()
  })
})

describe("chainsTo: does a chain the peer sent prove the host, under one of the roots?", () => {
  const now = Date.now()

  it("is true for the leaf, then whatever signed it up to a root, in whatever order they came", () => {
    expect(chainsTo([leaf, intermediate], [root], now, "localhost")).toBe(true)
    expect(chainsTo([leaf, intermediate], [root], now, "127.0.0.1")).toBe(true)
    expect(chainsTo([leaf, root, intermediate], [root], now, "localhost")).toBe(true)
    expect(chainsTo([leaf, other, intermediate], [root], now, "localhost")).toBe(true)
  })

  it("is false under another root, one with the same subject included, or with a link missing", () => {
    expect(chainsTo([leaf, intermediate], [other], now, "localhost")).toBe(false)
    expect(chainsTo([leaf], [root], now, "localhost")).toBe(false)
    expect(chainsTo([], [root], now, "localhost")).toBe(false)
  })

  it("is false for another name, out of date, or a leaf not for servers", () => {
    expect(chainsTo([leaf, intermediate], [root], now, "cello.box")).toBe(false)
    expect(chainsTo([leaf, intermediate], [root], Date.UTC(2300, 0, 1), "localhost")).toBe(false)
    expect(chainsTo([leaf, intermediate], [root], Date.UTC(2000, 0, 1), "localhost")).toBe(false)
    // Named right and signed by the pinned root, but its extended key usage is client authentication only.
    expect(chainsTo([x509(TEST_CLIENT_LEAF)], [x509(TEST_CLIENT_ROOT)], now, "localhost")).toBe(false)
    // Only its subject CN says localhost: a name counts only as a subject alt name.
    expect(chainsTo([x509(TEST_CN_ONLY_LEAF)], [x509(TEST_CN_ONLY_ROOT)], now, "localhost")).toBe(false)
  })

  it("never takes the intermediate as a server, nor a pinned certificate that isn't a CA as the root", () => {
    expect(chainsTo([intermediate], [root], now, "localhost")).toBe(false)
    // Self-signed, named right and for servers: everything but CA:TRUE.
    expect(chainsTo([x509(TEST_SELF_SIGNED_LEAF)], [x509(TEST_SELF_SIGNED_LEAF)], now, "localhost")).toBe(false)
  })
})

describe("linkedChain", () => {
  it("is each certificate once, leaf first, following the links the TLS stack hands over", () => {
    type Link = { pem: string; next?: Link }
    const top: Link = { pem: TEST_ROOT }
    top.next = top // a self-signed root may list itself as its issuer
    const sent: Link = { pem: TEST_LEAF, next: { pem: TEST_INTERMEDIATE, next: top } }
    expect(linkedChain(sent, (l) => l.pem, (l) => l.next).map((c) => c.fingerprint256)).toEqual([leaf, intermediate, root].map((c) => c.fingerprint256))
    expect(linkedChain(undefined, (l: Link) => l.pem, (l) => l.next)).toEqual([])
  })
})

describe("bareHost", () => {
  it("is the host in lowercase, without an IPv6 address's brackets or a fully qualified name's trailing dot", () => {
    expect(bareHost("[::1]")).toBe("::1")
    expect(bareHost("Cello.Box.")).toBe("cello.box")
    expect(bareHost("cello.box")).toBe("cello.box")
  })
})

describe("parseCa", () => {
  it("is the certificate as PEM, or null for anything else", () => {
    expect(parseCa(`\n${TEST_ROOT}\n`)).toBe(root.toString())
    expect(parseCa("not a certificate")).toBeNull()
    expect(parseCa("")).toBeNull()
  })
})

describe("parseRootCa (--ca)", () => {
  it("is the one root CA in the file, as PEM", () => {
    expect(parseRootCa(`\n${TEST_ROOT}\n`)).toEqual({ ca: root.toString() })
  })

  it("refuses a file with no certificate or more than one", () => {
    expect(parseRootCa("junk")).toEqual({ problem: "--ca must hold exactly one certificate, the root CA; this file has 0." })
    expect(parseRootCa(`${TEST_ROOT}${TEST_INTERMEDIATE}`)).toEqual({ problem: "--ca must hold exactly one certificate, the root CA; this file has 2." })
  })

  it("refuses a certificate that isn't a self-signed CA, like the intermediate or the leaf", () => {
    expect(parseRootCa(TEST_INTERMEDIATE)).toEqual({ problem: "--ca must be a root CA (self-signed, CA:TRUE); CN=Cello Test Intermediate isn't one." })
    expect(parseRootCa(TEST_LEAF)).toEqual({ problem: "--ca must be a root CA (self-signed, CA:TRUE); CN=127.0.0.1 isn't one." })
  })
})

describe("describeCa", () => {
  it("is the subject and the SHA-256 fingerprint", () => {
    expect(describeCa(TEST_ROOT)).toBe(`CN=Cello Test Root (SHA-256 ${root.fingerprint256})`)
  })
})

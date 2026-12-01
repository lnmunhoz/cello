import { X509Certificate } from "node:crypto"
import { describe, expect, it } from "vitest"
import { describeCa, parseCa, rootOf } from "./boardCa.ts"
import { TEST_INTERMEDIATE, TEST_LEAF, TEST_OTHER_ROOT, TEST_ROOT } from "./testing/tls.ts"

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

describe("parseCa", () => {
  it("is the certificate as PEM, or null for anything else", () => {
    expect(parseCa(`\n${TEST_ROOT}\n`)).toBe(root.toString())
    expect(parseCa("not a certificate")).toBeNull()
    expect(parseCa("")).toBeNull()
  })
})

describe("describeCa", () => {
  it("is the subject and the SHA-256 fingerprint", () => {
    expect(describeCa(TEST_ROOT)).toBe(`CN=Cello Test Root (SHA-256 ${root.fingerprint256})`)
  })
})

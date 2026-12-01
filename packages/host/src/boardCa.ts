// The root CA a remote board's certificate chains to, pinned by `cello remote set` (CEL-237). cello.box is a
// real public name, so off the tailnet the CLI must never send the token to a server Caddy's root didn't sign:
// with a pinned root it trusts only that one, never the system store.
import { X509Certificate } from "node:crypto"
import * as net from "node:net"
import * as tls from "node:tls"

/** The first certificate in `text` as PEM, or null when there's none. */
export const parseCa = (text: string): string | null => {
  try {
    return new X509Certificate(text).toString()
  } catch {
    return null
  }
}

/** What `cello remote status` shows of a pinned root: its subject and SHA-256 fingerprint. */
export const describeCa = (pem: string): string => {
  const ca = new X509Certificate(pem)
  return `${ca.subject.split("\n").join(", ")} (SHA-256 ${ca.fingerprint256})`
}

/**
 * The root in `roots` that signed the top of `chain` (leaf first): the top itself when it's one of the roots,
 * else the root it names as issuer whose key verifies its signature. A subject alone isn't enough.
 */
export const rootOf = (chain: ReadonlyArray<X509Certificate>, roots: ReadonlyArray<X509Certificate>): X509Certificate | undefined => {
  const top = chain.at(-1)
  if (top === undefined) return undefined
  return roots.find((root) => root.fingerprint256 === top.fingerprint256 && root.checkIssued(root)) ??
    roots.find((root) => top.checkIssued(root) && top.verify(root.publicKey))
}

/** The certificates a TLS peer sent, leaf first; Bun adds the trusted root the handshake found. */
const peerChain = (peer: tls.DetailedPeerCertificate): ReadonlyArray<X509Certificate> => {
  const chain: Array<X509Certificate> = []
  const seen = new Set<string>()
  for (let cert: tls.DetailedPeerCertificate | undefined = peer; cert?.raw && !seen.has(cert.fingerprint256); cert = cert.issuerCertificate) {
    seen.add(cert.fingerprint256)
    chain.push(new X509Certificate(cert.raw))
  }
  return chain
}

/**
 * Connects to the https board at `httpUrl`, trusting only `roots` (the handshake checks the chain and the
 * name), and returns the root that signed its chain as PEM. Rejects when none of them did.
 */
export const findBoardRoot = (httpUrl: string, roots: ReadonlyArray<string>): Promise<string> =>
  new Promise((resolve, reject) => {
    const url = new URL(httpUrl)
    const host = url.hostname.replace(/^\[|\]$/g, "")
    const refuse = (why: string) =>
      reject(new Error(`No certificate this Mac trusts signed ${httpUrl}'s (${why}), so nothing was saved. ` +
        "Trust the board's root CA in the keychain, or give it with --ca <file>."))
    const socket = tls.connect({
      host,
      port: Number(url.port || 443),
      ...(net.isIP(host) ? {} : { servername: host }),
      ca: [...roots],
    }, () => {
      const root = rootOf(peerChain(socket.getPeerCertificate(true)), roots.map((pem) => new X509Certificate(pem)))
      socket.end()
      if (root === undefined) refuse("no trusted root at the top of its chain")
      else resolve(root.toString())
    })
    socket.once("error", (error) => refuse(error.message))
  })

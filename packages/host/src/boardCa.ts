// The root CA a remote board's certificate chains to, pinned by `cello remote set` (CEL-237). cello.box is a
// real public name, so off the tailnet the CLI must never send the token to a server Caddy's root didn't sign:
// with a pinned root it trusts only that one, never the system store. And only a root added on this machine is
// pinned on its own: a public CA would sign a certificate for whoever owns the public name.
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

const subjectOf = (cert: X509Certificate) => cert.subject.split("\n").join(", ")

/** The one root CA in a --ca file, as PEM; else why it can't be pinned. */
export const parseRootCa = (text: string): { readonly ca: string } | { readonly problem: string } => {
  const count = text.match(/-----BEGIN CERTIFICATE-----/g)?.length ?? 0
  const cert = count === 1 ? (() => {
    try {
      return new X509Certificate(text)
    } catch {
      return undefined
    }
  })() : undefined
  if (cert === undefined) return { problem: `--ca must hold exactly one certificate, the root CA; this file has ${count}.` }
  if (!cert.ca || !cert.checkIssued(cert) || !cert.verify(cert.publicKey)) {
    return { problem: `--ca must be a root CA (self-signed, CA:TRUE); ${subjectOf(cert)} isn't one.` }
  }
  return { ca: cert.toString() }
}

/** What `cello remote status` shows of a pinned root: its subject and SHA-256 fingerprint. */
export const describeCa = (pem: string): string => {
  const ca = new X509Certificate(pem)
  return `${subjectOf(ca)} (SHA-256 ${ca.fingerprint256})`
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

/** The roots this machine trusts (`system`) and the public ones Bun ships (`bundled`, Mozilla's set). */
export interface CaStores {
  readonly system: ReadonlyArray<string>
  readonly bundled: ReadonlyArray<string>
}

/**
 * Connects to the https board at `httpUrl` (the handshake checks the chain and the name) and returns, as PEM, the
 * root added on this machine that signed its chain: one in `system` but not in `bundled`. Rejects when only a
 * public root signs it, when no trusted root does, or after `timeoutMs` without a handshake. Sends no request.
 */
export const findBoardRoot = (httpUrl: string, stores: CaStores, timeoutMs = 10_000): Promise<string> =>
  new Promise((resolve, reject) => {
    const url = new URL(httpUrl)
    const host = url.hostname.replace(/^\[|\]$/g, "")
    const fail = (message: string) => {
      socket.destroy()
      reject(new Error(message))
    }
    const untrusted = (why: string) =>
      fail(`No certificate this Mac trusts signed ${httpUrl}'s (${why}), so nothing was saved. ` +
        "Trust the board's root CA in the keychain, or give it with --ca <file>.")
    const unreachable = (why: string) => fail(`Can't reach ${httpUrl} (${why}), so nothing was saved.`)
    const toCerts = (pems: ReadonlyArray<string>) => pems.map((pem) => new X509Certificate(pem))
    const system = toCerts(stores.system)
    const isPublic = new Set(toCerts(stores.bundled).map((cert) => cert.fingerprint256))
    const socket = tls.connect({
      host,
      port: Number(url.port || 443),
      ...(net.isIP(host) ? {} : { servername: host }),
      // Public roots too, so a public CA's certificate gets its own refusal rather than a TLS error.
      ca: [...stores.system, ...stores.bundled],
    }, () => {
      const chain = peerChain(socket.getPeerCertificate(true))
      const root = rootOf(chain, system.filter((cert) => !isPublic.has(cert.fingerprint256)))
      if (root !== undefined) {
        socket.end()
        return resolve(root.toString())
      }
      const publicRoot = rootOf(chain, [...system, ...toCerts(stores.bundled)])
      if (publicRoot === undefined) return untrusted("no trusted root at the top of its chain")
      fail(`The board's certificate is signed by a public CA (${subjectOf(publicRoot)}). ` +
        "Cello pins only a private root; pass --ca <file> if you really mean it.")
    })
    socket.setTimeout(timeoutMs, () => unreachable("timed out"))
    // Errno codes (ECONNREFUSED, ENOTFOUND) mean the board wasn't reached; the rest are TLS's verdict.
    socket.once("error", (error: NodeJS.ErrnoException) => /^E[A-Z]+$/.test(error.code ?? "") ? unreachable(error.message) : untrusted(error.message))
  })

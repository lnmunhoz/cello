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

/**
 * The certificates a TLS stack handed over as links (Node's peer certificate, Electron's verify request), leaf
 * first and each once: a self-signed root may name itself as its issuer. Throws on one that isn't a certificate.
 */
export const linkedChain = <L>(first: L | undefined, certOf: (link: L) => string | Buffer | undefined, next: (link: L) => L | undefined): ReadonlyArray<X509Certificate> => {
  const chain: Array<X509Certificate> = []
  for (let link = first; link !== undefined; link = next(link)) {
    const bytes = certOf(link)
    if (!bytes) break
    const cert = new X509Certificate(bytes)
    if (chain.some((seen) => seen.fingerprint256 === cert.fingerprint256)) break
    chain.push(cert)
  }
  return chain
}

/** A host as certificates name it: lowercase, no IPv6 brackets, no trailing dot (checkHost misses `localhost.`). */
export const bareHost = (hostname: string): string => hostname.replaceAll(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase()

/** TLS server authentication, the extended key usage a board's certificate must have. */
const SERVER_AUTH = "1.3.6.1.5.5.7.3.1"

/** The leaf first, then whatever signed each one, by signature rather than the order sent; the rest are left out. */
const inIssuerOrder = (sent: ReadonlyArray<X509Certificate>): ReadonlyArray<X509Certificate> => {
  const rest = sent.slice(1)
  const chain = sent.slice(0, 1)
  for (let i = 0; i >= 0;) {
    const cert = chain.at(-1)!
    i = rest.findIndex((issuer) => cert.checkIssued(issuer) && cert.verify(issuer.publicKey))
    if (i >= 0) chain.push(...rest.splice(i, 1))
  }
  return chain
}

/**
 * Does the chain a server sent (leaf first, any order after) prove `host` (bareHost'd) at `now` under one of
 * `roots`? The leaf must name the host in its subject alt names and be for TLS servers, not a CA; each certificate
 * above it must be a CA signed by the next; the top must be one of the roots or signed by one; and all of them,
 * the root too, must be in date.
 * shortcut: Node's X509Certificate doesn't expose pathLenConstraint, so an intermediate's pathlen (Caddy's is 0)
 * isn't enforced; parse basicConstraints from `cert.raw` if a pinned root's owner ever issues sub-CAs.
 */
export const chainsTo = (sent: ReadonlyArray<X509Certificate>, roots: ReadonlyArray<X509Certificate>, now: number, host: string): boolean => {
  const chain = inIssuerOrder(sent)
  const leaf = chain[0]
  if (leaf === undefined) return false
  const inDate = (cert: X509Certificate) => Date.parse(cert.validFrom) <= now && now <= Date.parse(cert.validTo)
  const named = net.isIP(host) ? leaf.checkIP(host) !== undefined : leaf.checkHost(host, { subject: "never" }) !== undefined
  const forServers = !leaf.ca && leaf.keyUsage?.includes(SERVER_AUTH) === true
  const linked = chain.every((cert, i) => inDate(cert) && (i === 0 || cert.ca))
  const root = rootOf(chain, roots.filter((cert) => cert.ca))
  return named && forServers && linked && root !== undefined && inDate(root)
}

/** The roots this machine trusts (`system`) and the public ones Bun ships (`bundled`, Mozilla's set). */
export interface CaStores {
  readonly system: ReadonlyArray<string>
  readonly bundled: ReadonlyArray<string>
}

/** The roots added on this machine: in `system` but not in `bundled`, so never a public CA. PEM, as given. */
export const privateRoots = (stores: CaStores): ReadonlyArray<string> => {
  const isPublic = new Set(stores.bundled.map((pem) => new X509Certificate(pem).fingerprint256))
  return stores.system.filter((pem) => !isPublic.has(new X509Certificate(pem).fingerprint256))
}

/**
 * Connects to the https board at `httpUrl` (the handshake checks the chain and the name) and returns, as PEM, the
 * root added on this machine that signed its chain: one in `system` but not in `bundled`. Rejects when only a
 * public root signs it, when no trusted root does, or after `timeoutMs` without a handshake. Sends no request.
 */
export const findBoardRoot = (httpUrl: string, stores: CaStores, timeoutMs = 10_000): Promise<string> =>
  new Promise((resolve, reject) => {
    const url = new URL(httpUrl)
    const host = bareHost(url.hostname)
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
    const socket = tls.connect({
      host,
      port: Number(url.port || 443),
      ...(net.isIP(host) ? {} : { servername: host }),
      // Public roots too, so a public CA's certificate gets its own refusal rather than a TLS error.
      ca: [...stores.system, ...stores.bundled],
    }, () => {
      const chain = linkedChain(socket.getPeerCertificate(true), (cert) => cert.raw, (cert) => cert.issuerCertificate)
      const root = rootOf(chain, toCerts(privateRoots(stores)))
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

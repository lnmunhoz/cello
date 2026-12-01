// The app trusts only the root `cello remote set` pinned for a board on another machine (CEL-237), as the CLI does
// (@cello/host/boardCa). cello.box is a real public name, so off the tailnet another server could answer to it with a
// certificate a public CA signed, and the board's cookie (its token) must never reach it. Chromium doesn't take a CA
// per host, so main.ts hands this check to `session.setCertificateVerifyProc`: the board's host is decided here,
// every other host by Chromium as before. Pure, so it's tested without Electron.
import { X509Certificate } from "node:crypto"
import * as net from "node:net"
import { rootOf } from "@cello/host/boardCa"

/** The verify proc's answers (Electron's `setCertificateVerifyProc`): net::OK, net::ERR_FAILED, Chromium's own result. */
export const ACCEPT = 0
export const REJECT = -2
export const USE_CHROMIUM = -3

/** A certificate as Electron hands it over: PEM, with its issuer's next (the chain the server sent). */
interface ChainLink {
  readonly data: string
  readonly issuerCert?: unknown
}

/** The chain, leaf first; a self-signed root may list itself as its own issuer. */
const chainOf = (leaf: ChainLink): ReadonlyArray<X509Certificate> => {
  const chain: Array<X509Certificate> = []
  const seen = new Set<string>()
  for (let link: ChainLink | undefined = leaf; link?.data; link = link.issuerCert as ChainLink | undefined) {
    const cert = new X509Certificate(link.data)
    if (seen.has(cert.fingerprint256)) break
    seen.add(cert.fingerprint256)
    chain.push(cert)
  }
  return chain
}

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

/** TLS server authentication, the extended key usage a board's certificate must have. */
const SERVER_AUTH = "1.3.6.1.5.5.7.3.1"

/** A host as the certificate check compares it: no IPv6 brackets, no trailing dot. */
const bareHost = (hostname: string) => hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "")

/**
 * The verify proc for the board at `httpUrl`: a certificate for its host is accepted only when it names that host
 * and is for TLS servers, every certificate from it up to the pinned root is in date and signed by the next, and
 * the top is `ca` or signed by it. Any other host, an http board, or one with no pinned root (CELLO_URL never
 * reaches the app) is left to Chromium.
 */
export const boardCertificateCheck = (board: { readonly httpUrl: string; readonly ca: string | undefined }, now: () => number = Date.now) => {
  const url = new URL(board.httpUrl)
  const host = bareHost(url.hostname)
  const root = board.ca !== undefined && url.protocol === "https:" ? new X509Certificate(board.ca) : undefined
  return (request: { readonly hostname: string; readonly certificate: ChainLink }): number => {
    if (root === undefined || bareHost(request.hostname) !== host) return USE_CHROMIUM
    let chain: ReadonlyArray<X509Certificate>
    try {
      chain = inIssuerOrder(chainOf(request.certificate))
    } catch {
      return REJECT
    }
    const time = now()
    const inDate = (cert: X509Certificate) => Date.parse(cert.validFrom) <= time && time <= Date.parse(cert.validTo)
    const leaf = chain[0]
    if (leaf === undefined) return REJECT
    const named = net.isIP(host) ? leaf.checkIP(host) !== undefined : leaf.checkHost(host) !== undefined
    const forServers = !leaf.ca && leaf.keyUsage?.includes(SERVER_AUTH) === true
    const linked = chain.every((cert, i) => inDate(cert) && (i === 0 || cert.ca))
    return named && forServers && linked && inDate(root) && rootOf(chain, [root]) !== undefined ? ACCEPT : REJECT
  }
}

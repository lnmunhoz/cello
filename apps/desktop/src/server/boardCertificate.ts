// The app trusts only the root `cello remote set` pinned for a board on another machine (CEL-237), as the CLI does
// (@cello/host/boardCa). cello.box is a real public name, so off the tailnet another server could answer to it with a
// certificate a public CA signed, and the board's token must never reach it. Chromium doesn't take a CA
// per host, so main.ts hands this check to `session.setCertificateVerifyProc`: the board's host is decided here,
// every other host by Chromium as before. Pure, so it's tested without Electron.
import { X509Certificate } from "node:crypto"
import { isRecord } from "@cello/domain/record"
import { bareHost, chainsTo, linkedChain } from "@cello/host/boardCa"

/** The verify proc's answers (Electron's `setCertificateVerifyProc`): net::OK, net::ERR_FAILED, Chromium's own result. */
export const ACCEPT = 0
export const REJECT = -2
export const USE_CHROMIUM = -3

/** A certificate as Electron hands it over: PEM, with its issuer's next (the chain the server sent). */
interface ChainLink {
  readonly data: string
  readonly issuerCert?: unknown
}

const isChainLink = (value: unknown): value is ChainLink => isRecord(value) && typeof value.data === "string"

/**
 * The verify proc for the board at `httpUrl`: a certificate for its host is accepted only when it chains to the
 * pinned root (chainsTo). Any other host, an http board, or one with no pinned root (CELLO_URL never reaches the
 * app) is left to Chromium.
 */
export const boardCertificateCheck = (board: { readonly httpUrl: string; readonly ca: string | undefined }, now: () => number = Date.now) => {
  const url = new URL(board.httpUrl)
  const host = bareHost(url.hostname)
  const root = board.ca !== undefined && url.protocol === "https:" ? new X509Certificate(board.ca) : undefined
  return (request: { readonly hostname: string; readonly certificate: ChainLink }): number => {
    if (root === undefined || bareHost(request.hostname) !== host) return USE_CHROMIUM
    try {
      const chain = linkedChain(request.certificate, (link) => link.data, (link) => (isChainLink(link.issuerCert) ? link.issuerCert : undefined))
      return chainsTo(chain, [root], now(), host) ? ACCEPT : REJECT
    } catch {
      return REJECT
    }
  }
}

// The box's shared token (CEL-237). The CLI sends it in an Authorization header and the board keeps it in a
// cookie, so both refuse the same characters: RFC 6265 cookie-octets only, which rules out whitespace, control
// and non-ASCII characters, quotes, commas, semicolons and backslashes.
const TOKEN_TEXT = /^[\u0021\u0023-\u002b\u002d-\u003a\u003c-\u005b\u005d-\u007e]+$/

/** The cookie that carries the token for browsers (set by /login; the server reads it, rpc/Auth.ts). The desktop app sends a header instead and removes this cookie where earlier builds set it. */
export const AUTH_COOKIE = "cello_token"

/** The characters a token can't have, for messages that must never quote the token itself. */
export const TOKEN_CHARACTERS = "a space, a control or non-ASCII character, a quote, a comma, a semicolon or a backslash"

/**
 * The server only takes a token at least this long, which `openssl rand -hex 32` makes exactly. Guesses aren't
 * rate limited (a shared limit would let anyone on the tailnet lock the human out), so the length carries it.
 */
export const MIN_SERVER_TOKEN_LENGTH = 64

/** Whether `token` is one or more characters a token can have. */
export const isTokenText = (token: string): boolean => TOKEN_TEXT.test(token)

/** A token the server may start with: long enough, token characters only, and not one character repeated. */
export const isServerToken = (token: string): boolean =>
  token.length >= MIN_SERVER_TOKEN_LENGTH && isTokenText(token) && !/^(.)\1*$/.test(token)

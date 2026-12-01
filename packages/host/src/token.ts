// The box's shared token (CEL-237). The CLI sends it in an Authorization header and the board keeps it in a
// cookie, so both refuse the same characters: RFC 6265 cookie-octets only, which rules out whitespace, control
// and non-ASCII characters, quotes, commas, semicolons and backslashes.
const TOKEN_TEXT = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$/

/** The characters a token can't have, for messages that must never quote the token itself. */
export const TOKEN_CHARACTERS = "a space, a control or non-ASCII character, a quote, a comma, a semicolon or a backslash"

/** The server only takes a token at least this long; the CLI sends whatever it's given. */
export const MIN_SERVER_TOKEN_LENGTH = 32

/** Whether `token` is one or more characters a token can have. */
export const isTokenText = (token: string): boolean => TOKEN_TEXT.test(token)

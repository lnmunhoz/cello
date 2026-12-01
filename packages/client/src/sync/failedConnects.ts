// Notices a socket that keeps failing to open (CEL-237). A browser never sees the 401 a board with a token
// answers to a WebSocket handshake without the cookie, only a failed connect; so after `times` failures in a
// row the web app asks the server over HTTP (GET /auth/check) and goes to /login on a 401.
import * as Effect from "effect/Effect"
import { ConnectionHooks } from "effect/rpc/RpcClient"

/**
 * The RPC client's connection hooks: `onStuck` runs after every `times` disconnects with no open socket
 * between them. Each attempt ends in onDisconnect; only an attempt that opened ran onConnect first.
 */
export const failedConnects = (times: number, onStuck: Effect.Effect<void>): ConnectionHooks["Service"] => {
  let opened = false
  let failures = 0
  return ConnectionHooks.of({
    onConnect: Effect.sync(() => {
      opened = true
    }),
    onDisconnect: Effect.suspend(() => {
      if (opened) {
        opened = false
        failures = 0
        return Effect.void
      }
      failures++
      return failures % times === 0 ? onStuck : Effect.void
    }),
  })
}

// The app's one connection to the server and its atoms.
import { makeCelloAtoms } from "@cello/client/atoms"
import { makeClientLayer } from "@cello/client/client"
import { failedConnects } from "@cello/client/sync/failedConnects"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Atom from "effect/reactivity/Atom"
import { ConnectionHooks } from "effect/rpc/RpcClient"
import * as Socket from "effect/socket/Socket"
import { toast } from "../components/ui/Toast.tsx"

const protocol = location.protocol === "https:" ? "wss" : "ws"
// A board with a token (CEL-237) refuses the socket once the cookie is gone, and the browser only sees the
// connect fail; after 3 in a row, ask over HTTP, and sign in again on a 401. Without a token nothing answers 401.
const signInWhenRefused = Effect.tryPromise(() => fetch("/auth/check")).pipe(
  Effect.flatMap((response) => response.status === 401 ? Effect.sync(() => location.assign("/login")) : Effect.void),
  Effect.ignore,
)
const socket = Socket.layerWebSocket(`${protocol}://${location.host}/rpc`).pipe(
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
  // The RPC protocol reads ConnectionHooks from the socket layer's context.
  Layer.merge(Layer.succeed(ConnectionHooks)(failedConnects(3, signInWhenRefused))),
)

export const runtime = Atom.runtime(makeClientLayer(socket))

export const cello = makeCelloAtoms(runtime, {
  onError: (message) => toast.error(message),
})

export const {
  boardAtom,
  serverBuildAtom,
  buildsFamily,
  syncedAtom,
  currentAtom,
  workspaceIdAtom,
  commands,
  commentsFamily,
  historyFamily,
  timelineFamily,
  pageFamily,
  documentHistoryFamily,
  searchFamily,
  taskDetailFamily,
  activityFamily,
  activityPageFamily,
} = cello

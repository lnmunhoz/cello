// Screenshots the human pastes or drops into a task's comment box (CEL-73), uploaded at once with the image
// as the body: POST /tasks/<taskId>/uploads?name=<file>. Over HTTP rather than the RPC socket because a
// 20 MB image, base64'd, is larger than a WebSocket message may be. Only the human uploads: a request
// carrying the CLI's source header is refused before its body is read (the service checks the caller too).
// Answers JSON: the stored draft attachment (201), or { error, reason } with 400 (Invalid), 403 (the CLI)
// or 404 (no such task).
//
// The CLI's files (CEL-237): POST /uploads?name=<file>, the file as the body, from anyone. It answers { id } (201),
// or { error, reason } with 400 (a type the board doesn't store, or a body that broke off) or 413 (over 50 MB, or too many waiting uploads).
import type { Attachment } from "@cello/contract/entities"
import type { HumanOnly, Invalid, NotFound, TooLarge } from "@cello/contract/errors"
import { cleanSource } from "@cello/domain/origin"
import { Caller, SOURCE_HEADER } from "@cello/contract/rpcs"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { CommentService } from "../comment/CommentService.ts"
import * as Seed from "../persistence/Seed.ts"
import * as Uploads from "../upload/Uploads.ts"

const json = (body: unknown, status: number) =>
  HttpServerResponse.text(JSON.stringify(body), { status, contentType: "application/json" })

/** The `?name=` an upload was sent with. */
const nameOf = (request: HttpServerRequest.HttpServerRequest, fallback: string) =>
  new URL(request.url, "http://localhost").searchParams.get("name") ?? fallback

const invalid = (e: Invalid) => Effect.succeed(json({ error: "Invalid", reason: e.reason }, 400))

type Store = (id: string, name: string, bytes: Uint8Array) => Effect.Effect<Attachment, Invalid | NotFound | HumanOnly, Caller>

/** One upload route: decodes the request, calls `store` once as the caller, and maps its errors. */
const route = (pattern: `/${string}/:id/uploads`, humanId: string, store: Store) =>
  HttpRouter.add("POST", pattern, Effect.gen(function* () {
    const { id } = yield* HttpRouter.params
    const request = yield* HttpServerRequest.HttpServerRequest
    const source = cleanSource(request.headers[SOURCE_HEADER])
    const caller = { actorId: source === null ? humanId : "", source }
    const name = nameOf(request, "image.png")
    const bytes = source === null ? new Uint8Array(yield* Effect.orDie(request.arrayBuffer)) : new Uint8Array()
    return yield* store(id ?? "", name, bytes).pipe(
      Effect.provideService(Caller, caller),
      Effect.map((attachment) => json(attachment, 201)),
      Effect.catchTags({
        Invalid: invalid,
        NotFound: (e) => Effect.succeed(json({ error: "NotFound", reason: `no ${e.entity} ${e.id}` }, 404)),
        HumanOnly: (e) => Effect.succeed(json({ error: "HumanOnly", reason: `only ${e.human} can ${e.action}` }, 403)),
      }),
    )
  }))

/** The CLI's uploads: the body streams into the store, which stops reading at the limit. */
export const staging = (uploads: Uploads.Uploads["Service"]) =>
  HttpRouter.add("POST", "/uploads", Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    return yield* uploads.stage(nameOf(request, ""), request.stream).pipe(
      Effect.map((upload) => json(upload, 201)),
      Effect.catchTags({
        Invalid: invalid,
        TooLarge: (e: TooLarge) => Effect.succeed(json({ error: "TooLarge", reason: e.reason }, 413)),
        // The body broke off or couldn't be read: the client's fault, not the server's.
        HttpServerError: () => Effect.succeed(json({ error: "Invalid", reason: "the upload's body couldn't be read; send it again" }, 400)),
      }),
    )
  }))

export const layer = Layer.unwrap(Effect.gen(function* () {
  const comments = yield* CommentService
  const uploads = yield* Uploads.Uploads
  const human = yield* Seed.HumanActor
  return Layer.mergeAll(
    route("/tasks/:id/uploads", human.id, (taskId, name, bytes) => comments.upload({ taskId, name, bytes })),
    staging(uploads),
  )
}))

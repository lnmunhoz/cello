---
title: Effect and React in the web app
summary: Which Effect + React practices Cello follows, where each lives in the code, and which ones it leaves alone on purpose (CEL-240).
---

# Effect and React in the web app (CEL-240)

## What we follow

- **One runtime.** `apps/web/src/lib/cello.ts` builds the app's only `Atom.runtime`, from the client layer in `packages/client/src/client.ts`. `main.tsx` mounts one `RegistryProvider`. Screens never call `Effect.run*`; they read atoms and set command atoms.
- **Atoms hold reactive state.** `packages/client/src/atoms.ts` (`makeCelloAtoms`) owns the synced board, the optimistic patches and the command atoms. Each fetched value is an atom family, and a fetch is interrupted when its atom unmounts.
- **Resources end with their scope.** A followed atom (comments, activity) acquires its queue and its listener in the stream's scope, so both are released when the stream ends, fails or is interrupted.
- **Logic lives in packages, not components.** The board's rules are in `packages/domain`. Sync, reducers and command patches are in `packages/client`. A component decodes input, calls an atom and shows the result.
- **Errors are the contract's tagged errors.** `packages/contract/src/errors.ts` defines them with `Schema.TaggedError`. A command atom fails with the call's own error union, so a screen can match on `_tag`. `describeError` in `packages/client/src/commands/describeError.ts` takes that union and has one sentence per tag, so a new error fails typecheck until it gets one. `describeFailure` handles defects and other unknown values.
- **One place reports a failure.** A command atom toasts its failure. Its `.inline` twin doesn't, for a screen that shows the error next to its field.
- **Effect's diagnostics run from the command line, not in the editor.** `bun run check:effect` runs `@effect/tsgo` over the root project. The tsserver plugin `@effect/language-service` doesn't load in TypeScript 7. The editor needs `effect-tsgo patch`, which rewrites `node_modules/typescript` and would add Effect's diagnostics to `bun run typecheck`, so we don't run it.

## What we leave alone

- **The desktop app stays without Effect.** Its main process starts a server, opens windows and routes links. That is a few Node calls with no typed errors to carry, so Effect would add a runtime to the bundle and buy nothing.
- **Our own ColorPicker and resize handles stay.** The UI SDK has no picker for a fixed ten-colour palette, and no panel edge with our width rules (minimum, room left for the neighbour, arrow-key step, width remembered per device). Those rules are tested once in `packages/ui/src/resize.ts`.
- **No client and server runtime split.** The web app has no server-side rendering. Every atom runs in the browser against the one runtime, so there is no second runtime to keep in step.

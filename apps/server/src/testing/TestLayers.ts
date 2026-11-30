// Test layers: a real in-memory SQLite, migrated and seeded, with every service on top. Attached files
// go to a temp folder that's removed when the test ends.
import * as path from "node:path"
import { Caller } from "@cello/contract/rpcs"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Migrations from "../persistence/Migrations.ts"
import * as Seed from "../persistence/Seed.ts"
import * as Sqlite from "../persistence/Sqlite.ts"
import * as AssetStore from "../attachment/AssetStore.ts"
import { callerOf } from "../caller/CallerMiddleware.ts"
import type * as RepoPaths from "../project/repoPath.ts"
import * as Services from "../services.ts"
import { tempDataDir } from "./tempDir.ts"

export const TEST_HUMAN = "Lucas"

/** A fresh in-memory database, migrated and seeded. */
export const database = () =>
  Seed.layer(TEST_HUMAN).pipe(Layer.provideMerge(Migrations.layer), Layer.provideMerge(Sqlite.layer(":memory:")))

/** An asset store in a fresh temp folder. */
export const tempAssets = () =>
  Layer.effect(AssetStore.AssetStore, Effect.map(tempDataDir, (dir) => AssetStore.make({ dir: path.join(dir, "assets") })))

/** Every service over a fresh database and a temp asset folder; `repoPaths` replaces the folder normalizer. */
export const services = (
  options: { readonly repoPaths?: Layer.Layer<RepoPaths.RepoPaths> } = {},
) =>
  (options.repoPaths ? Services.layerWith(options.repoPaths) : Services.layer).pipe(
    Layer.provideMerge(database()),
    Layer.provideMerge(tempAssets()),
  )

/** Runs `effect` as the seeded human, the way a board request would. */
export const asHuman = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(callerOf(null), (caller) => Effect.provideService(effect, Caller, caller))

/** Runs `effect` as a source's agent actor ("Claude Code · T3 Code", "CLI"), the way a CLI request would. */
export const asAgent = (source: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(callerOf(source), (caller) => Effect.provideService(effect, Caller, caller))

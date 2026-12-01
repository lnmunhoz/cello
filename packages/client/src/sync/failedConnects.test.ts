import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { failedConnects } from "./failedConnects.ts"

const watch = () => {
  let calls = 0
  const hooks = failedConnects(3, Effect.sync(() => calls++))
  return { hooks, calls: () => calls }
}

describe("failedConnects", () => {
  it.effect("runs its effect after the socket fails to open 3 times in a row, and again after 3 more", () =>
    Effect.gen(function* () {
      const { hooks, calls } = watch()
      yield* hooks.onDisconnect
      yield* hooks.onDisconnect
      expect(calls()).toBe(0)
      yield* hooks.onDisconnect
      expect(calls()).toBe(1)
      yield* hooks.onDisconnect
      yield* hooks.onDisconnect
      expect(calls()).toBe(1)
      yield* hooks.onDisconnect
      expect(calls()).toBe(2)
    }))

  it.effect("starts counting over after a socket opens: dropping an open one isn't a failed connect", () =>
    Effect.gen(function* () {
      const { hooks, calls } = watch()
      yield* hooks.onDisconnect
      yield* hooks.onDisconnect
      yield* hooks.onConnect
      yield* hooks.onDisconnect // the open socket drops
      yield* hooks.onDisconnect
      yield* hooks.onDisconnect
      expect(calls()).toBe(0)
      yield* hooks.onDisconnect
      expect(calls()).toBe(1)
    }))
})

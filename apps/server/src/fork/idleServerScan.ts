import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

/**
 * What an idle check knows before it scans for dev servers (ps, lsof). `moot`: the session stays
 * open whatever the scan finds. Past the pin cap, pending work that outlives the process no longer
 * holds it, so the scan decides. The caller decides with these same reads, never with newer ones.
 */
export const beforeIdleServerScan = Effect.fnUntraced(function* (
  entry: {
    readonly runtime: Pick<
      ProviderAdapter.ProviderAdapterSessionRuntime,
      "backgroundTasksEndWithProcess" | "holdsSkillHooks"
    >;
    readonly pinnedSinceMs: number | null;
  },
  hasPendingWork: boolean,
  maxPinMs: number,
) {
  const { runtime } = entry;
  const now = yield* Clock.currentTimeMillis;
  const holdsSkillHooks = runtime.holdsSkillHooks !== undefined && (yield* runtime.holdsSkillHooks);
  const moot =
    holdsSkillHooks ||
    (hasPendingWork &&
      (runtime.backgroundTasksEndWithProcess === true ||
        now - (entry.pinnedSinceMs ?? now) < maxPinMs));
  return { now, holdsSkillHooks, moot };
});

import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

/**
 * Whether an idle session stays open whatever a scan for its dev servers (ps, lsof) would find.
 * Past the pin cap, pending work that outlives the process no longer holds it, so the scan decides.
 */
export const idleServerScanIsMoot = Effect.fnUntraced(function* (
  entry: {
    readonly runtime: Pick<
      ProviderAdapter.ProviderAdapterSessionRuntime,
      "backgroundTasksEndWithProcess" | "holdsSkillHooks"
    >;
    readonly pinnedSinceMs: number | null;
  },
  hasPendingWork: boolean,
  now: number,
  maxPinMs: number,
) {
  const { runtime } = entry;
  if (
    hasPendingWork &&
    (runtime.backgroundTasksEndWithProcess === true ||
      now - (entry.pinnedSinceMs ?? now) < maxPinMs)
  ) {
    return true;
  }
  return runtime.holdsSkillHooks !== undefined && (yield* runtime.holdsSkillHooks);
});

import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";

/** The context window and prompt cache expiry the thread's latest provider turn reported. */
export function threadContextUsage(projection: ThreadStructure | null) {
  if (projection === null) return { contextWindow: null, promptCacheExpiresAt: null };
  const providerThread = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  const liveUsage = latestProviderTurnTokenUsage(
    keptProviderTurns(projection),
    projection,
    providerThread,
  );
  return {
    contextWindow: deriveLatestContextWindowSnapshot(
      projection.visibleTurnItems,
      liveUsage,
      providerThread,
    ),
    promptCacheExpiresAt: liveUsage?.promptCacheExpiresAt ?? null,
  };
}

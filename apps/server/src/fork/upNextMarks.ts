import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isUpNextPlaceOver,
  UP_NEXT_MARKS_MAX,
  UpNextPlaceError,
  type UpNextPlaceInput,
} from "@t3tools/contracts/forkUpNext";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ServerSettingsService } from "../serverSettings.ts";

const millis = (time: DateTime.Utc | null | undefined) =>
  time == null ? 0 : DateTime.toEpochMillis(time);

/**
 * Fork: places a thread in Up next. Only the server cleans marks up, in the same locked write, so
 * no client can delete a mark that another device just made. The thread facts are read before the
 * lock: a thread that is opened later only leaves its old mark for the next cleanup.
 */
export const placeInUpNext = Effect.fn("UpNextMarks.place")(
  function* ({ threadId, place, event }: UpNextPlaceInput) {
    const settings = yield* ServerSettingsService;
    const threads = yield* ProjectionStoreV2;
    const marked = Object.keys((yield* settings.getSettings).upNextMarks) as ThreadId[];
    const facts = new Map(
      yield* Effect.forEach(marked, (id) =>
        threads.getThreadShell(id).pipe(Effect.map((thread) => [id as string, thread] as const)),
      ),
    );
    const placedAt = yield* Clock.currentTimeMillis;
    let isFull = false;
    yield* settings.updateWith((stored) => {
      const kept = Object.entries(stored.upNextMarks).filter(([id, mark]) => {
        const thread = facts.get(id);
        if (id === threadId || thread === null || thread?.deletedAt != null) return false;
        return (
          thread === undefined ||
          !isUpNextPlaceOver(mark, {
            openedAt: thread.opens?.openedAt ?? 0,
            parkedAt: Math.max(millis(thread.snoozedAt), millis(thread.settledAt)),
          })
        );
      });
      isFull = kept.length >= UP_NEXT_MARKS_MAX;
      if (isFull) return Effect.succeed(stored);
      const upNextMarks = Object.fromEntries([...kept, [threadId, { place, event, placedAt }]]);
      return Effect.succeed({ ...stored, upNextMarks });
    });
    if (isFull) return yield* new UpNextPlaceError({ reason: "full" });
    return {};
  },
  Effect.mapError((cause) =>
    cause._tag === "UpNextPlaceError" ? cause : new UpNextPlaceError({ reason: "failed" }),
  ),
);

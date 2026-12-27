import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import {
  isUpNextPlaceOver,
  UP_NEXT_MARKS_MAX,
  UpNextPlaceError,
  type UpNextPlaceInput,
} from "@t3tools/contracts/forkUpNext";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import { ServerSettingsService } from "../serverSettings.ts";

const millis = (time: DateTime.Utc | null | undefined) =>
  time == null ? 0 : DateTime.toEpochMillis(time);

/**
 * Fork: places a thread in Up next. Only the server cleans marks up, in the same locked write, so
 * no client can delete a mark that another device just made. The time and the thread facts are read
 * before the lock: a thread that is opened meanwhile uses its new place up, and an old mark that
 * this misses goes with the next cleanup.
 */
export const placeInUpNext = Effect.fn("UpNextMarks.place")(
  function* ({ threadId, place, event }: UpNextPlaceInput) {
    const placedAt = yield* Clock.currentTimeMillis;
    const settings = yield* ServerSettingsService;
    const store = yield* ProjectionStoreV2;
    const marked = Object.keys((yield* settings.getSettings).upNextMarks) as ThreadId[];
    // One read for all of them. A thread that is not in it is deleted or archived.
    const { threads } = yield* store.getShellSnapshot({ threadIds: marked });
    const facts = new Map(threads.map((thread) => [thread.id as string, thread]));
    let isFull = false;
    yield* settings.updateWith((stored) => {
      const kept = Object.entries(stored.upNextMarks).filter(([id, mark]) => {
        if (id === threadId) return false;
        const thread = facts.get(id);
        if (thread === undefined) return !marked.includes(id as ThreadId);
        return !isUpNextPlaceOver(mark, {
          openedAt: thread.opens?.openedAt ?? 0,
          parkedAt: Math.max(millis(thread.snoozedAt), millis(thread.settledAt)),
        });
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

type ThreadEvent = Pick<OrchestrationV2DomainEvent, "type" | "threadId" | "occurredAt">;

/**
 * Settling or snoozing a thread ends its place, on every device. The time in the thread cannot say
 * it later: bringing the thread back clears it.
 */
export const endPlaceOfParkedThread = Effect.fn("UpNextMarks.endPlace")(function* (
  event: ThreadEvent,
) {
  if (event.type !== "thread.settled" && event.type !== "thread.snoozed") return;
  const { threadId } = event;
  const settings = yield* ServerSettingsService;
  if ((yield* settings.getSettings).upNextMarks[threadId] === undefined) return;
  yield* settings.updateWith((stored) => {
    const { [threadId]: mark, ...upNextMarks } = stored.upNextMarks;
    return Effect.succeed(
      mark === undefined || mark.placedAt > millis(event.occurredAt)
        ? stored
        : { ...stored, upNextMarks },
    );
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* OrchestratorV2;
    yield* forkParked(
      Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), (event) =>
        endPlaceOfParkedThread(event).pipe(
          Effect.catchCause((cause) => Effect.logWarning("up-next.place-not-ended", { cause })),
        ),
      ),
    );
  }),
);

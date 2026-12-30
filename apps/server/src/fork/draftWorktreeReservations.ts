/**
 * Fork: one worktree preparation at a time for each draft in Terminal mode. The draft id is
 * reserved with its choices before any check starts, so a second client or a second click joins
 * the same choices, and Cancel works from the first moment.
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkPrepareDraftWorktreeInput } from "@t3tools/contracts/forkTerminalThreads";
import {
  WORKTREE_SETUP_STAGE_ORDER,
  type WorktreeSetupSnapshot,
} from "@t3tools/contracts/worktreeSetup";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";

import type * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";

/** Without the agent, which a draft does not start. */
export const DRAFT_SETUP_STAGES = WORKTREE_SETUP_STAGE_ORDER.filter((stage) => stage !== "agent");

const hasAgent = ({ stages }: WorktreeSetupSnapshot) => stages.some(({ id }) => id === "agent");

/**
 * Ends the progress of a prepared draft after its async setup script, however the script ends. It
 * runs in `scope`, because the preparation itself is over by then.
 */
export const endDraftProgress = Effect.fn("DraftWorktreeReservations.endDraftProgress")(function* (
  tracker: WorktreeSetupTracker.WorktreeSetupTracker["Service"],
  threadId: ThreadId,
  setup: Effect.Effect<void>,
  scope: Scope.Scope,
) {
  const attempt = (yield* tracker.get(threadId))?.attemptId;
  yield* Effect.exit(setup).pipe(
    Effect.andThen(tracker.get(threadId)),
    // A newer preparation of the draft has its own progress.
    Effect.flatMap((now) =>
      now?.attemptId === attempt ? tracker.finish(threadId, "done") : Effect.void,
    ),
    Effect.forkIn(scope),
  );
});

/** What a preparation is for, as the user chose it. */
const describe = ({ baseRef, repositories = [] }: ForkPrepareDraftWorktreeInput) =>
  repositories.length > 0
    ? repositories.map(({ path }) => path.split(/[\\/]/).at(-1) || path).join(", ")
    : baseRef === "HEAD"
      ? "the repositories of the project"
      : baseRef;

export const makeDraftWorktreeReservations = (options: {
  readonly tracker: WorktreeSetupTracker.WorktreeSetupTracker["Service"];
  /** The preparations run here, because several clients can wait for one. */
  readonly scope: Scope.Scope;
  readonly failureDetail: (error: unknown) => string;
}) => {
  const { tracker, scope } = options;
  const running = new Map<
    ThreadId,
    {
      readonly choices: string;
      readonly name: string;
      /** The same choices come from the same method, so a join has the types of its caller. */
      readonly fiber: Deferred.Deferred<Fiber.Fiber<any, any>>;
      waiting: number;
    }
  >();

  return <A, E>(
    draft: ForkPrepareDraftWorktreeInput,
    /** The thread that the draft became, or null. */
    findThread: Effect.Effect<unknown, E>,
    prepare: Effect.Effect<A, E>,
    refuse: (detail: string) => E,
  ): Effect.Effect<A, E> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const { threadId } = draft;
        const choices = stableStringify(draft);
        let reservation = running.get(threadId);
        if (reservation !== undefined && reservation.choices !== choices) {
          return yield* Effect.fail(
            refuse(
              `This thread is already preparing a worktree for ${reservation.name}. Cancel it first.`,
            ),
          );
        }
        if (reservation === undefined) {
          const own = {
            choices,
            name: describe(draft),
            fiber: Deferred.makeUnsafe<Fiber.Fiber<any, any>>(),
            waiting: 0,
          };
          running.set(threadId, own);
          reservation = own;
          let hasProgress = false;
          const fiber = yield* Effect.gen(function* () {
            // A thread has its workspace, and its agent can prepare it right now. Nothing changes
            // for it, so this comes before the first progress.
            const thread = yield* findThread;
            const progress = yield* tracker.get(threadId);
            if (thread !== null || (progress?.phase === "running" && hasAgent(progress))) {
              return yield* Effect.fail(refuse("The draft is a thread already."));
            }
            hasProgress = true;
            yield* tracker.begin({
              threadId,
              branch: null,
              baseRef: draft.baseRef,
              stages: DRAFT_SETUP_STAGES,
              fiber: yield* Effect.fiber,
            });
            return yield* prepare;
          }).pipe(
            Effect.interruptible,
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                running.delete(threadId);
                if (!hasProgress) return;
                // The preparation ends its own progress, but not when a check before it ends.
                const progress = yield* tracker.get(threadId);
                if (Exit.isSuccess(exit) || progress?.phase !== "running") return;
                const error = Cause.findErrorOption(exit.cause);
                yield* error._tag === "Some"
                  ? tracker.finish(threadId, "failed", options.failureDetail(error.value))
                  : tracker.finish(
                      threadId,
                      Cause.hasInterruptsOnly(exit.cause) ? "cancelled" : "failed",
                    );
              }),
            ),
            // At once, or an interrupt before the first step skips the cleanup above.
            Effect.forkIn(scope, { startImmediately: true }),
          );
          yield* Deferred.succeed(own.fiber, fiber);
        }
        const joined = reservation;
        joined.waiting += 1;
        const fiber: Fiber.Fiber<A, E> = yield* Deferred.await(joined.fiber);
        return yield* restore(Fiber.join(fiber)).pipe(
          Effect.onExit(() => {
            joined.waiting -= 1;
            // Nobody takes the worktree any more, for example after a lost connection.
            return joined.waiting > 0 ? Effect.void : Fiber.interrupt(fiber);
          }),
        );
      }),
    );
};

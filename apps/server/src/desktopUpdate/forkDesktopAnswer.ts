import type { DesktopUpdateStatusReport } from "@t3tools/contracts/resourceTelemetry";
import { ServerSelfUpdateError } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

const ANSWER_WAIT = Duration.minutes(1);

/**
 * Fork: the desktop app reports on a request as soon as it takes it (DesktopRemoteUpdates.ts). A
 * main process that hangs, for example at a keychain question, never does. So the first report has
 * a short limit, and the update itself keeps its long one. That report only confirms the request, so
 * it does not reach the progress.
 */
export const requireAnswer = Effect.fn("DesktopAppUpdate.fork.requireAnswer")(function* <A, E>(
  requestId: string,
  changes: Stream.Stream<DesktopUpdateStatusReport>,
  consume: (changes: Stream.Stream<DesktopUpdateStatusReport>) => Effect.Effect<A, E>,
) {
  const platform = yield* HostProcess.Platform;
  const answered = yield* Deferred.make<void>();
  const noAnswer = Deferred.await(answered).pipe(
    Effect.timeoutOption(ANSWER_WAIT),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            new ServerSelfUpdateError({
              reason:
                platform === "darwin"
                  ? "The T3 Code app on this Mac does not answer. It may wait for a keychain password there."
                  : "The T3 Code app on this machine does not answer.",
            }),
          ),
        onSome: () => Effect.never,
      }),
    ),
  );
  return yield* Effect.raceFirst(
    consume(
      changes.pipe(
        Stream.filterEffect((report) =>
          report.requestId === requestId
            ? Effect.map(
                Deferred.succeed(answered, undefined),
                (first) => !first || report.outcome !== undefined,
              )
            : Effect.succeed(false),
        ),
      ),
    ),
    noAnswer,
  );
});

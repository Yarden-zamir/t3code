/** Fork: a kitshn 3 daemon connection for tests: a fixed `register` answer and scripted requests. */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as KitshnConnection from "./KitshnConnection.ts";

export const TEST_MACHINE_ID = "place-self";
export const TEST_APP_CARD_ID = "card-t3-app";

/** The daemon's `check` at one level: one answer for each set of identity headers and level. */
export const answerCheck =
  (
    answerFor: (
      headers: Readonly<Record<string, string>>,
      level: KitshnConnection.Level,
    ) => KitshnConnection.ReplyOf<"check">,
  ) =>
  (input: KitshnConnection.Request): Effect.Effect<unknown, KitshnConnection.KitshnRequestError> =>
    input.type === "check"
      ? Effect.succeed(answerFor(input.headers, input.level))
      : Effect.die(`The test daemon does not answer ${input.type}.`);

/** The real connection service with a live fake daemon attached and an app card. */
export const layerKitshnConnection = (
  request: (
    input: KitshnConnection.Request,
  ) => Effect.Effect<unknown, KitshnConnection.KitshnRequestError>,
) =>
  Layer.effect(
    KitshnConnection.KitshnConnection,
    Effect.gen(function* () {
      const connection = yield* KitshnConnection.make;
      yield* connection.attach({
        registered: {
          protocol: KitshnConnection.KITSHN_PROTOCOL,
          linkSocket: "/link.sock",
          peers: [],
        },
        machineId: TEST_MACHINE_ID,
        request,
        answerOp: () => Effect.void,
        endStream: () => Effect.void,
      });
      yield* connection.setAppCardId(TEST_APP_CARD_ID);
      return connection;
    }),
  );

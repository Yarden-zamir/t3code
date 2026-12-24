import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  defaultInstanceIdForDriver,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  ServerProvider,
  ServerProviderUpdatedPayload,
  ServerProviderUpdateState,
} from "@t3tools/contracts/server";
import { msg } from "gt-i18n";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { translatableMessage } from "../errors/translatable.ts";
import {
  currentSession,
  EnvironmentRpcUnavailableError,
  type EnvironmentRpcInput,
  isLostTransportCause,
  requestInSession,
} from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  applyServerConfigProjection,
  type ServerConfigProjection,
} from "./serverConfigProjection.ts";

// An installer has no time limit on the server, so this only bounds the wait for its result.
const TOTAL_WAIT = Duration.minutes(30);
const WAIT = {
  /** The connection is gone; a host that restarts or a laptop that changes networks returns. */
  disconnected: Duration.minutes(2),
  running: TOTAL_WAIT,
  /** Connected, but no update there is surely ours: the server restarted, or never got the request. */
  unknown: Duration.seconds(15),
} as const;

/**
 * The providers as this one session delivered them, now and after each change. The shared config
 * can come from the cache or from an earlier session. The default input reuses the session's own
 * subscription, so this sends nothing.
 */
const providersIn = (session: RpcSession) =>
  session.subscribeServerConfig().pipe(
    Stream.mapAccum(Option.none<ServerConfigProjection>, (current, event) => {
      const next = applyServerConfigProjection(current, event);
      return [
        next,
        Option.match(next, { onNone: () => [], onSome: (value) => [value.config.providers] }),
      ];
    }),
  );

const sessionsOf = (environmentId: EnvironmentId) =>
  Stream.unwrap(
    Effect.map(EnvironmentRegistry.EnvironmentRegistry, (registry) =>
      // Follows the environment, because a changed connection entry gets a new supervisor.
      registry.followStream(
        environmentId,
        Stream.unwrap(
          Effect.map(EnvironmentSupervisor.EnvironmentSupervisor, (supervisor) =>
            SubscriptionRef.changes(supervisor.session),
          ),
        ),
        { onRemoved: Stream.succeed(Option.none()) },
      ),
    ),
    // An environment that is already gone emits nothing, so start as disconnected.
  ).pipe(Stream.prepend([Option.none<RpcSession>()]));

const isUnfinished = (state: ServerProviderUpdateState) =>
  state.status === "queued" || state.status === "running";

/** Tells our update from others. The server publishes no request id, so any doubt means "not ours". */
const makeOwnership = (before: Option.Option<ServerProviderUpdateState | undefined>) => {
  // The server refuses or queues a second update, so with one under way a later result is not ours.
  const canBeOurs = Option.isSome(before) && !(before.value && isUnfinished(before.value));
  const earlier = Option.getOrUndefined(before);
  let ourStart: string | null = null;
  return (state: ServerProviderUpdateState | undefined): state is ServerProviderUpdateState => {
    if (!canBeOurs || state === undefined || state.status === "idle") return false;
    if (ourStart !== null) return state.startedAt === ourStart;
    // Still queued, or stopped in the queue.
    if (state.startedAt === null) {
      return isUnfinished(state) || state.finishedAt !== earlier?.finishedAt;
    }
    if (state.startedAt === earlier?.startedAt) return false;
    ourStart = state.startedAt;
    return true;
  };
};

/**
 * Sends one provider update. The server finishes an update without its caller, so when the
 * connection is lost this waits for the result that the server publishes to the next session. It
 * never sends the update again.
 */
export const updateProviderAndAwaitResult = Effect.fn("ProviderUpdate.awaitResult")(function* (
  input: EnvironmentRpcInput<typeof WS_METHODS.serverUpdateProvider>,
) {
  const { target } = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const instanceId: ProviderInstanceId =
    input.instanceId ?? defaultInstanceIdForDriver(input.provider);
  const updateStateOf = (providers: ReadonlyArray<ServerProvider>) =>
    providers.find((provider) => provider.instanceId === instanceId)?.updateState;
  const session = yield* currentSession();
  const lastStateInSession = providersIn(session).pipe(
    Stream.map(updateStateOf),
    Stream.runHead,
    Effect.orElseSucceed(() => Option.none<ServerProviderUpdateState | undefined>()),
  );

  const isOurs = makeOwnership(yield* lastStateInSession);
  const exit = yield* Effect.exit(
    requestInSession(session, WS_METHODS.serverUpdateProvider, input),
  );
  if (Exit.isSuccess(exit) || !isLostTransportCause(exit.cause)) return yield* exit;

  // Our update may have started before the loss; a later one that replaced it must not count.
  isOurs(Option.getOrUndefined(yield* lastStateInSession));
  const progress = (providers: ReadonlyArray<ServerProvider>) => {
    const state = updateStateOf(providers);
    if (!isOurs(state)) return "unknown";
    return isUnfinished(state) ? "running" : ({ providers } satisfies ServerProviderUpdatedPayload);
  };
  const published = yield* sessionsOf(target.environmentId).pipe(
    Stream.switchMap(
      Option.match({
        onNone: () => Stream.succeed("disconnected" as const),
        onSome: (next) =>
          next === session
            ? Stream.succeed("unknown" as const)
            : providersIn(next).pipe(
                Stream.map(progress),
                Stream.catchCause(() => Stream.succeed("disconnected" as const)),
              ),
      }),
    ),
    Stream.changes,
    Stream.switchMap((current) =>
      typeof current === "string"
        ? Stream.fromEffect(Effect.as(Effect.sleep(WAIT[current]), Option.none()))
        : Stream.succeed(Option.some(current)),
    ),
    Stream.runHead,
    Effect.timeoutOption(TOTAL_WAIT),
  );
  const result = Option.flatten(Option.flatten(published));
  if (Option.isSome(result)) return result.value;
  return yield* new EnvironmentRpcUnavailableError({
    environmentId: target.environmentId,
    outcomeUnknown: true,
    ...translatableMessage(
      msg`The connection to ${{ host: target.label }} was lost during the update, and its result is unknown. Check the provider version before you update again.`,
    ),
  });
});

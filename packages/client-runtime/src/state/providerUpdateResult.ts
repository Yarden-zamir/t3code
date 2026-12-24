import {
  defaultInstanceIdForDriver,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  ServerConfig,
  ServerProviderUpdatedPayload,
  ServerProviderUpdateState,
} from "@t3tools/contracts/server";
import { msg } from "gt-i18n";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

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

type Providers = ServerConfig["providers"];

// An installer has no time limit on the server, so this only bounds the wait for its result.
const TOTAL_WAIT = Duration.minutes(30);
const WAIT = {
  /** The connection is gone; a host that restarts or a laptop that changes networks returns. */
  disconnected: Duration.minutes(2),
  running: TOTAL_WAIT,
  /** Connected, but the server shows no update of ours: it restarted, or never got the request. */
  unknown: Duration.seconds(15),
} as const;

const updateStateOf = (providers: Providers | undefined, instanceId: ProviderInstanceId) =>
  providers?.find((provider) => provider.instanceId === instanceId)?.updateState;

/** The same update: by its start, or by its end when it stopped before it started. */
const sameUpdate = (left: ServerProviderUpdateState, right: ServerProviderUpdateState) =>
  left.startedAt === right.startedAt &&
  (left.startedAt !== null || left.finishedAt === right.finishedAt);

/**
 * Sends one provider update. The server finishes an update without its caller, so when the
 * connection is lost this waits for the result the server publishes on the provider. It never
 * sends the update again.
 */
export const updateProviderAndAwaitResult = Effect.fn("ProviderUpdate.awaitResult")(function* (
  input: EnvironmentRpcInput<typeof WS_METHODS.serverUpdateProvider>,
  registry: AtomRegistry.AtomRegistry,
  configAtom: Atom.Atom<ServerConfig | null>,
) {
  const connections = yield* EnvironmentRegistry.EnvironmentRegistry;
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const instanceId = input.instanceId ?? defaultInstanceIdForDriver(input.provider);
  const session = yield* currentSession();
  // Right after a reconnect the shared config can still be the one from before it.
  const opened = yield* Effect.option(session.initialConfig);
  const earlier = [Option.getOrUndefined(opened), registry.get(configAtom)].flatMap(
    (config) => updateStateOf(config?.providers, instanceId) ?? [],
  );

  const exit = yield* Effect.exit(
    requestInSession(session, WS_METHODS.serverUpdateProvider, input),
  );
  if (Exit.isSuccess(exit) || !isLostTransportCause(exit.cause)) return yield* exit;

  const progress = (connected: boolean, config: ServerConfig | null) => {
    const state = updateStateOf(config?.providers, instanceId);
    const own = state !== undefined && !earlier.some((other) => sameUpdate(other, state));
    if (config !== null && own && state.finishedAt !== null) {
      return { providers: config.providers } satisfies ServerProviderUpdatedPayload;
    }
    if (!connected) return "disconnected";
    return own && (state.status === "queued" || state.status === "running") ? "running" : "unknown";
  };
  const published = yield* Stream.zipLatestWith(
    // From the registry, because a changed connection entry gets a new supervisor.
    connections
      .stateChanges(supervisor.target.environmentId)
      .pipe(Stream.map(({ phase }) => phase === "connected")),
    AtomRegistry.toStream(registry, configAtom),
    progress,
  ).pipe(
    Stream.changes,
    Stream.switchMap((current) =>
      typeof current === "string"
        ? Stream.fromEffect(Effect.as(Effect.sleep(WAIT[current]), Option.none()))
        : Stream.succeed(Option.some(current)),
    ),
    Stream.runHead,
    Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.succeedNone }),
    Effect.timeoutOption(TOTAL_WAIT),
  );
  const result = Option.flatten(Option.flatten(published));
  if (Option.isSome(result)) return result.value;
  return yield* new EnvironmentRpcUnavailableError({
    environmentId: supervisor.target.environmentId,
    outcomeUnknown: true,
    ...translatableMessage(
      msg`The connection to ${{ host: supervisor.target.label }} was lost during the update, and its result is unknown. Check the provider version before you update again.`,
    ),
  });
});

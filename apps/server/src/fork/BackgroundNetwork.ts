/**
 * Fork: the server side of "Block background network contact". Each source of a contact that no
 * user action starts asks here first. See docs/fork/features.md "Block background network contact".
 *
 * @module fork/BackgroundNetwork
 */
import {
  allowsBackgroundNetwork,
  type BackgroundNetworkContact,
} from "@t3tools/contracts/forkSettings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";

/** The guard, bound to the settings service and managed policy of the caller's layer. */
export const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const policy = (yield* ManagedPolicy.ManagedPolicy).summary;

  /** Whether `contact` may run now. Settings that cannot be read block, like the default. */
  const allows = Effect.fn("BackgroundNetwork.allows")(function* (
    contact: BackgroundNetworkContact,
  ) {
    const current = yield* settings.getSettings.pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning("Background network contact blocked: settings unreadable.", {
          contact,
          cause,
        }),
      ),
      Effect.option,
    );
    const allowed =
      Option.isSome(current) && allowsBackgroundNetwork(current.value, contact, policy);
    if (!allowed) {
      yield* Effect.logDebug(`Blocked by "Block background network contact": ${contact}.`);
    }
    return allowed;
  });

  /** Waits until `contact` may run, so a change of the setting starts it without a restart. */
  const awaitAllowed = Effect.fn("BackgroundNetwork.awaitAllowed")(function* (
    contact: BackgroundNetworkContact,
  ) {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* settings.subscribeChanges;
        if (yield* allows(contact)) return;
        yield* Effect.logInfo(
          `Waiting for "Block background network contact" to allow: ${contact}.`,
        );
        yield* changes.pipe(
          Stream.filter((next) => allowsBackgroundNetwork(next, contact, policy)),
          Stream.runHead,
        );
      }),
    );
  });

  /** Waits until `contact` is blocked, so a running source can stop without a restart. */
  const awaitBlocked = Effect.fn("BackgroundNetwork.awaitBlocked")(function* (
    contact: BackgroundNetworkContact,
  ) {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* settings.subscribeChanges;
        if (!(yield* allows(contact))) return;
        yield* changes.pipe(
          Stream.filter((next) => !allowsBackgroundNetwork(next, contact, policy)),
          Stream.runHead,
        );
      }),
    );
  });

  return { allows, awaitAllowed, awaitBlocked } as const;
});

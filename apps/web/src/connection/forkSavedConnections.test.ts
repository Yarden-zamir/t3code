import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { EMPTY_CONNECTION_CATALOG_DOCUMENT } from "@t3tools/client-runtime/platform";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as ForkSavedConnections from "./forkSavedConnections";
import { makeCatalogStore } from "./storage";

const stored = `{"schemaVersion":1,"targets":[],"profiles":[],"credentials":[],"remoteDpopTokens":[],"disabledEnvironmentIds":["saved"]}`;
const denied = new ConnectionTransientError({ reason: "remote-unavailable", detail: "denied" });

/** Opens a catalog whose keychain answers when the test says so. */
const open = Effect.fn("test.open_catalog")(function* () {
  const answer = yield* Deferred.make<string, ConnectionTransientError>();
  const events: string[] = [];
  const store = yield* makeCatalogStore({
    read: Deferred.await(answer),
    write: () => Effect.sync(() => void events.push("write")),
  });
  const opening = yield* Effect.forkChild(
    ForkSavedConnections.openCatalog(store, {
      setState: (state) => void events.push(state),
      reload: () => void events.push("reload"),
    }),
    { startImmediately: true },
  );
  return { answer, events, opening };
});

const expectUnknown = Effect.fn("test.expect_unknown")(function* (
  catalog: Effect.Success<ReturnType<typeof ForkSavedConnections.openCatalog>>,
) {
  expect(yield* catalog.read).toEqual(EMPTY_CONNECTION_CATALOG_DOCUMENT);
  expect(Exit.isFailure(yield* Effect.exit(catalog.readStored))).toBe(true);
  expect(Exit.isFailure(yield* Effect.exit(catalog.update((document) => document)))).toBe(true);
});

describe("ForkSavedConnections.openCatalog", () => {
  it.effect("gives the stored list when the keychain does not ask", () =>
    Effect.gen(function* () {
      const { answer, events, opening } = yield* open();
      yield* Deferred.succeed(answer, stored);
      const catalog = yield* Fiber.join(opening);
      expect((yield* catalog.read).disabledEnvironmentIds).toEqual([EnvironmentId.make("saved")]);
      expect(events).toEqual(["ready"]);
    }),
  );

  it.effect("opens while the keychain waits, writes nothing, and reloads on the answer", () =>
    Effect.gen(function* () {
      const { answer, events, opening } = yield* open();
      yield* TestClock.adjust("2 seconds");
      yield* expectUnknown(yield* Fiber.join(opening));
      expect(events).toEqual(["waiting"]);

      yield* Deferred.succeed(answer, stored);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("1 second");
      expect(events).toEqual(["waiting", "loaded", "reload"]);
    }),
  );

  it.effect.each(["at once", "late"])("keeps the list unknown after Deny %s", (when) =>
    Effect.gen(function* () {
      const { answer, events, opening } = yield* open();
      if (when === "late") yield* TestClock.adjust("2 seconds");
      yield* Deferred.fail(answer, denied);
      yield* expectUnknown(yield* Fiber.join(opening));
      yield* TestClock.adjust("1 second");
      expect(events.at(-1)).toBe("unavailable");
      expect(events).not.toContain("write");
    }),
  );
});

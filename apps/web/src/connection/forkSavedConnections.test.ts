import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { EMPTY_CONNECTION_CATALOG_DOCUMENT } from "@t3tools/client-runtime/platform";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { translatableDetail } from "@t3tools/client-runtime/errors";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { msg, mSource } from "gt-react";
import { vi } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import * as ForkSavedConnections from "./forkSavedConnections";
import { makeCatalogStore } from "./storage";

const stored = `{"schemaVersion":1,"targets":[],"profiles":[],"credentials":[],"remoteDpopTokens":[],"disabledEnvironmentIds":["saved"]}`;
const failure = (cause: string) =>
  new ConnectionTransientError({
    reason: "remote-unavailable",
    ...translatableDetail(msg`Could not load: ${{ cause }}`),
  });
const denied = failure("protection failed during check-encryption-availability at /catalog.json");

/** Opens a catalog whose keychain answers when the test says so. */
const open = Effect.fn("test.open_catalog")(function* (platform = "MacIntel") {
  vi.stubGlobal("navigator", { platform });
  yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()));
  appAtomRegistry.set(ForkSavedConnections.savedConnectionsAtom, "loading");
  const answer = yield* Deferred.make<string, ConnectionTransientError>();
  let writes = 0;
  const store = yield* makeCatalogStore({
    read: Deferred.await(answer),
    write: () => Effect.sync(() => void (writes += 1)),
  });
  const opening = yield* Effect.forkChild(ForkSavedConnections.openCatalogWithin(store), {
    startImmediately: true,
  });
  return { answer, store, writes: () => writes, opening };
});

const expectUnknown = Effect.fn("test.expect_unknown")(function* (
  catalog: Effect.Success<ReturnType<typeof ForkSavedConnections.openCatalogWithin>>,
) {
  expect(yield* catalog.read).toEqual(EMPTY_CONNECTION_CATALOG_DOCUMENT);
  // The registry reads this to start. A refusal took the environment of this machine down too.
  expect(yield* catalog.readStored).toEqual(EMPTY_CONNECTION_CATALOG_DOCUMENT);
  expect(Exit.isFailure(yield* Effect.exit(catalog.update((document) => document)))).toBe(true);
});

const state = () => appAtomRegistry.get(ForkSavedConnections.savedConnectionsAtom);

/** Tries a pairing, and says whether it reached the exchange of its one-time code. */
const pairs = Effect.fn("test.pairs")(function* () {
  let exchanged = false;
  yield* ForkSavedConnections.whenListed(Effect.sync(() => (exchanged = true))).pipe(Effect.exit);
  return exchanged;
});

describe("ForkSavedConnections", () => {
  it.effect("refuses a pairing before the first read of the list is done", () =>
    Effect.gen(function* () {
      vi.stubGlobal("window", { desktopBridge: {} });
      vi.stubGlobal("navigator", { platform: "MacIntel" });
      vi.resetModules();
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()));
      const fresh = yield* Effect.promise(() => import("./forkSavedConnections"));
      let exchanged = false;
      yield* fresh.whenListed(Effect.sync(() => (exchanged = true))).pipe(Effect.exit);
      expect(exchanged).toBe(false);
      expect(mSource(fresh.savedConnectionsProblem())).toBe(
        "Still loading saved connections. Try again shortly.",
      );
      expect(fresh.completeCatalog({ isReady: true }).isReady).toBe(false);
    }),
  );

  it.effect("gives the stored list when the keychain does not ask", () =>
    Effect.gen(function* () {
      const { answer, opening } = yield* open();
      yield* Deferred.succeed(answer, stored);
      const catalog = yield* Fiber.join(opening);
      expect((yield* catalog.read).disabledEnvironmentIds).toEqual([EnvironmentId.make("saved")]);
      expect(state()).toBe("ready");
      expect(yield* pairs()).toBe(true);
    }),
  );

  it.effect("opens while the keychain waits, and has the list after a late answer", () =>
    Effect.gen(function* () {
      const { answer, store, writes, opening } = yield* open();
      yield* TestClock.adjust("2 seconds");
      const catalog = yield* Fiber.join(opening);
      expect(state()).toBe("waiting");
      yield* expectUnknown(catalog);
      expect(yield* pairs()).toBe(false);
      expect(writes()).toBe(0);

      yield* Deferred.succeed(answer, stored);
      yield* TestClock.adjust("1 second");
      expect(state()).toBe("loaded");
      // This registry started without the list, so its writes stay refused.
      yield* expectUnknown(catalog);
      expect(writes()).toBe(0);

      const again = yield* ForkSavedConnections.openCatalogWithin(store);
      expect((yield* again.readStored).disabledEnvironmentIds).toEqual([
        EnvironmentId.make("saved"),
      ]);
      expect(appAtomRegistry.get(ForkSavedConnections.lateEnvironmentIdsAtom)).toEqual([]);
      // The views do not show the machines yet, so a pairing could add one of them again.
      expect(yield* pairs()).toBe(false);
    }),
  );

  it.effect("does not blame the keychain for a damaged list", () =>
    Effect.gen(function* () {
      const { answer, writes, opening } = yield* open();
      yield* Deferred.fail(answer, failure("Failed to decode the document at /catalog.json"));
      yield* expectUnknown(yield* Fiber.join(opening));
      expect(state()).toBe("unreadable");
      expect(writes()).toBe(0);
    }),
  );

  it.effect("names the Mac keychain only on a Mac", () =>
    Effect.gen(function* () {
      const { answer, opening } = yield* open("Linux x86_64");
      yield* Deferred.fail(answer, denied);
      yield* Fiber.join(opening);
      expect(state()).toBe("unreadable");
    }),
  );

  it.effect.each([
    ["of a newer version", stored.replace('"schemaVersion":1', '"schemaVersion":2')],
    ["that is empty", ""],
  ] as const)("keeps a list %s as it is", ([, list]) =>
    Effect.gen(function* () {
      const { answer, writes, opening } = yield* open();
      yield* Deferred.succeed(answer, list);
      yield* expectUnknown(yield* Fiber.join(opening));
      expect(state()).toBe("unreadable");
      expect(writes()).toBe(0);
    }),
  );

  it.effect.each(["at once", "late"])("keeps the list unknown after Deny %s", (when) =>
    Effect.gen(function* () {
      const { answer, writes, opening } = yield* open();
      if (when === "late") yield* TestClock.adjust("2 seconds");
      yield* Deferred.fail(answer, denied);
      yield* expectUnknown(yield* Fiber.join(opening));
      yield* TestClock.adjust("1 second");
      expect(state()).toBe("unavailable");
      expect(yield* pairs()).toBe(false);
      expect(writes()).toBe(0);
    }),
  );
});

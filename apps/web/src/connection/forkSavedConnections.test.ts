import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { EMPTY_CONNECTION_CATALOG_DOCUMENT } from "@t3tools/client-runtime/platform";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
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
  const answer = yield* Deferred.make<string, ConnectionTransientError>();
  let writes = 0;
  const store = yield* makeCatalogStore({
    read: Deferred.await(answer),
    write: () => Effect.sync(() => void (writes += 1)),
  });
  const opening = yield* Effect.forkChild(ForkSavedConnections.openCatalogWithin(store), {
    startImmediately: true,
  });
  return { answer, writes: () => writes, opening };
});

const expectUnknown = Effect.fn("test.expect_unknown")(function* (
  catalog: Effect.Success<ReturnType<typeof ForkSavedConnections.openCatalogWithin>>,
) {
  expect(yield* catalog.read).toEqual(EMPTY_CONNECTION_CATALOG_DOCUMENT);
  // The registry starts with one read of the stored list. It failed, and took this machine down.
  expect(yield* catalog.readStored).toEqual(EMPTY_CONNECTION_CATALOG_DOCUMENT);
  expect(Exit.isFailure(yield* Effect.exit(catalog.readStored))).toBe(true);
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
      vi.stubGlobal("window", { desktopBridge: {}, addEventListener: () => {} });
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

  it.effect("opens while the keychain waits, and keeps codes and the list until the reload", () =>
    Effect.gen(function* () {
      const { answer, writes, opening } = yield* open();
      yield* TestClock.adjust("2 seconds");
      const catalog = yield* Fiber.join(opening);
      expect(state()).toBe("waiting");
      expect(yield* pairs()).toBe(false);

      yield* Deferred.succeed(answer, stored);
      yield* TestClock.adjust("1 second");
      expect(state()).toBe("loaded");
      yield* expectUnknown(catalog);
      expect(yield* pairs()).toBe(false);
      expect(writes()).toBe(0);
    }),
  );

  it.effect("starts from the first answer when a second read never ends", () =>
    Effect.gen(function* () {
      vi.stubGlobal("navigator", { platform: "MacIntel" });
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()));
      let reads = 0;
      const store = yield* makeCatalogStore({
        read: Effect.suspend(() => ((reads += 1) === 1 ? Effect.succeed(stored) : Effect.never)),
        write: () => Effect.void,
      });
      const catalog = yield* ForkSavedConnections.openCatalogWithin(store);
      const start = yield* Effect.forkChild(catalog.readStored, { startImmediately: true });
      yield* TestClock.adjust("1 minute");
      const list = start.pollUnsafe();
      expect(list && Exit.isSuccess(list) && list.value.disabledEnvironmentIds).toEqual(["saved"]);
      // A later read decides about removals, so it asks for the stored list again.
      const later = yield* Effect.forkChild(catalog.readStored, { startImmediately: true });
      expect(later.pollUnsafe()).toBeUndefined();
      expect(reads).toBe(2);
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

  it("starts a new list only over one that still cannot be read", async () => {
    const writes: string[] = [];
    const start = (read: () => Promise<string | null>, accepts = true) => {
      writes.length = 0;
      appAtomRegistry.set(ForkSavedConnections.savedConnectionsAtom, "unreadable");
      return ForkSavedConnections.startNewSavedConnections({
        getConnectionCatalog: read,
        setConnectionCatalog: async (raw: string) => {
          writes.push(raw);
          return accepts;
        },
      } as unknown as DesktopBridge);
    };
    const damaged = () => Promise.reject(new Error("Failed to decode encryptedCatalog"));
    expect(await start(damaged)).toBe(true);
    expect(writes).toHaveLength(1);
    expect(state()).toBe("loaded");

    // No copy is made of a readable list, so it must never be replaced.
    expect(await start(async () => stored)).toBe(true);
    expect(writes).toEqual([]);
    expect(state()).toBe("loaded");

    expect(await start(damaged, false)).toBe(false);
    expect(state()).toBe("unreadable");
  });
});

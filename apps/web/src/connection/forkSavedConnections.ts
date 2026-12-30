import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { translatableDetail } from "@t3tools/client-runtime/errors";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
} from "@t3tools/client-runtime/platform";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import { isMacPlatform } from "@t3tools/shared/keybindingMatching";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { retryStaleWrites } from "./forkCatalogStore";
import type { makeCatalogStore } from "./storage";

type CatalogStore = Effect.Success<ReturnType<typeof makeCatalogStore>>;

/**
 * `loading`: the first read runs. `waiting`: the Mac keychain has not answered. `unavailable`: it
 * refused. `unreadable`: the read failed for another reason. `loaded`: the read ended after the app
 * opened. Only `ready` says that the list is complete.
 */
export type SavedConnectionsState =
  | "ready"
  | "loading"
  | "waiting"
  | "unavailable"
  | "unreadable"
  | "loaded";

/** The desktop app keeps the list in a file that can fail to open. A browser starts a new one. */
const isDesktop = () => typeof window !== "undefined" && window.desktopBridge !== undefined;

let isTouched = false;
/** Whether anybody used this page since it opened. It counts from the first script of the page. */
export const isPageTouched = () => isTouched;
if (isDesktop()) {
  for (const type of ["pointerdown", "keydown", "input", "paste", "drop"]) {
    window.addEventListener(type, () => (isTouched = true), { capture: true, once: true });
  }
}

export const savedConnectionsAtom = Atom.make<SavedConnectionsState>(
  isDesktop() ? "loading" : "ready",
).pipe(Atom.keepAlive, Atom.withLabel("fork-saved-connections"));

/** The catalog, which is not ready while machines are missing that are only late. */
export const completeCatalog = <C extends { readonly isReady: boolean }>(catalog: C): C =>
  appAtomRegistry.get(savedConnectionsAtom) === "ready" ? catalog : { ...catalog, isReady: false };

/** Why the list of saved connections is unknown, for the message resolver, or null. */
export const savedConnectionsProblem = (): string | null => {
  const state = appAtomRegistry.get(savedConnectionsAtom);
  if (state === "ready") return null;
  return state === "loading"
    ? msg("Still loading saved connections. Try again shortly.")
    : msg(
        "The connections to other machines are not loaded. The key icon in the sidebar shows why.",
      );
};

/** Runs only with a known list. A pairing that cannot be saved would use up its one-time code. */
export const whenListed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend((): Effect.Effect<A, E | ConnectionTransientError, R> => {
    const problem = savedConnectionsProblem();
    if (problem === null) return effect;
    return Effect.fail(
      new ConnectionTransientError({
        reason: "remote-unavailable",
        ...translatableDetail(problem),
      }),
    );
  });

/**
 * The registry reads the stored list to start, and without an answer no machine works, not even
 * this one. It gets what the opening found. Later reads decide about removals and sign-outs, so
 * they need the real list.
 */
const startingWith = (
  first: CatalogStore["read"],
  later: CatalogStore["readStored"],
): CatalogStore["readStored"] => {
  let isRegistryStarted = false;
  return Effect.suspend(() => {
    if (isRegistryStarted) return later;
    isRegistryStarted = true;
    return first;
  });
};

/** The desktop app names the step that failed. Only a Mac asks a keychain, and in only one step. */
const stateAfter = (read: Exit.Exit<unknown, unknown>): SavedConnectionsState => {
  if (Exit.isSuccess(read)) return "loaded";
  const refused =
    isMacPlatform(navigator.platform) &&
    Cause.pretty(read.cause).includes("check-encryption-availability");
  return refused ? "unavailable" : "unreadable";
};

// A read without a question takes milliseconds.
const READ_WAIT = "2 seconds";

/**
 * Fork: opens the app without the saved connections while the Mac keychain waits for a password,
 * so the environment of this machine works meanwhile. The list is unknown then, not empty: a
 * write fails, because it would replace the stored one. `useLateConnections` brings a late list.
 */
export const openCatalogWithin = Effect.fn("web.fork.savedConnections.open")(function* (
  store: CatalogStore,
  wait: Duration.Input = READ_WAIT,
) {
  const setState = (state: SavedConnectionsState) =>
    Effect.sync(() => appAtomRegistry.set(savedConnectionsAtom, state));
  const reading = yield* store.read.pipe(Effect.exit, Effect.forkScoped);
  const read = yield* Fiber.join(reading).pipe(Effect.timeoutOption(wait));
  if (Option.isSome(read) && Exit.isSuccess(read.value)) {
    yield* setState("ready");
    return { ...store, readStored: startingWith(store.read, store.readStored) };
  }
  yield* setState(Option.isSome(read) ? stateAfter(read.value) : "waiting");
  yield* Fiber.join(reading).pipe(
    Effect.flatMap((late) => setState(stateAfter(late))),
    Effect.forkScoped,
  );
  const unknown = whenListed(Effect.die("The saved connections are listed."));
  const empty = Effect.succeed(EMPTY_CONNECTION_CATALOG_DOCUMENT);
  return {
    read: empty,
    readStored: startingWith(empty, unknown),
    update: () => unknown,
  } satisfies CatalogStore;
});

const CatalogJson = Schema.fromJsonString(ConnectionCatalogDocument);
const decodeCatalogJson = Schema.decodeUnknownOption(CatalogJson);
const EMPTY_CATALOG_JSON = Schema.encodeSync(CatalogJson)(EMPTY_CONNECTION_CATALOG_DOCUMENT);

/**
 * After a yes from the person: the way out of a list that stays unreadable. The desktop app copies
 * the old file before it writes. A list that can be read by now has no copy, so it stays.
 */
export async function startNewSavedConnections(bridge: DesktopBridge): Promise<boolean> {
  const stored = await bridge.getConnectionCatalog().catch(() => null);
  const isReadable = stored !== null && Option.isSome(decodeCatalogJson(stored));
  const isUsable = isReadable || (await bridge.setConnectionCatalog(EMPTY_CATALOG_JSON));
  if (isUsable) appAtomRegistry.set(savedConnectionsAtom, "loaded");
  return isUsable;
}

/** Only the keychain of a Mac can ask a person, so only a Mac stops waiting. */
export const openCatalog = (store: CatalogStore) =>
  isDesktop()
    ? openCatalogWithin(store, isMacPlatform(navigator.platform) ? READ_WAIT : Duration.infinity)
    : Effect.succeed(retryStaleWrites(store));

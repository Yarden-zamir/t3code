import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { translatableDetail } from "@t3tools/client-runtime/errors";
import {
  type ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
} from "@t3tools/client-runtime/platform";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isMacPlatform } from "@t3tools/shared/keybindingMatching";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import type { makeCatalogStore } from "./storage";

type CatalogStore = Effect.Success<ReturnType<typeof makeCatalogStore>>;

/**
 * `loading`: the first read runs. `waiting`: the Mac keychain has not answered. `unavailable`: it
 * refused. `unreadable`: the read failed for another reason. `loaded`: the list came after the app
 * opened, and `useLateConnections` still has to connect it. Only `ready` says that the list is
 * complete.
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

export const savedConnectionsAtom = Atom.make<SavedConnectionsState>(
  isDesktop() ? "loading" : "ready",
).pipe(Atom.keepAlive, Atom.withLabel("fork-saved-connections"));

/** The saved machines that the views still have to show after a late answer. */
export const lateEnvironmentIdsAtom = Atom.make<ReadonlyArray<EnvironmentId> | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork-late-environment-ids"),
);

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
 * write fails, because it would replace the stored one. A late list needs a new connection runtime,
 * which `useLateConnections` starts.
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
    if (appAtomRegistry.get(savedConnectionsAtom) === "loaded") {
      // The views still show the runtime before this one.
      const ids = read.value.value.targets.map((target) => target.environmentId);
      appAtomRegistry.set(lateEnvironmentIdsAtom, ids);
    } else yield* setState("ready");
    return store;
  }
  yield* setState(Option.isSome(read) ? stateAfter(read.value) : "waiting");
  yield* Fiber.join(reading).pipe(
    Effect.flatMap((late) => setState(stateAfter(late))),
    Effect.forkScoped,
  );
  const unknown = whenListed(Effect.die("The saved connections are listed."));
  const empty = Effect.succeed(EMPTY_CONNECTION_CATALOG_DOCUMENT);
  // Every read answers: the registry reads the list to start, and without it no machine works.
  // Refusing the writes is enough to keep the stored list.
  return { read: empty, readStored: empty, update: () => unknown } satisfies CatalogStore;
});

/** Only the keychain of a Mac can ask a person, so only a Mac stops waiting. */
export const openCatalog = (store: CatalogStore) =>
  isDesktop()
    ? openCatalogWithin(store, isMacPlatform(navigator.platform) ? READ_WAIT : Duration.infinity)
    : Effect.succeed(store);

export const requestHeadersOf = (document: ConnectionCatalogDocument, origin: string) =>
  document.requestHeaders.find((value) => value.origin === origin)?.headers ?? [];

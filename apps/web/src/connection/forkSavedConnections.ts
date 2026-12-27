import { translatableDetail } from "@t3tools/client-runtime/errors";
import { ConnectionTransientError, RequestHeaderStore } from "@t3tools/client-runtime/connection";
import {
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  setRequestHeadersInCatalog,
} from "@t3tools/client-runtime/platform";
import { isMacPlatform } from "@t3tools/shared/keybindingMatching";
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
 * `waiting`: the Mac keychain has not answered. `unavailable`: it refused. `loaded`: it answered
 * late and an unsaved file held the reload back.
 */
export type SavedConnectionsState = "ready" | "waiting" | "unavailable" | "loaded";

export const savedConnectionsAtom = Atom.make<SavedConnectionsState>("ready").pipe(
  Atom.keepAlive,
  Atom.withLabel("fork-saved-connections"),
);

// A read without a question takes milliseconds.
const READ_WAIT = "2 seconds";

/**
 * Fork: opens the app without the saved connections while the Mac keychain waits for a password,
 * so the environment of this machine works meanwhile. The list is unknown then, not empty: a
 * write fails, because it would replace the stored one. A late answer loads the page again, which
 * builds every connection from the real list.
 */
export const openCatalog = Effect.fn("web.fork.savedConnections.open")(function* (
  store: CatalogStore,
  options: {
    readonly setState: (state: SavedConnectionsState) => void;
    readonly reload: () => void;
  },
) {
  const setState = (state: SavedConnectionsState) => Effect.sync(() => options.setState(state));
  const reading = yield* store.read.pipe(Effect.exit, Effect.forkScoped);
  const read = yield* Fiber.join(reading).pipe(Effect.timeoutOption(READ_WAIT));
  if (Option.isSome(read) && Exit.isSuccess(read.value)) {
    yield* setState("ready");
    return store;
  }
  if (Option.isSome(read)) {
    yield* setState("unavailable");
  } else {
    yield* setState("waiting");
    yield* Fiber.join(reading).pipe(
      Effect.flatMap((late) =>
        Exit.isSuccess(late)
          ? setState("loaded").pipe(Effect.andThen(Effect.sync(options.reload)))
          : setState("unavailable"),
      ),
      Effect.forkScoped,
    );
  }
  const unknown = Effect.fail(
    new ConnectionTransientError({
      reason: "remote-unavailable",
      ...translatableDetail(
        msg("The saved connections are not loaded, because the Mac keychain gave no access."),
      ),
    }),
  );
  return {
    read: Effect.succeed(EMPTY_CONNECTION_CATALOG_DOCUMENT),
    readStored: unknown,
    update: () => unknown,
  } satisfies CatalogStore;
});

/** Only the desktop app on a Mac reads the list from a keychain that can ask a person. */
export const openCatalogOfThisApp = (store: CatalogStore) =>
  window.desktopBridge !== undefined && isMacPlatform(navigator.platform)
    ? openCatalog(store, {
        setState: (state) => appAtomRegistry.set(savedConnectionsAtom, state),
        reload: () => window.location.reload(),
      })
    : Effect.succeed(store);

export const makeRequestHeaderStore = (catalog: CatalogStore) =>
  RequestHeaderStore.of({
    get: Effect.fn("RequestHeaderStore.get")(function (origin) {
      return catalog.read.pipe(
        Effect.map(
          (document) =>
            document.requestHeaders.find((value) => value.origin === origin)?.headers ?? [],
        ),
      );
    }),
    set: Effect.fn("RequestHeaderStore.set")(function (origin, headers) {
      return catalog.update((document) => setRequestHeadersInCatalog(document, origin, headers));
    }),
  });

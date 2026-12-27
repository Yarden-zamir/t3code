import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Electron from "electron";

import * as ElectronSafeStorage from "./ElectronSafeStorage.ts";

type AsyncSafeStorage = Pick<Electron.SafeStorage, "encryptStringAsync" | "decryptStringAsync">;
type Calls = Pick<
  ElectronSafeStorage.ElectronSafeStorage["Service"],
  "isEncryptionAvailable" | "encryptString" | "decryptString"
>;

/** The end of this process, replaceable in a test. */
export interface ProcessEnd {
  readonly onExit: (listener: () => void) => void;
  readonly kill: () => void;
}

/**
 * Fork: macOS can ask for the keychain password after an update. These calls wait on a worker
 * thread, with the key and format of the synchronous ones. Without the key, "available" fails:
 * `false` would read as "nothing is stored". With the key, a file that cannot be decrypted had a
 * key that is lost, so the store still replaces it and keeps a copy.
 */
export function makeCalls(storage: AsyncSafeStorage, processEnd: ProcessEnd): Calls {
  let waiting = 0;
  let watchesExit = false;
  const wait = async <A>(call: () => Promise<A>): Promise<A> => {
    if (!watchesExit) {
      watchesExit = true;
      // Chromium joins the waiting worker thread at exit, so a quit or an update would hang until
      // someone answers.
      processEnd.onExit(() => {
        if (waiting > 0) processEnd.kill();
      });
    }
    waiting += 1;
    try {
      return await call();
    } finally {
      waiting -= 1;
    }
  };
  return {
    // `isAsyncEncryptionAvailable` answers true without a key too.
    isEncryptionAvailable: Effect.tryPromise({
      try: () => wait(() => storage.encryptStringAsync("t3")),
      catch: (cause) => new ElectronSafeStorage.ElectronSafeStorageAvailabilityError({ cause }),
    }).pipe(Effect.as(true)),
    encryptString: Effect.fn("ForkMacKeychain.encryptString")(function (value) {
      return Effect.tryPromise({
        try: () => wait(() => storage.encryptStringAsync(value)),
        catch: (cause) => new ElectronSafeStorage.ElectronSafeStorageEncryptError({ cause }),
      });
    }),
    decryptString: Effect.fn("ForkMacKeychain.decryptString")(function (value) {
      return Effect.tryPromise({
        try: () => wait(() => storage.decryptStringAsync(Buffer.from(value))),
        catch: (cause) => new ElectronSafeStorage.ElectronSafeStorageDecryptError({ cause }),
      }).pipe(Effect.map(({ result }) => result));
    }),
  };
}

/** Electron's safe storage. Only macOS changes: Windows and Linux ask nobody for a password. */
export const layer = Layer.effect(
  ElectronSafeStorage.ElectronSafeStorage,
  Effect.gen(function* () {
    const storage = yield* ElectronSafeStorage.ElectronSafeStorage;
    if ((yield* HostProcess.Platform) !== "darwin") return storage;
    return {
      ...storage,
      ...makeCalls(Electron.safeStorage, {
        onExit: (listener) => void process.once("exit", listener),
        kill: () => void process.kill(process.pid, "SIGKILL"),
      }),
    };
  }),
).pipe(Layer.provide(ElectronSafeStorage.layer));

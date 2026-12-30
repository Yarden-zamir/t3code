import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopConnectionCatalogStore from "../app/DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopSavedEnvironments from "../settings/DesktopSavedEnvironments.ts";
import * as ElectronSafeStorage from "./ElectronSafeStorage.ts";
import * as ForkMacKeychain from "./forkMacKeychain.ts";

/** A keychain that a person answers. As in Electron, one answer holds for the whole process. */
function makeKeychain() {
  let answer: (allowed: boolean) => void = () => {};
  const answered = new Promise<boolean>((resolve) => {
    answer = resolve;
  });
  let ask = () => {};
  const asked = new Promise<void>((resolve) => {
    ask = resolve;
  });
  const needKey = async () => {
    ask();
    if (!(await answered)) throw new Error("temporarily unavailable");
  };
  let exit = () => {};
  let kills = 0;
  const calls = ForkMacKeychain.makeCalls(
    {
      encryptStringAsync: async (value) => {
        await needKey();
        return Buffer.from(`v10${value}`);
      },
      decryptStringAsync: async (value) => {
        await needKey();
        const text = value.toString();
        if (!text.startsWith("v10")) throw new Error("Error while decrypting");
        return { result: text.slice(3), shouldReEncrypt: false };
      },
    },
    {
      onExit: (listener) => {
        exit = listener;
      },
      kill: () => {
        kills += 1;
      },
    },
  );
  return {
    calls,
    asked: Effect.promise(() => asked),
    answer: (allowed: boolean) => answer(allowed),
    exit: () => exit(),
    kills: () => kills,
  };
}

const layerStore = (
  baseDir: string,
  calls: ReturnType<typeof ForkMacKeychain.makeCalls>,
  fileSystem: FileSystem.FileSystem,
) => {
  const layerDependencies = Layer.mergeAll(
    DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/src",
      homeDirectory: baseDir,
      platform: "darwin",
      processArch: "arm64",
      appVersion: "1.2.3",
      appPath: "/repo",
      isPackaged: true,
      resourcesPath: "/missing/resources",
      runningUnderArm64Translation: false,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: baseDir })),
      ),
    ),
    Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
      ...calls,
      selectedStorageBackend: Effect.succeedNone,
    }),
    NodeServices.layer,
    NodeCrypto.layer,
    Layer.succeed(FileSystem.FileSystem, fileSystem),
  );
  return DesktopConnectionCatalogStore.layer.pipe(
    Layer.provideMerge(DesktopSavedEnvironments.layer.pipe(Layer.provideMerge(layerDependencies))),
    Layer.provideMerge(layerDependencies),
  );
};

const FILE = "connection-catalog.json";

/** Runs against a store that already holds `stored`, as an earlier version left it. */
const withStoredCatalog = <A, E>(
  calls: ReturnType<typeof ForkMacKeychain.makeCalls>,
  encrypted: string,
  use: (context: {
    readonly store: DesktopConnectionCatalogStore.DesktopConnectionCatalogStore["Service"];
    readonly files: Effect.Effect<ReadonlyArray<readonly [string, string]>>;
    readonly write: (text: string) => Effect.Effect<void>;
    /** Puts a folder in place of the file, so that a read fails. Returns how to undo it. */
    readonly breakReads: Effect.Effect<Effect.Effect<void>>;
  }) => Effect.Effect<A, E>,
  change: (fileSystem: FileSystem.FileSystem) => FileSystem.FileSystem = (same) => same,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-mac-keychain-test-" });
    return yield* Effect.gen(function* () {
      const environment = yield* DesktopEnvironment.DesktopEnvironment;
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
      yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
      const file = environment.path.join(environment.stateDir, FILE);
      const encryptedCatalog = Buffer.from(encrypted).toString("base64");
      yield* fileSystem.writeFileString(
        file,
        `{"version":1,"encryptedCatalog":"${encryptedCatalog}"}\n`,
      );
      const files = Effect.gen(function* () {
        const names = yield* fileSystem.readDirectory(environment.stateDir);
        return yield* Effect.forEach(names.toSorted(), (name) =>
          fileSystem
            .readFileString(environment.path.join(environment.stateDir, name))
            .pipe(Effect.map((text) => [name, text] as const)),
        );
      }).pipe(Effect.orDie);
      const write = (text: string) => fileSystem.writeFileString(file, text).pipe(Effect.orDie);
      const aside = `${file}.aside`;
      const breakReads = Effect.gen(function* () {
        yield* fileSystem.rename(file, aside);
        yield* fileSystem.makeDirectory(file);
        return Effect.orDie(
          Effect.andThen(
            fileSystem.remove(file, { recursive: true }),
            fileSystem.rename(aside, file),
          ),
        );
      }).pipe(Effect.orDie);
      return yield* use({ store, files, write, breakReads });
    }).pipe(Effect.provide(layerStore(baseDir, calls, change(fileSystem))));
  }).pipe(Effect.provide(NodeServices.layer));

describe("ForkMacKeychain", () => {
  it.effect("reads the stored list after a late answer, without blocking meanwhile", () => {
    const keychain = makeKeychain();
    return withStoredCatalog(keychain.calls, "v10stored", ({ store }) =>
      Effect.gen(function* () {
        const reading = yield* Effect.forkChild(store.get, { startImmediately: true });
        yield* keychain.asked;
        assert.isUndefined(reading.pollUnsafe());
        keychain.answer(true);
        assert.deepEqual(yield* Fiber.join(reading), Option.some("stored"));
      }),
    );
  });

  it.effect("after Deny, neither a read nor a later save touches the stored file", () => {
    const keychain = makeKeychain();
    keychain.answer(false);
    return withStoredCatalog(keychain.calls, "v10stored", ({ store, files }) =>
      Effect.gen(function* () {
        const before = yield* files;
        // The window reads this step from the message (forkSavedConnections.ts).
        const refused = yield* Effect.flip(store.get);
        assert.include(refused.message, "check-encryption-availability");
        assert.isTrue(Exit.isFailure(yield* Effect.exit(store.set("{}"))));
        assert.deepEqual(yield* files, before);
      }),
    );
  });

  it.effect(
    "starts a new list over a damaged one after a copy, and never over a readable one",
    () => {
      const keychain = makeKeychain();
      keychain.answer(true);
      return withStoredCatalog(keychain.calls, "damaged", ({ store, files }) =>
        Effect.gen(function* () {
          const before = yield* files;
          const refused = yield* Effect.flip(store.get);
          // The window must not take it for a refused keychain (forkSavedConnections.ts).
          assert.notInclude(refused.message, "check-encryption-availability");
          assert.equal((yield* files)[0]![1], before[0]![1]);

          assert.equal(yield* store.startNew, "ready");
          const list = Option.getOrThrow(yield* store.get);
          assert.include(list, '"targets":[]');
          const after = yield* files;
          assert.isTrue(after.some(([name, text]) => name !== FILE && text === before[0]![1]));
          // The second try finds a readable list.
          assert.equal(yield* store.startNew, "ready");
          assert.deepEqual(yield* files, after);
        }),
      );
    },
  );

  it.effect.each([
    ["of a newer version", 'v10{"schemaVersion":2}', true],
    ["that is no list", "v10stored", true],
    [
      "that is readable",
      'v10{"schemaVersion":1,"targets":[],"profiles":[],"credentials":[],"remoteDpopTokens":[]}',
      false,
    ],
  ] as const)("replaces a list %s: only with a copy", ([, encrypted, isReplaced]) => {
    const keychain = makeKeychain();
    keychain.answer(true);
    return withStoredCatalog(keychain.calls, encrypted, ({ store, files }) =>
      Effect.gen(function* () {
        const [stored] = yield* files;
        assert.equal(yield* store.startNew, "ready");
        const after = yield* files;
        const copies = after.filter(([name, text]) => name !== FILE && text === stored![1]);
        assert.equal(copies.length, isReplaced ? 1 : 0);
        assert.equal(after.find(([name]) => name === FILE)![1] === stored![1], !isReplaced);
      }),
    );
  });

  it.effect(
    "replaces nothing after Deny, also when the damaged file came before the question",
    () => {
      const keychain = makeKeychain();
      keychain.answer(false);
      return withStoredCatalog(keychain.calls, "v10stored", ({ store, files, write }) =>
        Effect.gen(function* () {
          yield* write("{damaged");
          const before = yield* files;
          assert.equal(yield* store.startNew, "denied");
          assert.deepEqual(yield* files, before);
        }),
      );
    },
  );

  it.effect("replaces nothing when the file cannot be read", () => {
    const keychain = makeKeychain();
    keychain.answer(true);
    return withStoredCatalog(keychain.calls, "damaged", ({ store, files, breakReads }) =>
      Effect.gen(function* () {
        const before = yield* files;
        const repair = yield* breakReads;
        assert.equal(yield* store.startNew, "failed");
        yield* repair;
        assert.deepEqual(yield* files, before);
      }),
    );
  });

  it.effect("never replaces a list that is written during the recovery", () => {
    const keychain = makeKeychain();
    keychain.answer(true);
    let onEncrypt = Effect.void;
    const calls = {
      ...keychain.calls,
      encryptString: (value: string) =>
        Effect.suspend(() => onEncrypt).pipe(Effect.andThen(keychain.calls.encryptString(value))),
    };
    return withStoredCatalog(calls, "damaged", ({ store, files, write }) =>
      Effect.gen(function* () {
        const readable = `{"version":1,"encryptedCatalog":"${Buffer.from(
          'v10{"schemaVersion":1,"targets":[],"profiles":[],"credentials":[],"remoteDpopTokens":[]}',
        ).toString("base64")}"}\n`;
        onEncrypt = Effect.suspend(() => {
          onEncrypt = Effect.void;
          return write(readable);
        });
        assert.equal(yield* store.startNew, "ready");
        assert.equal((yield* files).find(([name]) => name === FILE)![1], readable);
      }),
    );
  });

  const READABLE_FILE = `{"version":1,"encryptedCatalog":"${Buffer.from(
    'v10{"schemaVersion":1,"targets":[],"profiles":[],"credentials":[],"remoteDpopTokens":[]}',
  ).toString("base64")}"}\n`;

  it.effect("compares the file after the temporary one is written", () => {
    const keychain = makeKeychain();
    keychain.answer(true);
    let onTemporary: Effect.Effect<void> = Effect.void;
    return withStoredCatalog(
      keychain.calls,
      "damaged",
      ({ store, files, write }) =>
        Effect.gen(function* () {
          onTemporary = Effect.suspend(() => {
            onTemporary = Effect.void;
            return write(READABLE_FILE);
          });
          assert.equal(yield* store.startNew, "ready");
          assert.equal((yield* files).find(([name]) => name === FILE)![1], READABLE_FILE);
        }),
      (fileSystem) => ({
        ...fileSystem,
        writeFileString: (path, text, options) =>
          fileSystem
            .writeFileString(path, text, options)
            .pipe(
              Effect.tap(() =>
                path.includes(`${FILE}.`) &&
                path.endsWith(".tmp") &&
                !path.includes("undecryptable")
                  ? onTemporary
                  : Effect.void,
              ),
            ),
      }),
    );
  });

  it.effect("keeps a copy of each file, also when only the text around the list differs", () => {
    const keychain = makeKeychain();
    keychain.answer(true);
    return withStoredCatalog(keychain.calls, "v10stored", ({ store, files, write }) =>
      Effect.gen(function* () {
        const texts = [1, 2].map(
          (version) => `{"version":${version},"encryptedCatalog":"djEwYQ=="}`,
        );
        for (const text of texts) {
          yield* write(text);
          assert.equal(yield* store.startNew, "ready");
        }
        const copies = (yield* files).filter(([name]) => name !== FILE).map(([, text]) => text);
        for (const text of texts) assert.include(copies, text);
      }),
    );
  });

  it.effect.each([
    ["cannot be read right before the replacement", 1],
    ["changes again and again", 3],
  ] as const)("ends when the file %s", ([, attempts]) => {
    const keychain = makeKeychain();
    keychain.answer(true);
    let round = 0;
    let isBroken = false;
    return withStoredCatalog(
      keychain.calls,
      "damaged",
      ({ store, files }) =>
        Effect.gen(function* () {
          const isUnreadable = attempts === 1;
          isBroken = isUnreadable;
          assert.equal(yield* store.startNew, "failed");
          assert.equal(round, attempts);
          const file = (yield* files).find(([name]) => name === FILE)![1];
          assert.notInclude(file, "schemaVersion");
        }),
      (fileSystem) => ({
        ...fileSystem,
        writeFileString: (path, text, options) =>
          Effect.gen(function* () {
            yield* fileSystem.writeFileString(path, text, options);
            if (!path.endsWith(".tmp") || path.includes("undecryptable")) return;
            round += 1;
            if (round >= 20) return yield* Effect.interrupt;
            const file = path.slice(0, path.indexOf(FILE) + FILE.length);
            if (!isBroken) return yield* fileSystem.writeFileString(file, `{damaged ${round}`);
          }),
        readFileString: (path, encoding) =>
          Effect.suspend(() =>
            isBroken && round > 0 && path.endsWith(FILE)
              ? fileSystem.readFileString(path.slice(0, -FILE.length), encoding)
              : fileSystem.readFileString(path, encoding),
          ),
      }),
    );
  });

  it.effect("does not hold the saves back while the person answers the keychain", () => {
    const keychain = makeKeychain();
    let encrypts = 0;
    const calls = {
      ...keychain.calls,
      isEncryptionAvailable: Effect.suspend(() =>
        (encrypts += 1) === 1 ? keychain.calls.isEncryptionAvailable : Effect.succeed(true),
      ),
      encryptString: (value: string) => Effect.succeed(Buffer.from(`v10${value}`)),
    };
    return withStoredCatalog(calls, "damaged", ({ store, write, files }) =>
      Effect.gen(function* () {
        yield* write("{damaged");
        const recovery = yield* Effect.forkChild(store.startNew, { startImmediately: true });
        yield* keychain.asked;
        assert.isTrue(yield* store.set("saved"));
        keychain.answer(true);
        yield* Fiber.join(recovery);
        assert.isNotEmpty(yield* files);
      }),
    );
  });

  it.effect("lets an ordinary save wait for the recovery", () => {
    const keychain = makeKeychain();
    keychain.answer(true);
    return withStoredCatalog(keychain.calls, "damaged", ({ store }) =>
      Effect.gen(function* () {
        const saved =
          '{"schemaVersion":1,"targets":[],"profiles":[],"credentials":[],"remoteDpopTokens":[],"disabledEnvironmentIds":["saved"]}';
        const [result, isStored] = yield* Effect.all([store.startNew, store.set(saved)], {
          concurrency: "unbounded",
        });
        assert.deepEqual([result, isStored], ["ready", true]);
        assert.deepEqual(yield* store.get, Option.some(saved));
      }),
    );
  });

  it.effect("keeps a copy of each unreadable file, also at the same time of day", () => {
    const keychain = makeKeychain();
    keychain.answer(true);
    return withStoredCatalog(keychain.calls, "v10stored", ({ store, files, write }) =>
      Effect.gen(function* () {
        for (const text of ["{first", "{second", "{second"]) {
          yield* write(text);
          assert.equal(yield* store.startNew, "ready");
        }
        const copies = (yield* files).filter(([name]) => name !== FILE).map(([, text]) => text);
        assert.deepEqual(copies.toSorted(), ["{first", "{second"]);
      }),
    );
  });

  /** An older save waits for the keychain, and a newer one passes it. */
  const overtake = (isNewerRefused: boolean) => {
    const keychain = makeKeychain();
    const list = (...machines: string[]) =>
      `{"schemaVersion":1,"targets":[],"profiles":[],"credentials":[],"remoteDpopTokens":[],"disabledEnvironmentIds":${JSON.stringify(machines)}}`;
    let questions = 0;
    const calls = {
      ...keychain.calls,
      isEncryptionAvailable: Effect.suspend(() =>
        (questions += 1) === 1 ? keychain.calls.isEncryptionAvailable : Effect.succeed(true),
      ),
      encryptString: (value: string) =>
        isNewerRefused && value === list("a", "b")
          ? Effect.fail(
              new ElectronSafeStorage.ElectronSafeStorageEncryptError({ cause: "refused" }),
            )
          : Effect.succeed(Buffer.from(`v10${value}`)),
      decryptString: (value: Uint8Array) =>
        Effect.succeed(Buffer.from(value).toString().slice("v10".length)),
    };
    return withStoredCatalog(calls, `v10${list()}`, ({ store }) =>
      Effect.gen(function* () {
        const older = yield* Effect.forkChild(store.set(list("a")), { startImmediately: true });
        yield* keychain.asked;
        const newer = yield* Effect.exit(store.set(list("a", "b")));
        assert.equal(Exit.isSuccess(newer), !isNewerRefused);
        keychain.answer(true);
        assert.isTrue(yield* Fiber.join(older));
        const expected = isNewerRefused ? list("a") : list("a", "b");
        assert.deepEqual(yield* store.get, Option.some(expected));
        // The request headers of the app come from this list too.
        assert.equal(yield* store.newestSaved(list("a")), expected);
      }),
    );
  };

  it.effect("an older save does not replace a newer one that passed it", () => overtake(false));
  it.effect("an older save is written when the newer one failed", () => overtake(true));

  it.effect("a save from before the recovery does not bring its machines back", () => {
    const keychain = makeKeychain();
    const add = '{"schemaVersion":1,"disabledEnvironmentIds":["old"]}';
    let questions = 0;
    const calls = {
      ...keychain.calls,
      isEncryptionAvailable: Effect.suspend(() =>
        (questions += 1) === 1 ? keychain.calls.isEncryptionAvailable : Effect.succeed(true),
      ),
      encryptString: (value: string) =>
        value === "newer"
          ? Effect.fail(
              new ElectronSafeStorage.ElectronSafeStorageEncryptError({ cause: "refused" }),
            )
          : Effect.succeed(Buffer.from(`v10${value}`)),
      decryptString: (value: Uint8Array) =>
        Effect.succeed(Buffer.from(value).toString().slice("v10".length)),
    };
    return withStoredCatalog(calls, "damaged", ({ store }) =>
      Effect.gen(function* () {
        const older = yield* Effect.forkChild(store.set(add), { startImmediately: true });
        yield* keychain.asked;
        assert.equal(yield* store.startNew, "ready");
        const empty = Option.getOrThrow(yield* store.get);
        assert.isTrue(Exit.isFailure(yield* Effect.exit(store.set("newer"))));
        keychain.answer(true);
        yield* Fiber.join(older);
        assert.deepEqual(yield* store.get, Option.some(empty));
        assert.equal(yield* store.newestSaved(add), empty);
      }),
    );
  });

  it.effect("ends the process at exit only while the keychain waits", () =>
    Effect.gen(function* () {
      const keychain = makeKeychain();
      const waiting = yield* Effect.forkChild(keychain.calls.isEncryptionAvailable, {
        startImmediately: true,
      });
      keychain.exit();
      assert.equal(keychain.kills(), 1);

      keychain.answer(true);
      assert.isTrue(yield* Fiber.join(waiting));
      keychain.exit();
      assert.equal(keychain.kills(), 1);
    }),
  );
});

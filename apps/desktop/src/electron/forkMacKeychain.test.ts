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

const layerStore = (baseDir: string, calls: ReturnType<typeof ForkMacKeychain.makeCalls>) => {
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
  );
  return DesktopConnectionCatalogStore.layer.pipe(
    Layer.provideMerge(DesktopSavedEnvironments.layer.pipe(Layer.provideMerge(layerDependencies))),
    Layer.provideMerge(layerDependencies),
  );
};

/** Runs against a store that already holds `stored`, as an earlier version left it. */
const withStoredCatalog = <A, E>(
  calls: ReturnType<typeof ForkMacKeychain.makeCalls>,
  encrypted: string,
  use: (context: {
    readonly store: DesktopConnectionCatalogStore.DesktopConnectionCatalogStore["Service"];
    readonly files: Effect.Effect<ReadonlyArray<readonly [string, string]>>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-mac-keychain-test-" });
    return yield* Effect.gen(function* () {
      const environment = yield* DesktopEnvironment.DesktopEnvironment;
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
      yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
      const encryptedCatalog = Buffer.from(encrypted).toString("base64");
      yield* fileSystem.writeFileString(
        environment.path.join(environment.stateDir, "connection-catalog.json"),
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
      return yield* use({ store, files });
    }).pipe(Effect.provide(layerStore(baseDir, calls)));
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
    "says that it cannot read a damaged list, and copies it before a new one replaces it",
    () => {
      const keychain = makeKeychain();
      keychain.answer(true);
      return withStoredCatalog(keychain.calls, "damaged", ({ store, files }) =>
        Effect.gen(function* () {
          const stored = (yield* files)[0]![1];
          const refused = yield* Effect.flip(store.get);
          // The window must not take it for a refused keychain (forkSavedConnections.ts).
          assert.notInclude(refused.message, "check-encryption-availability");
          assert.equal((yield* files)[0]![1], stored);
          assert.isTrue(yield* store.set("{}"));
          const backup = (yield* files).find(([name]) => name.endsWith(".undecryptable"));
          assert.equal(backup?.[1], stored);
          assert.deepEqual(yield* store.get, Option.some("{}"));
        }),
      );
    },
  );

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

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { UP_NEXT_MARKS_MAX, type UpNextMark } from "@t3tools/contracts/forkUpNext";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import { endPlaceOfParkedThread, placeInUpNext } from "./upNextMarks.ts";

const mark = (placedAt: number): UpNextMark => ({ place: "bottom", placedAt, event: "ended:1" });

// `opened` was opened at 50, `gone` is deleted, and every other thread was never opened.
const layerThreads = Layer.succeed(ProjectionStoreV2, {
  getShellSnapshot: ({ threadIds = [] } = {}) =>
    Effect.succeed({
      threads: threadIds
        .filter((id) => id !== "gone")
        .map((id) => ({ id, opens: { openedAt: id === "opened" ? 50 : 0, score: 1, picks: [] } })),
    } as never),
} as Partial<ProjectionStoreV2["Service"]> as ProjectionStoreV2["Service"]);

const layer = ServerSettings.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-up-next-test-" })),
  ),
  Layer.provideMerge(layerThreads),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("placeInUpNext", (it) => {
  it.effect("makes room from used-up marks only, and refuses instead of dropping a live one", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const live = Array.from({ length: UP_NEXT_MARKS_MAX - 2 }, (_, n) => [`t${n}`, mark(10)]);
      yield* settings.updateWith((stored) =>
        Effect.succeed({
          ...stored,
          upNextMarks: Object.fromEntries([...live, ["opened", mark(10)], ["gone", mark(10)]]),
        }),
      );
      const place = (id: string) =>
        placeInUpNext({ threadId: ThreadId.make(id), place: "bottom", event: "ended:2" });
      yield* place("a");
      yield* place("b");
      const { upNextMarks } = yield* settings.getSettings;
      assert.strictEqual(Object.keys(upNextMarks).length, UP_NEXT_MARKS_MAX);
      assert.notProperty(upNextMarks, "opened");
      assert.notProperty(upNextMarks, "gone");
      assert.strictEqual((yield* Effect.flip(place("c"))).reason, "full");
      assert.deepEqual((yield* settings.getSettings).upNextMarks, upNextMarks);
      // A thread that is in the list already moves without new room.
      yield* place("a");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("ends the place of a thread that is snoozed, and keeps one that is newer", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* settings.updateWith((stored) =>
        Effect.succeed({ ...stored, upNextMarks: { a: mark(10), b: mark(30) } }),
      );
      for (const id of ["a", "b"]) {
        yield* endPlaceOfParkedThread({
          type: "thread.snoozed",
          threadId: ThreadId.make(id),
          occurredAt: DateTime.makeUnsafe(20),
        });
      }
      assert.deepEqual((yield* settings.getSettings).upNextMarks, { b: mark(30) });
    }).pipe(Effect.provide(layer)),
  );
});

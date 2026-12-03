import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as KitshnAttestFiles from "./KitshnAttestFiles.ts";
import type * as KitshnConnection from "./KitshnConnection.ts";
import { layerKitshnConnection } from "./KitshnConnection.testkit.ts";

/** A daemon that signs `token-<n>` for the n-th `attest`, and records each request. */
const harness = () => {
  const attests: Array<KitshnConnection.Request> = [];
  const connection = layerKitshnConnection((input) => {
    if (input.type !== "attest") return Effect.die(`no answer for ${input.type}`);
    attests.push(input);
    return Effect.succeed({ token: `token-${attests.length}`, exp: 0, externalId: "x" });
  });
  const layer = KitshnAttestFiles.layer.pipe(
    Layer.provide(connection),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "kitshn-attest-" })),
    Layer.provideMerge(NodeServices.layer),
  );
  return { attests, layer };
};

const session = { threadId: "thread-1", providerSessionId: "session-1" };

describe("KitshnAttestFiles", () => {
  it.effect("writes an owner-only file of the agent's token, renews it, and removes it", () => {
    const { attests, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      const file = yield* files.issue(session);
      if (file === undefined) return expect.unreachable("no file");
      expect(yield* fs.readFileString(file)).toBe("token-1");
      expect((yield* fs.stat(file)).mode & 0o777).toBe(0o600);
      expect(attests[0]).toMatchObject({
        type: "attest",
        subject: "thread-thread-1",
        group: "agents",
      });

      yield* TestClock.adjust("30 minutes");
      // The renewal that the clock woke takes the file lock first; `forget` waits for it.
      yield* Effect.yieldNow;
      yield* files.forget(() => false);
      expect(yield* fs.readFileString(file)).toBe("token-2");

      yield* files.forget((entry) => entry.threadId === "thread-1");
      expect(yield* fs.exists(file)).toBe(false);
      yield* TestClock.adjust("30 minutes");
      expect(attests).toHaveLength(2);
    }).pipe(Effect.provide(layer));
  });
});

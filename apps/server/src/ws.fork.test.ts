import type { ServerConfig, ServerConfigStreamEvent } from "@t3tools/contracts/server";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type * as ForkWs from "./fork/forkWs.ts";
import { withLateConfigDiscovery } from "./ws.ts";

const config = (label: string) =>
  ({
    availableEditors: [],
    settings: {},
    environment: { label },
  }) as unknown as ServerConfig;

it.effect("a late remote target snapshot keeps a newer environment label", () =>
  Effect.gen(function* () {
    const labelSent = yield* Deferred.make<void>();
    const targets = [{ kind: "mdns" as const, host: "test.local" }];
    const labelUpdate: ForkWs.EnvironmentLabelEvent = {
      type: "forkEnvironmentLabel",
      label: "renamed",
      labelFromKitshn: true,
    };
    const events = yield* withLateConfigDiscovery(
      config("initial"),
      Stream.make(labelUpdate),
      {
        resolveAvailableEditors: () => Effect.succeed([]),
        resolveFileManagerRevealKind: () => Effect.succeed("finder"),
      },
      { resolveTargets: () => Deferred.await(labelSent).pipe(Effect.as(targets)) },
      { resolve: () => Effect.succeed([]) },
      Effect.succeed("renamed"),
      Effect.succeedNone,
      Stream.empty,
    ).pipe(
      Stream.tap((event) =>
        event.type === "snapshot" ? Deferred.succeed(labelSent, undefined) : Effect.void,
      ),
      Stream.runCollect,
    );

    const last = Array.from(events).at(-1);
    assert.equal(last?.type, "snapshot");
    if (last?.type === "snapshot") {
      assert.deepEqual(last.config.remoteOpenTargets, targets);
      assert.equal(last.config.environment.label, "renamed");
    }
  }),
);

it.effect("a label update keeps the newer settings that arrived before it", () =>
  Effect.gen(function* () {
    const blockAll: ServerConfigStreamEvent = {
      version: 1,
      type: "settingsUpdated",
      payload: { settings: { backgroundNetworkOverrides: {} } as ServerConfig["settings"] },
    };
    const labelUpdate: ForkWs.EnvironmentLabelEvent = {
      type: "forkEnvironmentLabel",
      label: "initial",
      labelFromKitshn: true,
    };
    const events = yield* withLateConfigDiscovery(
      config("initial"),
      Stream.make(blockAll, labelUpdate),
      {
        resolveAvailableEditors: () => Effect.succeed([]),
        resolveFileManagerRevealKind: () => Effect.succeed("finder"),
      },
      { resolveTargets: () => Effect.succeed([]) },
      { resolve: () => Effect.succeed([]) },
      Effect.succeed("initial"),
      Effect.succeedNone,
      Stream.empty,
    ).pipe(Stream.runCollect);

    const last = Array.from(events).findLast((event) => event.type === "snapshot");
    assert.equal(last?.type, "snapshot");
    if (last?.type === "snapshot") {
      assert.deepEqual(last.config.settings.backgroundNetworkOverrides, {});
      assert.isTrue(last.config.environment.labelFromKitshn);
    }
  }),
);

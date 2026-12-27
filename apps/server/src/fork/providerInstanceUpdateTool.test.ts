import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Environment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";
import {
  ProviderInstanceUpdateToolkit,
  providerInstanceUpdateHandlers,
} from "./providerInstanceUpdateTool.ts";

const environmentId = EnvironmentId.make("environment:icons");
const threadId = ThreadId.make("thread:icons");
const claudeWork = ProviderInstanceId.make("claudeWork");
const codex = ProviderInstanceId.make("codex");
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>';

const layerSettings = Settings.layerTest({
  providerInstances: {
    [claudeWork]: { driver: ProviderDriverKind.make("claudeAgent"), displayName: "Work" },
  },
});

const layerWith = (settings: typeof layerSettings) =>
  McpToolAccess.HandlersLayer.layer(providerInstanceUpdateHandlers).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ThreadCommandExecutor.layer,
        NodeServices.layer,
        settings,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId,
          requestNamespace: "provider:icons",
          thread: { threadId, providerSessionId: "provider:icons", providerInstanceId: codex },
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
        }),
        Layer.mock(Environment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId,
            label: "Test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([
            { instanceId: codex, driver: ProviderDriverKind.make("codex") } as ServerProvider,
          ]),
        }),
      ),
    ),
  );

it.effect("updates name, color and icon, keeps omitted fields, and null clears a field", () =>
  Effect.gen(function* () {
    const toolkit = yield* ProviderInstanceUpdateToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const call = (params: object) =>
      toolkit.handle("t3_provider_instance_update", { environmentId, ...params } as never).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((result) => result.at(-1)?.result),
      );
    const icons = Effect.map(settings.getSettings, (current) => current.providerInstances);

    expect(yield* call({ instanceId: claudeWork, svg })).toEqual({
      instanceId: claudeWork,
      displayName: "Work",
      accentColor: null,
      icon: "image",
    });
    expect((yield* icons)[claudeWork]).toEqual({
      driver: "claudeAgent",
      displayName: "Work",
      customIcon: {
        kind: "image",
        mimeType: "image/svg+xml",
        data: Buffer.from(svg).toString("base64"),
      },
    });

    // A built-in instance with no settings entry takes its driver from the registry.
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFile(`${directory}/codex.png`, new Uint8Array([1, 2, 3]));
    yield* call({ instanceId: codex, imageFile: `${directory}/codex.png` });
    expect((yield* icons)[codex]).toEqual({
      driver: "codex",
      customIcon: { kind: "image", mimeType: "image/png", data: "AQID" },
    });

    // The icon is omitted here, so it stays.
    yield* call({ instanceId: claudeWork, displayName: " Personal ", accentColor: "#12ab34" });
    expect((yield* icons)[claudeWork]).toMatchObject({
      displayName: "Personal",
      accentColor: "#12ab34",
      customIcon: { kind: "image" },
    });

    yield* call({ instanceId: claudeWork, icon: null, accentColor: null });
    expect((yield* icons)[claudeWork]).toEqual({ driver: "claudeAgent", displayName: "Personal" });

    for (const invalid of [
      { instanceId: claudeWork, svg: `<svg>${"x".repeat(17_000)}</svg>` },
      { instanceId: claudeWork, svg, icon: null },
      { instanceId: claudeWork, imageFile: `${directory}/codex.gif` },
      { instanceId: ProviderInstanceId.make("missing"), svg },
    ])
      expect(yield* call(invalid)).toMatchObject({ code: "invalid_request" });
    // The settings UI renders only #rrggbb, so the input schema refuses other colors.
    const badColor = yield* Effect.exit(call({ instanceId: claudeWork, accentColor: "red" }));
    expect(String(badColor)).toContain("ToolParameterValidationError");
  }).pipe(Effect.scoped, Effect.provide(layerWith(layerSettings))),
);

it.effect("does not bring back an instance that is removed during the call", () =>
  Effect.gen(function* () {
    const toolkit = yield* ProviderInstanceUpdateToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const result = yield* toolkit
      .handle("t3_provider_instance_update", {
        environmentId,
        instanceId: claudeWork,
        displayName: "Late",
      } as never)
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.result).toMatchObject({ code: "invalid_request" });
    const { providerInstances } = yield* settings.getSettings;
    expect(Object.keys(providerInstances)).toEqual([]);
  }).pipe(
    Effect.provide(
      layerWith(
        Layer.effect(
          Settings.ServerSettingsService,
          Effect.map(Settings.ServerSettingsService, (stored) => {
            const removed = Effect.orDie(
              stored.updateProviderInstance({ operation: "remove", instanceId: claudeWork }),
            );
            return {
              ...stored,
              // The removal lands after what the call read, and before what it writes.
              updateProviderInstance: (
                ...change: Parameters<typeof stored.updateProviderInstance>
              ) => Effect.andThen(removed, stored.updateProviderInstance(...change)),
              updateWith: (update: Parameters<typeof stored.updateWith>[0]) =>
                Effect.andThen(removed, stored.updateWith(update)),
            };
          }),
        ).pipe(Layer.provide(layerSettings)),
      ),
    ),
  ),
);

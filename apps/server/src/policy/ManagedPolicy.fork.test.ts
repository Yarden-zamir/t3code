import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { DEFAULT_SERVER_SETTINGS, resolveIdleCompaction } from "@t3tools/contracts/settings";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ManagedPolicy from "./ManagedPolicy.ts";

it.layer(NodeServices.layer)("ManagedPolicy.load", (it) => {
  it.effect("a whole-instance lock also replaces the project's idle compaction choice", () =>
    Effect.gen(function* () {
      const claude = ProviderInstanceId.make("claudeAgent");
      const project = ProjectId.make("project-a");
      const policy = yield* ManagedPolicy.fromDocument("/test/policy.json", {
        schemaVersion: 1,
        organization: "Example Corp",
        settings: {
          "providerInstances.claudeAgent": {
            value: { driver: "claudeAgent", config: { idleCompaction: "off" } },
            locked: true,
          },
        },
      });
      const locked = policy.settings.applyLocks({
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: {
          [project]: { providerInstances: { [claude]: { idleCompaction: "beforeCacheExpires" } } },
        },
      });
      assert.equal(resolveIdleCompaction(locked, project, claude), "off");
    }),
  );
});

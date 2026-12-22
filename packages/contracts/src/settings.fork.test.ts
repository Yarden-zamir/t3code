import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { ProjectId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { resolveIdleCompactionWithSource, ServerSettings } from "./settings.ts";

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);

describe("resolveIdleCompaction", () => {
  it("resolves the project override first, then the instance, then the global mode", () => {
    const project = ProjectId.make("project-a");
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
      projectSettingsOverrides: {
        [project]: {
          providerInstances: {
            claude_work: { idleCompaction: "beforeCacheExpires" },
            // An override without a mode inherits.
            claude_personal: { enabled: true },
          },
        },
      },
    });
    const resolve = (projectId: ProjectId | null, instanceId: string) =>
      resolveIdleCompactionWithSource(settings, projectId, ProviderInstanceId.make(instanceId));
    expect(resolve(project, "claude_work")).toEqual({
      mode: "beforeCacheExpires",
      source: "project",
    });
    expect(resolve(null, "claude_work")).toEqual({ mode: "onReturn", source: "provider" });
    expect(resolve(ProjectId.make("project-b"), "claude_work")).toEqual({
      mode: "onReturn",
      source: "provider",
    });
    expect(resolve(project, "claude_personal")).toEqual({ mode: "off", source: "environment" });
    expect(resolve(project, "claudeAgent")).toEqual({ mode: "off", source: "environment" });
  });
});

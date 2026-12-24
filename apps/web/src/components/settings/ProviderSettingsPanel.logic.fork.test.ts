import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { buildProviderInstanceFieldOverridePatch } from "./ProviderSettingsPanel.logic";

describe("buildProviderInstanceFieldOverridePatch", () => {
  const projectId = ProjectId.make("project-a");
  const instanceId = ProviderInstanceId.make("codex_work");

  it("clears one field of an instance override and keeps its other fields", () => {
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [projectId]: {
          providerInstances: { [instanceId]: { enabled: true, idleCompaction: "off" } },
        },
      },
    };

    expect(
      buildProviderInstanceFieldOverridePatch(
        settings,
        [projectId],
        instanceId,
        "idleCompaction",
        undefined,
      ),
    ).toEqual({ [projectId]: { providerInstances: { [instanceId]: { enabled: true } } } });
  });
});

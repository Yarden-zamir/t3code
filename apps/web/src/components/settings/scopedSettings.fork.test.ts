import { DEFAULT_SERVER_SETTINGS, EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { applyPendingScopedWrites, planScopedSettingsPatch } from "./scopedSettings";
import { resolveSettingsScope } from "./settingsScope";

const environment = (id: string) => ({
  environmentId: EnvironmentId.make(id),
  label: id,
  connection: { phase: "connected" as const },
  serverConfig: { settings: DEFAULT_SERVER_SETTINGS },
});

describe("setBackgroundNetworkKind", () => {
  it("goes to the server, and pending switches show over settings that have not come back", () => {
    const server = environment("Server");
    const all = resolveSettingsScope({}, [], [server]);
    const telemetryOn = {
      setBackgroundNetworkKind: { contact: "telemetry", blocked: false },
    } as const;
    const plan = planScopedSettingsPatch(all, [server], telemetryOn);
    expect(plan.serverWrites.map((write) => write.patch)).toEqual([telemetryOn]);

    const pending = (
      [
        telemetryOn,
        { setBackgroundNetworkKind: { contact: "telemetry", blocked: true } },
        { setBackgroundNetworkKind: { contact: "kitshn", blocked: true } },
      ] as const
    ).map((patch) => ({ save: {}, environmentId: server.environmentId, patch }));
    const [shown] = applyPendingScopedWrites([server], pending);
    expect(shown?.serverConfig.settings.backgroundNetworkOverrides).toEqual({
      appUpdates: "allow",
      providerUpdates: "allow",
    });
  });
});

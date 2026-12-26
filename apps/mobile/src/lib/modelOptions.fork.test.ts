import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { ServerConfig } from "@t3tools/contracts/server";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import { resolveDefaultableModelSelection, resolveSelectableModelSelection } from "./modelOptions";

it("keeps a chosen account of a group that signs out, and drops it as a default", () => {
  const selection = { instanceId: ProviderInstanceId.make("second"), model: "opus" };
  const config = (instanceIds: ReadonlyArray<string>) =>
    ({
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: { second: { driver: "claudeAgent" } },
        instanceRollover: { enabled: false, groups: [{ id: "g", name: "Claude", instanceIds }] },
      },
      providers: [
        {
          instanceId: "second",
          driver: "claudeAgent",
          enabled: true,
          installed: true,
          auth: { status: "unauthenticated" },
          models: [{ slug: "opus", name: "Opus", isCustom: false, capabilities: null }],
        },
      ],
    }) as unknown as ServerConfig;
  const grouped = config(["claudeAgent", "second"]);
  expect(resolveSelectableModelSelection(grouped, selection, null)).toEqual(selection);
  expect(resolveDefaultableModelSelection(grouped, selection, null)).toBeNull();
  expect(resolveSelectableModelSelection(config([]), selection, null)).toBeNull();
});

import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { firstModel } from "./forkFirstModel.ts";

const id = (value: string) => ProviderInstanceId.make(value);
const config = (instanceIds: ReadonlyArray<ProviderInstanceId>) =>
  ({
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      instanceRollover: {
        enabled: false,
        groups: [{ id: InstanceRolloverGroupId.make("g"), name: "Claude", instanceIds }],
      },
      providerInstances: Object.fromEntries(
        ["a", "b"].map((name) => [id(name), { driver: ProviderDriverKind.make("claudeAgent") }]),
      ),
    },
  }) as unknown as ServerConfig;
const on = (name: string) => () => ({ instanceId: id(name), model: "opus" });

it("sends the account that a new chat showed first, and only in a group", () => {
  const grouped = config([id("a"), id("b")]);
  expect(firstModel("chat", grouped, null, on("a"))?.instanceId).toBe("a");
  // The send asks again, after the first account signed out.
  expect(firstModel("chat", grouped, null, on("b"))?.instanceId).toBe("a");
  expect(firstModel("next chat", grouped, null, on("b"))?.instanceId).toBe("b");
  expect(firstModel("other", config([]), null, on("a"))?.instanceId).toBe("a");
  expect(firstModel("other", config([]), null, on("b"))?.instanceId).toBe("b");
});

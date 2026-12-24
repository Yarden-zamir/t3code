import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { ServerConfig } from "@t3tools/contracts/server";

import { backgroundNetworkControlSettings } from "./backgroundNetwork.ts";

const config = (backgroundNetworkControl: boolean | undefined) =>
  ({
    environment: {
      capabilities: backgroundNetworkControl === undefined ? {} : { backgroundNetworkControl },
    },
    // Decoding fills in the fork defaults, also for an upstream server that never sent them.
    settings: DEFAULT_SERVER_SETTINGS,
  }) as unknown as ServerConfig;

describe("backgroundNetworkControlSettings", () => {
  it("offers the switches only for a server that follows the setting", () => {
    expect(backgroundNetworkControlSettings(config(true))).toBe(DEFAULT_SERVER_SETTINGS);
    expect(backgroundNetworkControlSettings(config(undefined))).toBeNull();
    expect(backgroundNetworkControlSettings(null)).toBeNull();
  });
});

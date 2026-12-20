import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, type ServerConfig } from "@t3tools/contracts";

import {
  backgroundNetworkControlSettings,
  pendingBackgroundNetworkOverrides,
} from "./backgroundNetwork.ts";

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

describe("pendingBackgroundNetworkOverrides", () => {
  it("builds on the written record until the server's settings show it", () => {
    const saved = { appUpdates: "allow", kitshn: "allow" } as const;
    const written = { appUpdates: "allow" } as const;
    // A second switch before the settings arrive keeps the first change.
    expect(pendingBackgroundNetworkOverrides(saved, written)).toBe(written);
    const caughtUp = { appUpdates: "allow" } as const;
    expect(pendingBackgroundNetworkOverrides(caughtUp, written)).toBe(caughtUp);
    expect(pendingBackgroundNetworkOverrides(saved, null)).toBe(saved);
  });
});

import { MACHINE_LEVEL_SCOPES } from "@t3tools/contracts/machineMap";
import { describe, expect, it } from "@effect/vitest";

import { appLevel, appLevelScopes, peerOriginsOf, sessionAllowed } from "./kitshnGrantRules.ts";

describe("appLevel", () => {
  it("reads the app level, and none for a level name that T3 does not know", () => {
    expect(appLevel({ app: "standard" })).toBe("standard");
    expect(appLevel({})).toBeNull();
    expect(appLevel({ app: "send" })).toBeNull();
  });
});

describe("sessionAllowed", () => {
  it("allows a session within the app level and refuses one above it", () => {
    const standard = { app: "standard" };
    expect(sessionAllowed({ scopes: appLevelScopes("read") }, standard)).toBe(true);
    expect(sessionAllowed({ scopes: appLevelScopes("standard") }, standard)).toBe(true);
    expect(sessionAllowed({ scopes: MACHINE_LEVEL_SCOPES.admin }, standard)).toBe(false);
    expect(sessionAllowed({ scopes: [] }, {})).toBe(false);
  });
});

describe("peerOriginsOf", () => {
  it("makes an origin only from the bare host of a T3 card", () => {
    expect(
      peerOriginsOf([
        { address: "b.example.com", capabilities: ["actions", "external:t3"] },
        { address: "c.example.com/path", capabilities: ["external:t3"] },
        { address: "site.example.com", capabilities: ["workload"] },
        { address: "d.example.com" },
      ]),
    ).toEqual(["https://b.example.com"]);
  });
});

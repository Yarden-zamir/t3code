import { describe, expect, it } from "@effect/vitest";

import { effectiveSettings, sharedPartAfterShare } from "./KitshnSettingsSync.ts";

describe("effectiveSettings", () => {
  it("applies the machine part over the shared part, and reads a broken part as empty", () => {
    expect(
      effectiveSettings({
        sharedSettings: { server: { a: 1, b: 1 }, client: { c: 1 } },
        settings: { server: { b: 2 }, client: {} },
      }),
    ).toEqual({ server: { a: 1, b: 2 }, client: { c: 1 } });
    expect(effectiveSettings({ sharedSettings: "broken", settings: null })).toEqual({
      server: {},
      client: {},
    });
  });
});

describe("sharedPartAfterShare", () => {
  it("shares the saved values of the named keys, and never a machine-local setting", () => {
    expect(
      sharedPartAfterShare(
        { server: { kept: 1 }, client: {} },
        { theme: "dark", providerInstances: { secret: true } },
        {
          server: ["theme", "providerInstances", "notSaved"],
          client: { font: "mono", browserProfiles: [] },
        },
      ),
    ).toEqual({ server: { kept: 1, theme: "dark" }, client: { font: "mono" } });
  });
});

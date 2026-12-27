import { isMachineLocalSetting } from "@t3tools/contracts/machineMap";
import { describe, expect, it } from "@effect/vitest";

import { settingChangeProblem } from "./kitshnSettingRules.ts";

describe("settingChangeProblem", () => {
  it("lets an agent set the pinned skills, and refuses a value that is no list of names", () => {
    const change = { scope: "server" as const, key: "pinnedSkills" };
    expect(settingChangeProblem({ ...change, value: ["demo", "tools:review"] }, {})).toBeNull();
    expect(settingChangeProblem({ ...change, value: "demo" }, {})).toBe(
      "pinnedSkills does not take this value.",
    );
  });

  it("keeps the per-kind background network command out of kitshn, like the settings it changes", () => {
    const change = {
      scope: "server" as const,
      key: "setBackgroundNetworkKind",
      value: { contact: "telemetry", blocked: false },
    };
    expect(settingChangeProblem(change, {})).toBe(
      "setBackgroundNetworkKind belongs to one machine and is not set through kitshn.",
    );
    // Incoming sync skips the same keys, so a shared copy cannot apply again after an opt-out.
    expect(isMachineLocalSetting("server", "setBackgroundNetworkKind")).toBe(true);
    expect(isMachineLocalSetting("server", "backgroundNetworkOverrides")).toBe(true);
  });
});

import { isMachineLocalSetting } from "@t3tools/contracts/machineMap";
import { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";

import { settingChangeProblem } from "./kitshnSettingRules.ts";

describe("settingChangeProblem", () => {
  it("takes the icons of the provider kinds for all machines only, and refuses a broken one", () => {
    const change = { scope: "server" as const, key: "providerTypeIcons" };
    const value = { "acpRegistry:github-copilot-cli": { kind: "emoji", emoji: "🧪" } };
    expect(settingChangeProblem({ ...change, value }, {})).toBeNull();
    expect(settingChangeProblem({ ...change, value: { codex: { kind: "emoji" } } }, {})).toBe(
      "providerTypeIcons does not take this value.",
    );
    expect(settingChangeProblem({ ...change, value }, {}, true)).toContain("t3.set_shared_setting");
    // A value that is there all the same can go.
    expect(settingChangeProblem(change, { providerTypeIcons: value }, true)).toBeNull();
  });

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

  it("takes real settings and refuses every command of the settings patch", () => {
    const commands = Object.keys(ServerSettingsPatch.fields).filter(
      (key) => !Object.hasOwn(ServerSettings.fields, key),
    );
    expect(commands).toContain("setMcpServerEager");
    for (const key of commands) {
      expect(settingChangeProblem({ scope: "server", key, value: {} }, {})).toMatch(
        /is not a server setting|belongs to one machine/,
      );
    }
    const value = [{ key: "mod+j", command: "terminal.toggle" }];
    expect(settingChangeProblem({ scope: "server", key: "keybindings", value }, {})).toBeNull();
    expect(
      settingChangeProblem({ scope: "server", key: "defaultTheme", value: "" }, {}),
    ).toBeNull();
  });
});

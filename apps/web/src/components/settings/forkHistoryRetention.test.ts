import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  hasToolOutputRetentionEnvironment,
  hasToolOutputRetentionRules,
  supportsToolOutputRetention,
} from "./forkHistoryRetention";
import { FORK_SETTINGS_RESTORE_PATCH } from "./forkSettingsRestore";

const environment = (toolOutputRetention: boolean | undefined, truncate: number | null) => ({
  serverConfig: {
    environment: {
      capabilities: toolOutputRetention === undefined ? {} : { toolOutputRetention },
    },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      toolOutputTruncateAfterDays: truncate,
      toolOutputClearAfterDays: null,
    },
  },
});

describe("fork history retention", () => {
  it("hides the tool output rows unless every selected server supports them", () => {
    expect(supportsToolOutputRetention([environment(true, 14)])).toBe(true);
    // An upstream server omits the capability and would ignore the ages.
    expect(supportsToolOutputRetention([environment(true, 14), environment(undefined, 14)])).toBe(
      false,
    );
    expect(supportsToolOutputRetention([{ serverConfig: null }])).toBe(false);
    expect(supportsToolOutputRetention([])).toBe(false);
  });

  it("enables Delete now only for a supporting server with an age set", () => {
    expect(hasToolOutputRetentionRules(environment(true, 14))).toBe(true);
    expect(hasToolOutputRetentionRules(environment(true, null))).toBe(false);
    expect(hasToolOutputRetentionRules(environment(undefined, 14))).toBe(false);
    expect(hasToolOutputRetentionRules(null)).toBe(false);
  });

  it("leaves the ages out of Restore defaults, which reaches every selected machine", () => {
    expect(Object.keys(FORK_SETTINGS_RESTORE_PATCH)).not.toContain("toolOutputTruncateAfterDays");
    expect(Object.keys(FORK_SETTINGS_RESTORE_PATCH)).not.toContain("toolOutputClearAfterDays");
  });

  it("lists search results only where a connected machine supports them", () => {
    const machine = (id: string, phase: string, supported: boolean) => ({
      environmentId: EnvironmentId.make(id),
      connection: { phase },
      serverConfig: { environment: { capabilities: { toolOutputRetention: supported } } },
    });
    const fork = machine("fork", "connected", true);
    const upstream = machine("upstream", "connected", false);
    const offline = machine("offline", "disconnected", true);
    expect(hasToolOutputRetentionEnvironment([upstream, offline])).toBe(false);
    expect(hasToolOutputRetentionEnvironment([upstream, fork])).toBe(true);
  });
});

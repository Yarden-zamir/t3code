import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { withRolloverRecovery } from "./instanceRolloverWait.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");
const settings = (enabled: boolean, instanceIds: ReadonlyArray<ProviderInstanceId>) => ({
  instanceRollover: {
    enabled,
    groups: [{ id: InstanceRolloverGroupId.make("work"), name: "Work", instanceIds }],
  },
  providerInstances: { [ProviderInstanceId.make("second")]: { driver: claude } } as never,
});
const on = settings(true, [claude, ProviderInstanceId.make("second")]);
const NOON = Date.parse("2026-01-01T12:00:00.000Z");
const RESET = "2026-01-01T13:00:00.123456Z";

const thread = (
  usageLimitResetAt: string | null,
  limitRecovery: EnvironmentThreadShell["limitRecovery"] = null,
) =>
  ({
    modelSelection: { instanceId: claude, model: "model" },
    latestRun: { runId: "run", completedAt: "2026-01-01T11:00:00.000Z" },
    runtime: { status: "failed", lastErrorClass: "usage_limit", usageLimitResetAt },
    limitRecovery,
  }) as unknown as EnvironmentThreadShell;

const shown = (...input: Parameters<typeof withRolloverRecovery>) =>
  withRolloverRecovery(...input)?.limitRecovery ?? null;
const resumesAt = (resetAt: string) => ({
  runId: "run",
  resetAt,
  autoResume: true,
  snooze: false,
});

describe("the usage-limit notice of a thread that continues by itself", () => {
  it("shows the reset of the provider, or the retry of the server without one", () => {
    expect(shown(thread(RESET), on, NOON)).toEqual(resumesAt(RESET));
    const retry = resumesAt("2026-01-01T16:00:00.000Z");
    expect(shown(thread(null), on, NOON)).toEqual(retry);
    expect(shown(thread("2026-01-01T10:59:59.000Z"), on, NOON)).toEqual(retry);
  });

  it("shows what a person chose, and nothing where nobody continues the thread", () => {
    const cancelled = { ...resumesAt(RESET), autoResume: false } as never;
    expect(shown(thread(RESET, cancelled), on, NOON)).toBe(cancelled);
    expect(shown(thread(RESET), settings(false, [claude]), NOON)).toBeNull();
    expect(shown(thread(RESET), settings(true, [claude]), NOON)).toBeNull();
    expect(shown(thread(RESET), settings(true, [codex]), NOON)).toBeNull();
    expect(shown(thread(RESET), on, NOON + 26 * 60 * 60_000)).toBeNull();
  });
});

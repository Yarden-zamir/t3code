import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { scheduledTaskDefaultModel } from "./scheduledTaskModel.ts";

const codex = ProviderInstanceId.make("codex");

const provider = (instanceId: ProviderInstanceId, models: ReadonlyArray<object>, extra = {}) => ({
  instanceId,
  driver: instanceId === codex ? "codex" : "claudeAgent",
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  models: models.map((model) => ({ isCustom: false, capabilities: null, ...model })),
  ...extra,
});

describe("scheduledTaskDefaultModel", () => {
  // Fork: a terminal shell is a scheduled task model only by explicit choice.
  it("falls back past the terminal shell to an agent model", () => {
    const terminal = ProviderInstanceId.make("terminal");
    const fallback = scheduledTaskDefaultModel(
      {
        settings: { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: undefined },
        providers: [
          provider(terminal, [{ slug: "shell", name: "Shell", isDefault: true }]),
          provider(codex, [{ slug: "agent-model", name: "Agent" }]),
        ],
      } as unknown as ServerConfig,
      null,
    );
    expect(fallback).toEqual({ instanceId: codex, model: "agent-model" });
  });
});

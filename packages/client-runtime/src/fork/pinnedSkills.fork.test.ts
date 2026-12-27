import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { commandForSkill, skillNameFromCommand } from "@t3tools/contracts/forkKeybindings";
import type { ServerProvider, ServerProviderSkill } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import {
  knownThreadSkills,
  pinnedSkillPrompt,
  resolvePinnedSkills,
  threadSkillBlock,
} from "./pinnedSkills.ts";

const skill = (name: string, extra: Partial<ServerProviderSkill> = {}): ServerProviderSkill => ({
  name,
  path: `/skills/${name}`,
  enabled: true,
  ...extra,
});

describe("pinned skills", () => {
  it("shows only pins that the thread has and a person may invoke, in pin order", () => {
    const skills = [
      skill("a"),
      skill("tools:b"),
      skill("agent", { userInvocable: false }),
      skill("off", { enabled: false }),
    ];
    const names = resolvePinnedSkills(["tools:b", "missing", "agent", "off", "a"], skills);
    expect(names.map((entry) => entry.name)).toEqual(["tools:b", "a"]);
  });

  it.each([
    ["", "$review"],
    ["the diff", "$review the diff"],
    ["then $other", "$review then $other"],
    ["use $review here", "use $review here"],
    ["use $review-all here", "$review use $review-all here"],
  ])("puts the skill before %j once", (text, prompt) => {
    expect(pinnedSkillPrompt("review", text)).toBe(prompt);
  });

  it("round-trips long and plugin names through a key command, and refuses the rest", () => {
    const long = "a-skill-with-a-name-far-longer-than-a-script-id-may-be-in-a-keybinding-file";
    for (const name of [long, "tools:review", "Mixed_Case"])
      expect(skillNameFromCommand(commandForSkill(name) ?? "")).toBe(name);
    expect(commandForSkill("two words")).toBeNull();
    expect(commandForSkill("a".repeat(129))).toBeNull();
    expect(skillNameFromCommand("script.review.run")).toBeNull();
  });

  it("calls a folder unknown only while its provider has no list for it", () => {
    const provider = {
      instanceId: ProviderInstanceId.make("demo"),
      skills: [],
      workspaceSnapshots: [{ cwd: "/scanned", skills: [skill("a")] }],
    } as unknown as ServerProvider;
    expect(knownThreadSkills(provider, "/scanned")?.map((entry) => entry.name)).toEqual(["a"]);
    expect(knownThreadSkills(provider, "/other")).toBeNull();
    expect(knownThreadSkills({ ...provider, skills: [skill("b")] }, "/other")).toHaveLength(1);
  });

  it("names why a thread takes no skill", () => {
    const thread = {
      archivedAt: null,
      providerInstanceId: ProviderInstanceId.make("demo"),
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      pendingSubagentRequest: null,
    } as Partial<EnvironmentThreadShell> as EnvironmentThreadShell;
    const up = { connected: true, canOperate: true };
    expect(threadSkillBlock(thread, up)).toBeNull();
    expect(
      [
        threadSkillBlock(thread, { ...up, connected: false }),
        threadSkillBlock(thread, { ...up, canOperate: false }),
        threadSkillBlock({ ...thread, archivedAt: "2026-01-01T00:00:00.000Z" }, up),
        threadSkillBlock(
          { ...thread, providerInstanceId: ProviderInstanceId.make("terminal") },
          up,
        ),
        threadSkillBlock({ ...thread, hasPendingApprovals: true }, up),
        threadSkillBlock({ ...thread, hasPendingUserInput: true }, up),
      ].every((reason) => reason !== null),
    ).toBe(true);
  });
});

import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { commandForSkill, skillNameFromCommand } from "@t3tools/contracts/forkKeybindings";
import type { ServerProvider, ServerProviderSkill } from "@t3tools/contracts/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import {
  canMentionSkill,
  folderSkills,
  pinnedSkillPrompt,
  readThreadSkills,
  resolvePinnedSkills,
  skillDispatchMode,
} from "./pinnedSkills.ts";

const skill = (name: string, extra: Partial<ServerProviderSkill> = {}): ServerProviderSkill => ({
  name,
  path: `/skills/${name}`,
  enabled: true,
  ...extra,
});

afterEach(() => {
  vi.useRealTimers();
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

  it("gives every name that a mention can hold a key command, and refuses the rest", () => {
    const long = "a-skill-with-a-name-far-longer-than-a-script-id-may-be-in-a-keybinding-file";
    for (const name of [long, "a".repeat(200), "tools:review", "Mixed_Case", "3d-model"]) {
      expect(canMentionSkill(name)).toBe(true);
      expect(skillNameFromCommand(commandForSkill(name))).toBe(name);
    }
    for (const name of ["two words", "20k", "2024", "a,b", "a:", "_a", "é"])
      expect(canMentionSkill(name)).toBe(false);
    expect(skillNameFromCommand("script.review.run")).toBeNull();
  });

  it("leaves it to the server whether a skill joins the turn, unless the person queues", () => {
    expect(skillDispatchMode("steer", true)).toBe("auto");
    expect(skillDispatchMode("restart", true)).toBe("auto");
    expect(skillDispatchMode("queue", true)).toBe("queue");
    expect(skillDispatchMode("queue", false)).toBe("auto");
  });

  it("takes the machine's list only from a provider without folder lists", () => {
    const now = "2026-02-01T00:00:00.000Z";
    vi.useFakeTimers({ now: Date.parse(now) });
    const folder = { cwd: "/read", checkedAt: now, slashCommands: [], skills: [skill("a")] };
    const old = { ...folder, cwd: "/old", checkedAt: "2026-01-01T00:00:00.000Z" };
    const pending = { ...folder, cwd: "/pending", slashCommandsPending: true };
    const provider = {
      instanceId: ProviderInstanceId.make("demo"),
      catalogDigest: "digest",
      skills: [skill("machine")],
      workspaceSnapshots: [folder, old, pending],
    } as unknown as ServerProvider;
    const read = (cwd: string, from = provider) => {
      const known = folderSkills(from, cwd);
      return known && [known.skills.map((entry) => entry.name).join(), known.fresh];
    };
    expect(read("/read")).toEqual(["a", true]);
    expect(read("/old")).toEqual(["a", false]);
    expect(read("/pending")).toEqual(["a", false]);
    expect(read("/unread")).toBeNull();
    const { catalogDigest: _, ...global } = provider;
    expect(read("/unread", global)).toEqual(["machine", true]);
  });

  it("names why a thread takes no skill", () => {
    const thread = {
      archivedAt: null,
      worktreePath: null,
      modelSelection: { instanceId: "demo", model: "demo" },
      providerInstanceId: ProviderInstanceId.make("demo"),
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      pendingSubagentRequest: null,
    } as unknown as EnvironmentThreadShell;
    const up = { connected: true, canOperate: true };
    const block = (changes: Partial<EnvironmentThreadShell>, environment = up) =>
      readThreadSkills({ ...thread, ...changes }, undefined, null, environment).block;
    expect(block({})).toBeNull();
    expect(
      [
        block({}, { ...up, connected: false }),
        block({}, { ...up, canOperate: false }),
        block({ archivedAt: "2026-01-01T00:00:00.000Z" }),
        block({ providerInstanceId: ProviderInstanceId.make("terminal") }),
        block({ hasPendingApprovals: true }),
        block({ hasPendingUserInput: true }),
      ].every((reason) => reason !== null),
    ).toBe(true);
  });
});

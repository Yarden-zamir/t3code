import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { commandForSkill, skillNameFromCommand } from "@t3tools/contracts/forkKeybindings";
import type { ServerProvider, ServerProviderSkill } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import {
  canMentionSkill,
  createThreadSkills,
  FOLDER_UNREADABLE,
  folderSkills,
  pinnedSkillPrompt,
  readThreadSkills,
  resolvePinnedSkills,
  skillSendNotice,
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
  it("shows each pin once that the thread has and a person may invoke, in pin order", () => {
    const skills = [
      skill("a"),
      skill("tools:b"),
      skill("agent", { userInvocable: false }),
      skill("off", { enabled: false }),
    ];
    const names = resolvePinnedSkills(
      ["tools:b", "missing", "agent", "off", "a", "tools:b"],
      skills,
    );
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
    expect(read("/pending")).toBeNull();
    expect(read("/unread")).toBeNull();
    // Claude reads the skills of a folder although its command probe failed.
    const claude = { ...provider, driver: "claudeAgent" } as ServerProvider;
    expect(read("/pending", claude)).toEqual(["a", true]);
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

  it("sends to a folder that answers, always queued, and says why to the others", async () => {
    vi.useFakeTimers();
    const sent: unknown[] = [];
    const provider = {
      instanceId: ProviderInstanceId.make("demo"),
      catalogDigest: "digest",
      skills: [skill("a")],
    } as unknown as ServerProvider;
    const answer = (cwd: string, pending: boolean) =>
      Effect.succeed({
        providers: [
          {
            ...provider,
            workspaceSnapshots: [
              {
                cwd,
                checkedAt: "2100-01-01T00:00:00.000Z",
                slashCommands: [],
                skills: [skill("a")],
                ...(pending && { slashCommandsPending: true }),
              },
            ],
          },
        ],
      });
    const slow = Promise.withResolvers<void>();
    const scans: Record<string, Effect.Effect<unknown, string>> = {
      hangs: Effect.never,
      fails: Effect.fail("gone"),
      pending: answer("pending", true),
      working: answer("working", false),
      idle: answer("idle", false),
      unknown: answer("unknown", false),
      moved: Effect.promise(() => slow.promise).pipe(Effect.andThen(answer("moved", false))),
      gone: answer("gone", false),
    };
    const runtimes: Record<string, unknown> = {
      working: { status: "running" },
      idle: { status: "completed" },
    };
    const threads = createThreadSkills({
      registry: AtomRegistry.make(),
      hasScope: () => true,
      newMessageId: () => MessageId.make("message"),
      presentations: { connectionPhaseAtom: () => Atom.make("connected") },
      projects: { projectAtom: () => Atom.make(null) },
      shells: {
        threadShellAtom: ({ threadId }: { readonly threadId: ThreadId }) =>
          Atom.make({
            id: threadId,
            environmentId,
            archivedAt: null,
            worktreePath: threadId,
            modelSelection: { instanceId: provider.instanceId, model: "demo" },
            providerInstanceId: provider.instanceId,
            runtime: runtimes[threadId] ?? null,
          }),
      },
      server: {
        configValueAtom: () => Atom.make({ providers: [provider], settings: { pinnedSkills: [] } }),
        refreshProviders: {
          label: "scan",
          run: (_: unknown, { input }: { readonly input: { readonly cwd: string } }) =>
            scans[input.cwd],
        },
      },
      threads: {
        startTurn: {
          label: "send",
          run: (_: unknown, { input }: { readonly input: Record<string, unknown> }) =>
            Effect.sync(() => sent.push([input.threadId, input.dispatchMode])),
        },
      },
    } as unknown as Parameters<typeof createThreadSkills>[0]);
    const environmentId = EnvironmentId.make("environment");
    const left = new Set(["gone"]);
    const results = Promise.all(
      Object.keys(scans).map((id) =>
        threads.send({ environmentId, id: ThreadId.make(id) }, "a", () => !left.has(id)),
      ),
    );
    // It leaves the group while its folder is read.
    left.add("moved");
    slow.resolve();
    // A second click while the first one still reads the folder.
    const again = await threads.send({ environmentId, id: ThreadId.make("idle") }, "a");
    expect(again._tag).toBe("Refused");
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await results).slice(-2).map(({ _tag }) => _tag)).toEqual(["Refused", "Refused"]);
    const notices = (await results).map((result) => skillSendNotice(result, "a", "Thread"));
    expect(notices.slice(0, 3)).toEqual([FOLDER_UNREADABLE, FOLDER_UNREADABLE, FOLDER_UNREADABLE]);
    expect(sent).toEqual([
      ["working", "queue"],
      ["idle", "queue"],
      ["unknown", "queue"],
    ]);
  });
});

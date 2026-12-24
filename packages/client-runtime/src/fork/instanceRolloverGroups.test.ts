import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  editRolloverGroups,
  rolloverEditor,
  rolloverSwitchValue,
} from "./instanceRolloverGroups.ts";

const claude = ProviderDriverKind.make("claudeAgent");
const id = (value: string) => ProviderInstanceId.make(value);
const provider = (instanceId: string, driver = claude, enabled = true): ServerProvider => ({
  instanceId: id(instanceId),
  driver,
  displayName: instanceId.toUpperCase(),
  enabled,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
});
const work = InstanceRolloverGroupId.make("work");
const editor = (groups: ReadonlyArray<ReadonlyArray<string>>) =>
  rolloverEditor(
    {
      instanceRollover: {
        enabled: true,
        groups: groups.map((group) => ({ id: work, name: "Work", instanceIds: group.map(id) })),
      },
      providerInstances: Object.fromEntries(
        ["first", "second", "third"].map((name) => [name, { driver: claude }]),
      ),
    },
    [
      provider("first"),
      provider("second"),
      provider("third"),
      provider("off", claude, false),
      provider("codex", ProviderDriverKind.make("codex")),
    ],
  );

describe("instance rollover editor", () => {
  it("offers a group for a provider with several instances, and free ones to a group", () => {
    expect(editor([]).startable.map((group) => group.members.map((row) => row.name))).toEqual([
      ["FIRST", "SECOND", "THIRD"],
    ]);
    const { groups, startable } = editor([["second", "first"]]);
    expect(startable.map((group) => group.members.map((row) => row.name))).toEqual([["THIRD"]]);
    expect(editor([["second", "first", "third"]]).startable).toEqual([]);
    expect(groups[0]?.members.map((row) => row.name)).toEqual(["SECOND", "FIRST"]);
    expect(groups[0]?.addable.map((row) => row.name)).toEqual(["THIRD"]);
  });

  it.each([
    [{ type: "move", instanceId: id("first"), steps: -1 }, [["first", "second"]]],
    [{ type: "move", instanceId: id("second"), steps: -1 }, [["second", "first"]]],
    [{ type: "remove", instanceId: id("second") }, [["first"]]],
    [{ type: "add", group: work, instanceId: id("third") }, [["second", "first", "third"]]],
  ] as const)("%j", (edit, expected) => {
    expect(editRolloverGroups(editor([["second", "first"]]), edit)).toEqual(
      expected.map((instanceIds) => ({ id: "work", name: "Work", instanceIds })),
    );
  });

  it("names a new group after its provider, and keeps the id at a rename", () => {
    const start = { type: "start", driver: claude, id: "new" } as const;
    expect(editRolloverGroups(editor([]), start)).toEqual([
      { id: "new", name: "Claude", instanceIds: ["first", "second", "third"] },
    ]);
    const rename = (name: string) =>
      editRolloverGroups(editor([["first"]]), { type: "rename", group: work, name });
    expect(rename(" Claude ")).toEqual([{ id: "work", name: "Claude", instanceIds: ["first"] }]);
    expect(rename("  ")[0]?.name).toBe("Work");
    const taken = editor([["first"]]);
    const claudeTaken = { ...taken, groups: taken.groups.map((g) => ({ ...g, name: "Claude" })) };
    expect(editRolloverGroups(claudeTaken, start)[1]?.name).toBe("Claude 2");
  });

  it.each([
    [[true, true], true],
    [[false, false], false],
    [[true, false], null],
  ] as const)("the switch of machines at %j with their own groups is %s", (machines, expected) => {
    const settings = machines.map((enabled, index) => ({
      settings: {
        instanceRollover: {
          enabled,
          groups: [
            { id: InstanceRolloverGroupId.make(`g${index}`), name: "Work", instanceIds: [] },
          ],
        },
      },
    }));
    expect(rolloverSwitchValue(settings)).toBe(expected);
  });
});

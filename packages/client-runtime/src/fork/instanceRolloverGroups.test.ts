import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { editRolloverGroups, rolloverEditor } from "./instanceRolloverGroups.ts";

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
const editor = (groups: ReadonlyArray<ReadonlyArray<string>>) =>
  rolloverEditor(
    {
      instanceRollover: { enabled: true, groups: groups.map((group) => group.map(id)) },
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
  it("offers a group for a provider with two free instances, and free ones to a group", () => {
    expect(editor([]).startable.map((group) => group.members.map((row) => row.name))).toEqual([
      ["FIRST", "SECOND", "THIRD"],
    ]);
    const { groups, startable } = editor([["second", "first"]]);
    expect(startable).toEqual([]);
    expect(groups[0]?.members.map((row) => row.name)).toEqual(["SECOND", "FIRST"]);
    expect(groups[0]?.addable.map((row) => row.name)).toEqual(["THIRD"]);
  });

  it.each([
    [{ type: "move", instanceId: id("first"), steps: -1 }, [["first", "second"]]],
    [{ type: "move", instanceId: id("second"), steps: -1 }, [["second", "first"]]],
    [{ type: "remove", instanceId: id("second") }, [["first"]]],
    [{ type: "add", group: 0, instanceId: id("third") }, [["second", "first", "third"]]],
  ] as const)("%j", (edit, expected) => {
    expect(editRolloverGroups(editor([["second", "first"]]), edit)).toEqual(expected);
  });
});

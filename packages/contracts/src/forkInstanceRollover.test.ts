import { describe, expect, it } from "@effect/vitest";

import {
  InstanceRolloverGroupId,
  instanceRolloverGroups,
  rolloverGroupOf,
  withoutRolloverInstance,
} from "./forkInstanceRollover.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

const id = (value: string) => ProviderInstanceId.make(value);
const claude = { driver: ProviderDriverKind.make("claudeAgent") };
const stored = (instanceIds: ReadonlyArray<string>, groupId: string) => ({
  id: InstanceRolloverGroupId.make(groupId),
  name: groupId.toUpperCase(),
  instanceIds: instanceIds.map(id),
});
const settings = (groups: ReadonlyArray<ReadonlyArray<string>>, enabled = true) => ({
  instanceRollover: { enabled, groups: groups.map((group, index) => stored(group, `g${index}`)) },
  providerInstances: {
    [id("second")]: claude,
    [id("third")]: claude,
    [id("other")]: { driver: ProviderDriverKind.make("codex") },
  },
});

describe("instance rollover groups", () => {
  it.each([
    ["keeps the order", [["third", "claudeAgent", "second"]], [["third", "claudeAgent", "second"]]],
    ["drops a removed instance", [["second", "gone", "third"]], [["second", "third"]]],
    [
      "keeps an instance in its first group",
      [["second"], ["third", "second"]],
      [["second"], ["third"]],
    ],
    ["keeps one driver in a group", [["second", "other", "third"]], [["second", "third"]]],
    ["drops an empty group", [["gone"], ["second", "third"]], [["second", "third"]]],
  ])("%s", (_name, groups, expected) => {
    expect(instanceRolloverGroups(settings(groups)).map((group) => group.instanceIds)).toEqual(
      expected,
    );
  });

  it("keeps the first group with an id", () => {
    const group = stored(["second"], "same");
    const groups = [group, { ...group, instanceIds: [id("third")] }];
    expect(
      instanceRolloverGroups({ ...settings([]), instanceRollover: { enabled: true, groups } }),
    ).toEqual([{ ...group, driver: "claudeAgent" }]);
  });

  it("replaces an instance only with the setting on and a second one in its group", () => {
    expect(rolloverGroupOf(settings([["second", "third"]]), id("third"))?.instanceIds).toEqual([
      "second",
      "third",
    ]);
    expect(rolloverGroupOf(settings([["second", "third"]], false), id("third"))).toBeUndefined();
    expect(rolloverGroupOf(settings([["second", "gone"]]), id("second"))).toBeUndefined();
  });

  it("forgets a removed instance, so a new one with its id joins no group", () => {
    const { instanceRollover } = settings([["second", "third"], ["other"]]);
    expect(withoutRolloverInstance(instanceRollover, id("other"))).toEqual({
      enabled: true,
      groups: [stored(["second", "third"], "g0")],
    });
  });
});

import { describe, expect, it } from "@effect/vitest";

import {
  instanceRolloverGroups,
  rolloverGroupOf,
  withoutRolloverInstance,
} from "./forkInstanceRollover.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

const id = (value: string) => ProviderInstanceId.make(value);
const claude = { driver: ProviderDriverKind.make("claudeAgent") };
const settings = (groups: ReadonlyArray<ReadonlyArray<string>>, enabled = true) => ({
  instanceRollover: { enabled, groups: groups.map((group) => group.map(id)) },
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
  ])("%s", (_name, stored, expected) => {
    expect(instanceRolloverGroups(settings(stored)).map((group) => group.instanceIds)).toEqual(
      expected,
    );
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
      groups: [["second", "third"]],
    });
  });
});

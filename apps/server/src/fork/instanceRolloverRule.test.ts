import { describe, expect, it } from "@effect/vitest";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";

import {
  FIRST,
  instanceSnapshot,
  MODEL,
  SECOND,
  THIRD,
} from "../../testkit/InstanceRolloverKit.ts";
import { decideRollover, UNKNOWN_RESET_GIVE_UP_MS } from "./instanceRolloverRule.ts";

const HOUR = 60 * 60_000;
const NOW = 100 * HOUR;
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const full = (id: string, resetsAt: number | undefined, more: object = {}) =>
  ({
    usageLimits: {
      checkedAt: iso(NOW - HOUR),
      windows: [
        {
          id,
          kind: "weekly",
          label: id,
          usedPercent: 100,
          ...(resetsAt === undefined ? {} : { resetsAt: iso(resetsAt) }),
          ...more,
        },
      ],
    },
  }) satisfies Partial<ServerProvider>;

const refusal = (until: number, known = true) => ({
  until,
  resetAt: known ? until : null,
  endedAt: NOW - HOUR,
});

const decide = (input: {
  readonly second?: Partial<ServerProvider>;
  readonly third?: Partial<ServerProvider>;
  readonly refusals?: Parameters<typeof decideRollover>[0]["refusals"];
  readonly disabled?: ReadonlyArray<string>;
  readonly model?: string;
  readonly now?: number;
}) =>
  decideRollover({
    group: [FIRST, SECOND, THIRD],
    present: FIRST,
    model: input.model ?? MODEL,
    refusals: input.refusals ?? new Map([[FIRST, refusal(NOW + 4 * HOUR)]]),
    providers: [
      instanceSnapshot(FIRST),
      instanceSnapshot(SECOND, input.second),
      instanceSnapshot(THIRD, input.third),
    ],
    isEnabled: (instanceId) => !(input.disabled ?? []).includes(instanceId),
    now: input.now ?? NOW,
  });

const toSecond = { type: "switch", instanceId: SECOND } as const;
const toThird = { type: "switch", instanceId: THIRD } as const;
const opus = {
  models: [{ slug: "claude-opus-5", name: "Opus", isCustom: false, capabilities: null }],
};

describe("instance rollover rule", () => {
  it.each([
    ["the first of the group with room", {}, toSecond],
    ["not a disabled one", { disabled: [SECOND] }, toThird],
    ["not a signed-out one", { second: { auth: { status: "unauthenticated" } } }, toThird],
    ["not one of unknown sign-in", { second: { auth: { status: "unknown" } } }, toThird],
    ["not one without the model", { second: { models: [] } }, toThird],
    ["not a full one", { second: full("five_hour", NOW + HOUR) }, toThird],
    ["one whose full window has reset", { second: full("five_hour", NOW - 1) }, toSecond],
    [
      "not one that refused this thread, whatever its windows say",
      {
        refusals: new Map([
          [FIRST, refusal(NOW + 4 * HOUR)],
          [SECOND, refusal(NOW + HOUR, false)],
        ]),
      },
      toThird,
    ],
    [
      "one whose limit is for another model",
      { model: "claude-opus-5", second: { ...opus, ...full("seven_day_sonnet", NOW + HOUR) } },
      toSecond,
    ],
    [
      "not one whose limit is for this model",
      {
        model: "claude-opus-5",
        second: { ...opus, ...full("seven_day_opus", NOW + HOUR) },
        third: opus,
      },
      toThird,
    ],
  ] as const)("switches to %s", (_name, input, expected) => {
    expect(decide(input)).toEqual(expected);
  });

  it.each([
    [
      "until the first of the others has room",
      { second: full("five_hour", NOW + 2 * HOUR), third: full("five_hour", NOW + HOUR) },
      { type: "wait", until: NOW + HOUR },
    ],
    [
      "until its own instance has room",
      { disabled: [SECOND, THIRD] },
      { type: "wait", until: NOW + 4 * HOUR },
    ],
    [
      "five hours from the reading of a full window without a reset",
      { second: full("five_hour", undefined), disabled: [THIRD] },
      { type: "wait", until: NOW + 4 * HOUR },
    ],
  ] as const)("waits %s", (_name, input, expected) => {
    expect(decide(input)).toEqual(expected);
  });

  it.each([
    ["its own instance has room again", { now: NOW + 4 * HOUR }],
    ["its own instance never refused it", { refusals: new Map() }],
    [
      "no instance names a time",
      { disabled: [SECOND, THIRD], refusals: new Map([[FIRST, refusal(NOW + HOUR, false)]]) },
    ],
    [
      "a limit without a reset is a day old",
      {
        now: NOW - HOUR + UNKNOWN_RESET_GIVE_UP_MS,
        refusals: new Map([[FIRST, refusal(NOW + HOUR, false)]]),
      },
    ],
  ] as const)("does nothing when %s", (_name, input) => {
    expect(decide(input)).toEqual({ type: "nothing" });
  });
});

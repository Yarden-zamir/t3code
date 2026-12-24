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
  readonly first?: Partial<ServerProvider>;
  readonly second?: Partial<ServerProvider>;
  readonly third?: Partial<ServerProvider>;
  readonly refusals?: Parameters<typeof decideRollover>[0]["refusals"];
  readonly disabled?: ReadonlyArray<string>;
  readonly model?: string;
  readonly now?: number;
  readonly armed?: boolean;
  readonly snoozedUntil?: number;
  readonly firstUnknownRefusalAt?: number | null;
}) =>
  decideRollover({
    group: [FIRST, SECOND, THIRD],
    present: FIRST,
    model: input.model ?? MODEL,
    refusals: input.refusals ?? new Map([[FIRST, refusal(NOW + 4 * HOUR)]]),
    providers: [
      instanceSnapshot(FIRST, input.first),
      instanceSnapshot(SECOND, input.second),
      instanceSnapshot(THIRD, input.third),
    ],
    isEnabled: (instanceId) => !(input.disabled ?? []).includes(instanceId),
    armed: input.armed ?? false,
    snoozedUntil: input.snoozedUntil ?? 0,
    firstUnknownRefusalAt: input.firstUnknownRefusalAt ?? null,
    now: input.now ?? NOW,
  });

const toFirst = { type: "continue", instanceId: FIRST } as const;
const toSecond = { type: "continue", instanceId: SECOND } as const;
const toThird = { type: "continue", instanceId: THIRD } as const;
const opus = {
  models: [{ slug: "claude-opus-5", name: "Opus", isCustom: false, capabilities: null }],
};

const unknown = (first: Refused, second: Refused = first) =>
  new Map([
    [FIRST, first],
    [SECOND, second],
  ]);
type Refused = ReturnType<typeof refusal>;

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
    [
      "its own instance once that has reset",
      { now: NOW + 4 * HOUR, disabled: [SECOND, THIRD] },
      toFirst,
    ],
    [
      "its own instance a day late when a person asked for it",
      { now: NOW + 28 * HOUR, armed: true, disabled: [SECOND, THIRD] },
      toFirst,
    ],
    [
      "its own instance after a snooze that ended long after the reset",
      { now: NOW + 40 * HOUR, snoozedUntil: NOW + 39 * HOUR, disabled: [SECOND, THIRD] },
      toFirst,
    ],
    [
      "its own instance less than a day after the reset, whatever its report says",
      {
        now: NOW + 27 * HOUR,
        first: full("seven_day", NOW + 99 * HOUR),
        disabled: [SECOND, THIRD],
      },
      toFirst,
    ],
  ] as const)("continues on %s", (_name, input, expected) => {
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
      "while the report of its own instance still says full",
      { now: NOW + 4 * HOUR, first: full("five_hour", NOW + 6 * HOUR), disabled: [SECOND, THIRD] },
      { type: "wait", until: NOW + 6 * HOUR },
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
    ["its own instance never refused it", { refusals: new Map() }],
    ["its reset is a day ago", { now: NOW + 28 * HOUR }],
    [
      "the first refusal without a reset is a day old",
      {
        firstUnknownRefusalAt: NOW - UNKNOWN_RESET_GIVE_UP_MS,
        refusals: unknown(refusal(NOW + 4 * HOUR, false)),
      },
    ],
    [
      "every instance would be tried later than that",
      {
        firstUnknownRefusalAt: NOW - 20 * HOUR,
        disabled: [THIRD],
        refusals: unknown(refusal(NOW + 4 * HOUR, false)),
      },
    ],
  ] as const)("does nothing when %s", (_name, input) => {
    expect(decide(input)).toEqual({ type: "nothing" });
  });
});
